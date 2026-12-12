import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { unzipSync, zipSync } from 'fflate';
import type { SunatCompany } from '../../../../generated/prisma';
import { CompaniesService } from '../companies.service';
import type { PurchaseDocDto, PurchaseFileKind, PurchaseFilesQueryDto } from '../dto/consultas.dto';
import { SunatInputError } from '../errors';
import { SunatFault, SunatUnavailable } from '../transport/bill-service';
import { type RestDownload, SCOPES, SunatRestClient, type TokenGrant, restError } from '../transport/sunat-rest';
import { SireService } from './sire.service';

/**
 * Servicio de SUNAT detrás de "Consulta de comprobantes" del Menú SOL. No está en
 * sus manuales: lo usan el portal y varios proveedores. `rol` 2 = receptor.
 */
const BASE = 'https://api-cpe.sunat.gob.pe/v1/contribuyente/consultacpe/comprobantes';
const ROL_RECEPTOR = '2';
/** Código de archivo de ese servicio: 01 PDF, 02 XML (viene en un ZIP, a veces con el CDR), 03 CDR. */
const FILE_CODE = { pdf: '01', xml: '02', cdr: '03' } as const;

const CONCURRENCY = 3;
/** SUNAT devuelve 500 en una parte de las llamadas sin motivo: se reintenta. */
const TRIES = 3;
const BACKOFF_MS = [500, 1500];
/** Tiempo para toda la llamada; lo que no alcance vuelve como `pendiente`. */
const DEADLINE_MS = 100_000;
const LATE = 'No alcanzó el tiempo de esta llamada: vuelve a pedirlo';

export type PurchaseFileStatus = 'ok' | 'parcial' | 'no_encontrado' | 'no_disponible' | 'error' | 'pendiente';
export interface PurchaseFile {
  nombre: string;
  contenido_base64: string;
}
export interface PurchaseFilesItem {
  ruc_emisor: string;
  tipo_documento: string;
  serie: string;
  numero: number;
  estado: PurchaseFileStatus;
  mensaje: string;
  archivos: Partial<Record<PurchaseFileKind, PurchaseFile | null>>;
}

/** El acceso al servicio se negó: es de las credenciales, no del comprobante. */
class AccessDenied extends Error {}

/**
 * Código del tipo de comprobante en ese servicio. Las notas llevan la letra de la
 * serie (F7, B7, F8, B8). Fuera de facturas, boletas y sus notas no hay archivos.
 */
export function cpeCode(type: string, series: string): string | null {
  const t = type.toUpperCase();
  if (['01', '03', 'F7', 'B7', 'F8', 'B8'].includes(t)) return t;
  if (t === '07' || t === '08') return `${series.startsWith('B') ? 'B' : 'F'}${t[1]}`;
  return null;
}

/** Nombre de archivo como los de SUNAT: RUC-TIPO-SERIE-NUMERO. */
export function baseName(doc: PurchaseDocDto): string {
  return `${doc.ruc}-${doc.type}-${doc.series}-${doc.number}`;
}

const isZip = (b: Uint8Array) => b.length > 3 && b[0] === 0x50 && b[1] === 0x4b;
const isPdf = (b: Uint8Array) => b.length > 4 && String.fromCharCode(...b.subarray(0, 5)) === '%PDF-';
function isXml(b: Uint8Array): boolean {
  const head = Buffer.from(b.subarray(0, 300)).toString('latin1').replace(/^﻿/, '').trimStart();
  return head.startsWith('<');
}
/** El CDR es un ApplicationResponse y su nombre empieza con R-. */
function isCdr(name: string, b: Uint8Array): boolean {
  const base = name.split('/').pop() ?? name;
  return /^R-/i.test(base) || Buffer.from(b.subarray(0, 2000)).toString('latin1').includes('ApplicationResponse');
}

/** Archivos que trae una respuesta: el contenido va en base64 dentro de un JSON o en binario, y suele ser un ZIP. */
export function filesIn(res: RestDownload): Array<{ name: string; data: Uint8Array }> {
  let name = '';
  let data: Uint8Array | null = null;
  const encoded = res.json?.valArchivo ?? res.json?.archivo ?? res.json?.contenido;
  if (typeof encoded === 'string' && encoded) {
    name = String(res.json?.nomArchivo ?? '');
    data = new Uint8Array(Buffer.from(encoded, 'base64'));
  } else if (res.json === undefined && res.bytes.length) {
    data = res.bytes;
  }
  if (!data) return [];
  if (isZip(data)) {
    const entries = unzipSync(data);
    return Object.entries(entries)
      .filter(([n, b]) => !n.endsWith('/') && b.length)
      .map(([n, b]) => ({ name: n.split('/').pop() ?? n, data: b }));
  }
  return [{ name, data }];
}

/**
 * Descarga masiva del XML, el CDR y el PDF de los comprobantes que recibió la
 * empresa (sus compras), tal como los tiene SUNAT. Usa las credenciales de API y
 * el usuario SOL de la empresa.
 */
@Injectable()
export class PurchaseFilesService {
  /** Para las pruebas. */
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  now = () => Date.now();

  constructor(
    private readonly companies: CompaniesService,
    private readonly rest: SunatRestClient,
    private readonly sire: SireService,
  ) {}

  /** Los comprobantes de una página del reporte de compras (SIRE) del periodo. */
  async byPeriod(company: SunatCompany, q: PurchaseFilesQueryDto) {
    const report = await this.sire.report(company, 'rce', q);
    const docs: PurchaseDocDto[] = report.items.map((i) => ({
      ruc: String(i.emisor.ruc ?? ''),
      type: String(i.detalle.tipo_comprobante ?? ''),
      series: String(i.detalle.serie ?? '').toUpperCase(),
      number: Number(i.detalle.numero ?? 0),
    }));
    const result = await this.download(company, docs, q.archivos);
    return { paginate: report.paginate, consultado: report.consultado, ...result };
  }

  async download(company: SunatCompany, docs: PurchaseDocDto[], kinds: PurchaseFileKind[]) {
    const cred = this.companies.apiCredentials(company);
    const grant: TokenGrant = { kind: 'sol', scope: SCOPES.cpe, clientId: cred.clientId, clientSecret: cred.clientSecret, sol: cred.sol };
    await this.ensureToken(grant);

    const deadline = this.now() + DEADLINE_MS;
    const items: PurchaseFilesItem[] = new Array(docs.length);
    let next = 0;
    let anyAnswer = false;

    const one = async (i: number) => {
      try {
        items[i] = await this.item(grant, docs[i], kinds, deadline);
        // Solo cuenta lo que SUNAT contestó (no lo que se descartó sin llamarla).
        if (['ok', 'parcial', 'no_encontrado'].includes(items[i].estado)) anyAnswer = true;
      } catch (e) {
        if (!(e instanceof AccessDenied)) throw e;
        // Si SUNAT ya respondió con archivos, es de este comprobante; si no, de las credenciales.
        if (!anyAnswer) throw await this.accessError(grant, e.message);
        items[i] = this.result(docs[i], kinds, 'error', `SUNAT negó el acceso a este comprobante: ${e.message}`);
      }
    };

    // El primero va solo: si SUNAT niega el servicio, se avisa sin gastar más llamadas.
    if (docs.length) {
      await one(0);
      next = 1;
    }
    const worker = async () => {
      while (next < docs.length) await one(next++);
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, docs.length - next) }, worker));

    const resumen = { solicitados: docs.length, ok: 0, parcial: 0, no_encontrado: 0, no_disponible: 0, error: 0, pendiente: 0 };
    for (const item of items) resumen[item.estado]++;
    return { resumen, items };
  }

  /** ZIP con los archivos de cada comprobante y un resumen.json con el estado de cada uno. */
  zip(result: { resumen: object; items: PurchaseFilesItem[] }, extra: object = {}): Buffer {
    const entries: Record<string, Uint8Array> = {};
    const summary = result.items.map((item) => {
      const names: string[] = [];
      for (const file of Object.values(item.archivos)) {
        if (!file) continue;
        entries[file.nombre] = new Uint8Array(Buffer.from(file.contenido_base64, 'base64'));
        names.push(file.nombre);
      }
      return { ...item, archivos: names };
    });
    entries['resumen.json'] = new Uint8Array(Buffer.from(JSON.stringify({ ...extra, resumen: result.resumen, items: summary }, null, 2), 'utf8'));
    return Buffer.from(zipSync(entries, { level: 6 }));
  }

  /** Pide el token antes de empezar para dar un solo error claro si las credenciales no sirven. */
  private async ensureToken(grant: TokenGrant): Promise<void> {
    try {
      await this.rest.token(grant);
    } catch (e) {
      if (e instanceof SunatFault) throw new SunatInputError(e.message);
      if (e instanceof SunatUnavailable) throw new ServiceUnavailableException(`${e.message}. Inténtalo de nuevo en unos minutos.`);
      throw e;
    }
  }

  /** 422 con lo que el token dice de los servicios que SUNAT le habilitó a la empresa. */
  private async accessError(grant: TokenGrant, detail: string): Promise<SunatInputError> {
    let enabled: boolean | null = null;
    try {
      const token = await this.rest.token(grant);
      const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
      const aud = typeof payload?.aud === 'string' ? payload.aud : JSON.stringify(payload?.aud ?? '');
      enabled = aud.includes('consultacpe');
    } catch {
      enabled = null;
    }
    return new SunatInputError(
      'SUNAT no permite la consulta de comprobantes (XML, CDR y PDF de compras) con las credenciales de API de esta empresa. ' +
        'Ese servicio lo habilita SUNAT a cada credencial de API y no siempre lo hace; las otras consultas siguen funcionando.',
      { sunat: detail, token_incluye_consulta_de_comprobantes: enabled },
    );
  }

  private result(doc: PurchaseDocDto, kinds: PurchaseFileKind[], estado: PurchaseFileStatus, mensaje: string, files: Partial<Record<PurchaseFileKind, PurchaseFile>> = {}): PurchaseFilesItem {
    const archivos: PurchaseFilesItem['archivos'] = {};
    for (const k of kinds) archivos[k] = files[k] ?? null;
    return { ruc_emisor: doc.ruc, tipo_documento: doc.type, serie: doc.series, numero: doc.number, estado, mensaje, archivos };
  }

  private async item(grant: TokenGrant, doc: PurchaseDocDto, kinds: PurchaseFileKind[], deadline: number): Promise<PurchaseFilesItem> {
    if (this.now() > deadline) return this.result(doc, kinds, 'pendiente', LATE);
    const code = cpeCode(doc.type, doc.series);
    if (!code) return this.result(doc, kinds, 'no_disponible', 'SUNAT solo entrega archivos de facturas, boletas y sus notas de crédito y débito electrónicas.');
    if (!/^[A-Z]/.test(doc.series)) return this.result(doc, kinds, 'no_disponible', 'Es un comprobante físico (serie numérica): SUNAT no tiene su XML.');

    const id = `${doc.ruc}-${code}-${doc.series}-${doc.number}-${ROL_RECEPTOR}`;
    const base = baseName(doc);
    const files: Partial<Record<PurchaseFileKind, PurchaseFile>> = {};
    const problems: string[] = [];
    let notFound = 0;
    let asked = 0;
    const b64 = (d: Uint8Array) => Buffer.from(d).toString('base64');

    const fetchKind = async (kind: PurchaseFileKind) => {
      asked++;
      const res = await this.get(grant, `${BASE}/${id}/${FILE_CODE[kind]}`, deadline);
      if (res === 'not_found') return void notFound++;
      if (typeof res === 'string') return void problems.push(res);
      return filesIn(res);
    };

    if (kinds.includes('xml') || kinds.includes('cdr')) {
      const got = await fetchKind('xml');
      for (const f of got ?? []) {
        if (isPdf(f.data) || !isXml(f.data)) continue;
        if (isCdr(f.name, f.data)) files.cdr ??= { nombre: `R-${base}.xml`, contenido_base64: b64(f.data) };
        else files.xml ??= { nombre: `${base}.xml`, contenido_base64: b64(f.data) };
      }
      if (got && kinds.includes('xml') && !files.xml) problems.push('SUNAT respondió sin el XML');
    }
    if (kinds.includes('cdr') && !files.cdr) {
      const got = await fetchKind('cdr');
      const cdr = (got ?? []).find((f) => isXml(f.data));
      if (cdr) files.cdr = { nombre: `R-${base}.xml`, contenido_base64: b64(cdr.data) };
      else if (got) problems.push('SUNAT respondió sin el CDR');
    }
    if (kinds.includes('pdf')) {
      const got = await fetchKind('pdf');
      const pdf = (got ?? []).find((f) => isPdf(f.data));
      if (pdf) files.pdf = { nombre: `${base}.pdf`, contenido_base64: b64(pdf.data) };
      else if (got) problems.push('SUNAT respondió sin el PDF');
    }

    const wanted = kinds.length;
    const have = kinds.filter((k) => files[k]).length;
    if (have === wanted) return this.result(doc, kinds, 'ok', 'Archivos descargados de SUNAT', files);
    if (have === 0 && notFound === asked) return this.result(doc, kinds, 'no_encontrado', 'SUNAT no tiene este comprobante como recibido por tu RUC (revisa el RUC del proveedor, el tipo, la serie y el número).');
    const missing = kinds.filter((k) => !files[k]).map((k) => k.toUpperCase());
    const late = problems.includes(LATE);
    const why = problems.length ? problems.join('; ') : 'SUNAT no lo tiene';
    if (have === 0 && late) return this.result(doc, kinds, 'pendiente', LATE);
    if (have === 0) return this.result(doc, kinds, 'error', `No se pudo descargar: ${why}.`);
    return this.result(doc, kinds, 'parcial', `Falta ${missing.join(', ')}: ${why}.`, files);
  }

  /** Un GET con reintentos. Devuelve la respuesta, 'not_found' o el motivo del error. */
  private async get(grant: TokenGrant, url: string, deadline: number): Promise<RestDownload | 'not_found' | string> {
    let renewed = false;
    let last = '';
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (attempt > 0) {
        if (this.now() + BACKOFF_MS[attempt - 1] > deadline) return LATE;
        await this.sleep(BACKOFF_MS[attempt - 1]);
      }
      let res: RestDownload;
      try {
        res = await this.rest.download(grant, url);
      } catch (e) {
        if (e instanceof SunatFault) throw new AccessDenied(e.message);
        if (!(e instanceof SunatUnavailable)) throw e;
        last = e.message;
        continue;
      }
      if (res.status === 200) return res;
      if (res.status === 404) return 'not_found';
      if (res.status === 401 && !renewed) {
        // Puede ser el token vencido: el cliente ya lo borró, se pide otro una vez.
        renewed = true;
        attempt--;
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new AccessDenied(restError(res.json, res.status));
      last = `SUNAT respondió HTTP ${res.status}${res.json ? `: ${restError(res.json, res.status)}` : ''}`;
      if (res.status < 500 && res.status !== 429) return last;
    }
    return last || 'SUNAT no respondió';
  }
}
