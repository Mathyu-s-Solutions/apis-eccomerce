import { strFromU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { SunatCompany } from '../generated/prisma';
import type { CompaniesService } from '../src/modules/sunat/companies.service';
import { StreamableFile } from '@nestjs/common';
import type { ApiKeyRecord, ApiKeyStore } from '../src/auth/api-key.store';
import { CompanyQueriesController, purchaseFilesCost } from '../src/modules/sunat/consultas/company-queries.controller';
import { PurchaseFilesService, cpeCode } from '../src/modules/sunat/consultas/purchase-files.service';
import type { SireService } from '../src/modules/sunat/consultas/sire.service';
import { PurchaseFilesQuerySchema, PurchaseFilesSchema } from '../src/modules/sunat/dto/consultas.dto';
import { SunatInputError } from '../src/modules/sunat/errors';
import { SunatRestClient } from '../src/modules/sunat/transport/sunat-rest';

const COMPANY = { id: 'c1', ruc: '20000000001', razonSocial: 'EMPRESA DE PRUEBAS S.A.C.' } as SunatCompany;
const companies = {
  apiCredentials: () => ({ clientId: 'cid', clientSecret: 'secret', sol: { ruc: '20000000001', user: 'USER1', password: 'pw' } }),
} as unknown as CompaniesService;

const XML = '<?xml version="1.0" encoding="UTF-8"?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><cbc:ID>F001-2259</cbc:ID></Invoice>';
const CDR = '<?xml version="1.0" encoding="UTF-8"?><ar:ApplicationResponse xmlns:ar="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2"/>';
const PDF = '%PDF-1.4 prueba';
const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

/** Un JWT sin firma con el `aud` que diga la prueba. */
const jwt = (aud: string) => `x.${Buffer.from(JSON.stringify({ aud })).toString('base64url')}.y`;

type Reply = { status: number; body?: unknown; bytes?: Uint8Array; type?: string };
function fakeFetch(route: (url: string) => Reply) {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(url);
    const r = route(url);
    const bytes = r.bytes ?? enc(r.body === undefined ? '' : JSON.stringify(r.body));
    const type = r.type ?? (r.bytes ? 'application/octet-stream' : 'application/json');
    return {
      status: r.status,
      headers: new Headers({ 'content-type': type }),
      text: async () => new TextDecoder().decode(bytes),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}
const token = (aud = 'https://api-cpe.sunat.gob.pe/v1/contribuyente/consultacpe'): Reply => ({ status: 200, body: { access_token: jwt(aud), expires_in: 3600 } });
/** Como responde SUNAT: el archivo (normalmente un ZIP) en base64. */
const file = (name: string, data: Uint8Array): Reply => ({ status: 200, body: { nomArchivo: name, valArchivo: b64(data) } });

function service(route: (url: string) => Reply, sire?: Partial<SireService>) {
  const { fetch, calls } = fakeFetch(route);
  const svc = new PurchaseFilesService(companies, new SunatRestClient({ fetch }), (sire ?? {}) as SireService);
  svc.sleep = async () => undefined;
  return { svc, calls };
}
const DOC = { ruc: '20553300429', type: '01', series: 'F001', number: 2259 };

describe('descarga de XML, CDR y PDF de compras', () => {
  it('pide los archivos como receptor y separa el XML del CDR que vienen en el ZIP', async () => {
    const zip = zipSync({ '20553300429-01-F001-2259.xml': enc(XML), 'R-20553300429-01-F001-2259.xml': enc(CDR) });
    const { svc, calls } = service((url) => {
      if (url.includes('oauth2')) return token();
      if (url.endsWith('/02')) return file('20553300429-01-F001-2259.zip', zip);
      if (url.endsWith('/01')) return file('20553300429-01-F001-2259.pdf', enc(PDF));
      return { status: 404 };
    });
    const result = await svc.download(COMPANY, [DOC], ['xml', 'cdr', 'pdf']);
    const item = result.items[0];
    expect(item.estado).toBe('ok');
    expect(result.resumen).toMatchObject({ solicitados: 1, ok: 1 });
    expect(Buffer.from(item.archivos.xml!.contenido_base64, 'base64').toString()).toBe(XML);
    expect(item.archivos.cdr!.nombre).toBe('R-20553300429-01-F001-2259.xml');
    expect(Buffer.from(item.archivos.pdf!.contenido_base64, 'base64').toString()).toBe(PDF);
    // El CDR vino con el XML: no se pide aparte.
    const files = calls.filter((u) => u.includes('consultacpe'));
    expect(files).toEqual([
      'https://api-cpe.sunat.gob.pe/v1/contribuyente/consultacpe/comprobantes/20553300429-01-F001-2259-2/02',
      'https://api-cpe.sunat.gob.pe/v1/contribuyente/consultacpe/comprobantes/20553300429-01-F001-2259-2/01',
    ]);
    const login = calls.find((u) => u.includes('oauth2'))!;
    expect(login).toContain('/clientessol/cid/oauth2/token/');
  });

  it('reintenta los 500 de SUNAT y marca parcial lo que no llegó', async () => {
    let tries = 0;
    const { svc } = service((url) => {
      if (url.includes('oauth2')) return token();
      if (url.endsWith('/02')) return ++tries < 3 ? { status: 500, body: { msg: 'error' } } : file('x.xml', enc(XML));
      if (url.endsWith('/03')) return { status: 404 };
      return { status: 404 };
    });
    const [item] = (await svc.download(COMPANY, [DOC], ['xml', 'cdr', 'pdf'])).items;
    expect(tries).toBe(3);
    expect(item.estado).toBe('parcial');
    expect(item.archivos.xml).not.toBeNull();
    expect(item.archivos.cdr).toBeNull();
    expect(item.mensaje).toContain('CDR, PDF');
  });

  it('distingue lo que SUNAT no tiene y lo que no se puede pedir', async () => {
    const { svc, calls } = service((url) => (url.includes('oauth2') ? token() : { status: 404 }));
    const docs = [DOC, { ruc: '20553300429', type: '01', series: '0001', number: 5 }, { ruc: '20553300429', type: '14', series: 'S001', number: 9 }];
    const result = await svc.download(COMPANY, docs, ['xml']);
    expect(result.items.map((i) => i.estado)).toEqual(['no_encontrado', 'no_disponible', 'no_disponible']);
    expect(calls.filter((u) => u.includes('consultacpe'))).toHaveLength(1);
  });

  it('si SUNAT niega el servicio a las credenciales responde 422 sin seguir', async () => {
    const { svc, calls } = service((url) => (url.includes('oauth2') ? token('https://api-cpe.sunat.gob.pe') : { status: 401, body: { msg: 'Unauthorized' } }));
    const err = await svc.download(COMPANY, [DOC, { ...DOC, number: 2260 }], ['xml']).catch((e) => e);
    expect(err).toBeInstanceOf(SunatInputError);
    expect(err.getResponse().payload).toMatchObject({ token_incluye_consulta_de_comprobantes: false });
    // Un reintento con token nuevo para el primero y nada para el segundo.
    expect(calls.filter((u) => u.includes('consultacpe'))).toHaveLength(2);
  });

  it('credenciales rechazadas al pedir el token: 422', async () => {
    const { svc } = service(() => ({ status: 401, body: { error: 'invalid_client' } }));
    await expect(svc.download(COMPANY, [DOC], ['xml'])).rejects.toBeInstanceOf(SunatInputError);
  });

  it('lo que no alcanza el tiempo vuelve como pendiente', async () => {
    const { svc } = service((url) => (url.includes('oauth2') ? token() : file('x.xml', enc(XML))));
    let t = 0;
    svc.now = () => (t += 60_000);
    const result = await svc.download(COMPANY, [DOC, { ...DOC, number: 2260 }, { ...DOC, number: 2261 }], ['xml']);
    expect(result.items.map((i) => i.estado)).toEqual(['ok', 'pendiente', 'pendiente']);
  });

  it('acepta el archivo en binario y las notas usan la letra de la serie', async () => {
    const { svc, calls } = service((url) => (url.includes('oauth2') ? token() : { status: 200, bytes: zipSync({ 'a.xml': enc(XML) }) }));
    const [item] = (await svc.download(COMPANY, [{ ruc: '20553300429', type: '07', series: 'B001', number: 7 }], ['xml'])).items;
    expect(item.estado).toBe('ok');
    expect(item.archivos.xml!.nombre).toBe('20553300429-07-B001-7.xml');
    expect(calls.at(-1)).toContain('/20553300429-B7-B001-7-2/02');
    expect(cpeCode('08', 'F001')).toBe('F8');
    expect(cpeCode('04', 'E001')).toBeNull();
  });

  it('por periodo toma la página del SIRE y el ZIP trae los archivos y un resumen', async () => {
    const report = {
      paginate: { page: 1, total_pages: 1, per_page: 20, items: 1, total_items: 1 },
      consultado: '2026-12-12T00:00:00.000Z',
      items: [{ emisor: { ruc: '20553300429' }, detalle: { tipo_comprobante: '01', serie: 'F001', numero: '00002259' } }],
    };
    const { svc } = service((url) => (url.includes('oauth2') ? token() : file('x.zip', zipSync({ 'b.xml': enc(XML) }))), { report: async () => report } as never);
    const q = PurchaseFilesQuerySchema.parse({ period: '202611', archivos: 'xml' });
    const result = await svc.byPeriod(COMPANY, q);
    expect(result.paginate.total_items).toBe(1);
    expect(result.items[0]).toMatchObject({ serie: 'F001', numero: 2259, estado: 'ok' });
    const zip = unzipSync(svc.zip(result));
    expect(Object.keys(zip).sort()).toEqual(['20553300429-01-F001-2259.xml', 'resumen.json']);
    expect(JSON.parse(strFromU8(zip['resumen.json'])).items[0].archivos).toEqual(['20553300429-01-F001-2259.xml']);
  });
});

describe('pedido de la descarga de compras', () => {
  it('valida la lista y los archivos', () => {
    const dto = PurchaseFilesSchema.parse({ comprobantes: [{ ruc_emisor: '20553300429', documento: 'nota_credito', serie: 'f001', numero: '15' }] });
    expect(dto).toMatchObject({ comprobantes: [{ ruc: '20553300429', type: '07', series: 'F001', number: 15 }], archivos: ['xml', 'cdr', 'pdf'], formato: 'json' });
    expect(PurchaseFilesSchema.safeParse({ comprobantes: [] }).success).toBe(false);
    expect(PurchaseFilesSchema.safeParse({ comprobantes: [{ ruc_emisor: '20553300429', documento: 'factura', serie: 'F001', numero: 1 }], archivos: ['xls'] }).success).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => ({ ruc_emisor: '20553300429', documento: 'factura', serie: 'F001', numero: i + 1 }));
    expect(PurchaseFilesSchema.safeParse({ comprobantes: many }).success).toBe(false);
    expect(PurchaseFilesQuerySchema.parse({ period: '202611' })).toMatchObject({ per_page: 20, archivos: ['xml', 'cdr', 'pdf'], formato: 'json' });
    expect(PurchaseFilesQuerySchema.safeParse({ period: '202611', per_page: '51' }).success).toBe(false);
  });

  it('devuelve la cuota de lo que no trajo archivos y responde ZIP si se pide', async () => {
    const refunds: number[] = [];
    const store = { refund: async (_k: unknown, n: number) => void refunds.push(n) } as unknown as ApiKeyStore;
    const items = ['ok', 'parcial', 'no_encontrado', 'error'].map((estado) => ({ estado, archivos: {} }));
    const files = { download: async () => ({ resumen: {}, items }), zip: () => Buffer.from('PK') } as unknown as PurchaseFilesService;
    const controller = new CompanyQueriesController({} as never, {} as never, files, store);
    const dto = PurchaseFilesSchema.parse({ comprobantes: Array.from({ length: 4 }, (_, i) => ({ ruc_emisor: '20553300429', documento: '01', serie: 'F001', numero: i + 1 })) });
    const json = await controller.purchaseFilesByList(COMPANY, {} as ApiKeyRecord, dto);
    expect(json).toMatchObject({ success: true, payload: { items } });
    expect(refunds).toEqual([2]);
    const zip = await controller.purchaseFilesByList(COMPANY, {} as ApiKeyRecord, { ...dto, formato: 'zip' });
    expect(zip).toBeInstanceOf(StreamableFile);
    expect((zip as StreamableFile).getHeaders()).toMatchObject({ type: 'application/zip', disposition: 'attachment; filename="compras-20000000001.zip"' });
  });

  it('cobra por comprobante pedido', () => {
    expect(purchaseFilesCost({ body: { comprobantes: [1, 2, 3] } })).toBe(3);
    expect(purchaseFilesCost({ body: { comprobantes: new Array(80) } })).toBe(50);
    expect(purchaseFilesCost({ query: { per_page: '10' } })).toBe(10);
    expect(purchaseFilesCost({ query: {} })).toBe(20);
  });
});
