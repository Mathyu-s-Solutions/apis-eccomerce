import { StringDecoder } from 'node:string_decoder';
import { createGunzip, gunzipSync } from 'node:zlib';
import type { BlobSource } from './blob-source';
import { MIN_SCORE, probeGroups, type ReniecMatch, scoreName, TopMatches, tokenizeName } from './reniec-search';

export interface ReniecRecord {
  dni: string;
  /** Apellidos y nombres juntos (apellido paterno, materno, nombres). */
  nombre: string;
  /** Todas las columnas del padrón tal como se guardaron (campo 0 = DNI). Ver reniec-build.mjs. */
  fields: string[];
}

interface Manifest {
  version: string;
  records: number;
  blocks: number;
  data: string;
  index: string;
  /** Archivo liviano "dni|nombre" para la búsqueda por nombre. Ausente en índices viejos. */
  names?: string;
  /** Si los nombres en `names` ya están normalizados (el buscador no los re-normaliza). */
  namesNormalized?: boolean;
}

interface Loaded {
  manifest: Manifest;
  dir: string;
  firstDni: Float64Array;
  offset: Float64Array;
  length: Uint32Array;
  loadedAt: number;
}

const INDEX_ENTRY = 20;
const RELOAD_MS = 60 * 60_000; // el RENIEC no cambia a diario: recarga cada hora
const CACHED_BLOCKS = 256;

/**
 * Lee el índice que genera scripts/reniec-build.mjs: mismo formato que el
 * padrón RUC pero con clave DNI (8 dígitos). El índice (~1 MB) vive en memoria
 * y cada consulta trae un solo bloque (~10 KB) desde Cloud Storage.
 */
export class ReniecReader {
  private loaded?: Loaded;
  private loading?: Promise<Loaded>;
  private readonly blocks = new Map<number, string>();

  constructor(private readonly source: BlobSource) {}

  private async load(): Promise<Loaded> {
    let dir = '';
    try {
      dir = String((JSON.parse((await this.source.read('current.json')).toString('utf8')) as { path?: string }).path ?? '');
    } catch {
      dir = '';
    }
    if (this.loaded && this.loaded.dir === dir && dir) {
      this.loaded.loadedAt = Date.now();
      return this.loaded;
    }
    const at = (name: string) => (dir ? `${dir}/${name}` : name);
    const manifest = JSON.parse((await this.source.read(at('manifest.json'))).toString('utf8')) as Manifest;
    const index = await this.source.read(at(manifest.index));
    const n = Math.floor(index.length / INDEX_ENTRY);
    const loaded: Loaded = { manifest, dir, firstDni: new Float64Array(n), offset: new Float64Array(n), length: new Uint32Array(n), loadedAt: Date.now() };
    for (let i = 0; i < n; i++) {
      loaded.firstDni[i] = index.readDoubleLE(i * INDEX_ENTRY);
      loaded.offset[i] = index.readDoubleLE(i * INDEX_ENTRY + 8);
      loaded.length[i] = index.readUInt32LE(i * INDEX_ENTRY + 16);
    }
    this.blocks.clear();
    this.loaded = loaded;
    return loaded;
  }

  private async ready(force = false): Promise<Loaded> {
    if (!force && this.loaded && Date.now() - this.loaded.loadedAt < RELOAD_MS) return this.loaded;
    if (force && this.loaded) this.loaded = { ...this.loaded, dir: `${this.loaded.dir}#stale` };
    this.loading ??= this.load().finally(() => { this.loading = undefined; });
    try {
      return await this.loading;
    } catch (e) {
      if (this.loaded) return this.loaded;
      throw e;
    }
  }

  async info(): Promise<{ version: string; records: number }> {
    const { manifest } = await this.ready();
    return { version: manifest.version, records: manifest.records };
  }

  async find(dni: string): Promise<ReniecRecord | null> {
    try {
      return await this.lookup(dni, await this.ready());
    } catch {
      return this.lookup(dni, await this.ready(true));
    }
  }

  private async lookup(dni: string, idx: Loaded): Promise<ReniecRecord | null> {
    const key = Number(dni);
    let lo = 0;
    let hi = idx.firstDni.length - 1;
    let block = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (idx.firstDni[mid] <= key) { block = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (block < 0) return null;

    let text = this.blocks.get(block);
    if (text === undefined) {
      const start = idx.offset[block];
      const data = await this.source.read(idx.dir ? `${idx.dir}/${idx.manifest.data}` : idx.manifest.data, { start, end: start + idx.length[block] - 1 });
      text = gunzipSync(data).toString('utf8');
      if (this.blocks.size >= CACHED_BLOCKS) this.blocks.delete(this.blocks.keys().next().value as number);
      this.blocks.set(block, text);
    }
    const needle = `${dni}|`;
    const at = text.startsWith(needle) ? 0 : text.indexOf(`\n${needle}`) + 1;
    if (at === 0 && !text.startsWith(needle)) return null;
    const end = text.indexOf('\n', at);
    const fields = text.slice(at, end === -1 ? undefined : end).split('|');
    // El nombre son los campos 1-3 (apellido paterno, materno, nombres). En índices
    // viejos solo hay "dni|nombre", así que slice(1,4) devuelve ese único campo.
    const nombre = fields.slice(1, 4).filter(Boolean).join(' ');
    return { dni, nombre, fields };
  }

  /**
   * Recorre todos los nombres (streaming, sin cargar el padrón en memoria) y
   * devuelve las mejores coincidencias difusas con `query`. Usa el archivo liviano
   * "dni|nombre" (manifest.names) si existe; si no, recae en data.bin, que en los
   * índices viejos ya es ese mismo formato.
   */
  async search(query: string, limit = 50): Promise<ReniecMatch[]> {
    const queryTokens = tokenizeName(query);
    if (!queryTokens.length) return [];
    if (!this.source.openStream) throw new Error('El origen del padrón no permite streaming.');

    const idx = await this.ready();
    const nameFile = idx.manifest.names ?? idx.manifest.data;
    const name = idx.dir ? `${idx.dir}/${nameFile}` : nameFile;
    // names.bin ya viene normalizado (solo partir por espacios); data.bin de respaldo, no.
    const preNormalized = idx.manifest.names ? idx.manifest.namesNormalized === true : false;

    // Filtro barato: para llegar al umbral casi toda palabra buscada debe calzar, así que
    // exigimos que el nombre contenga al menos una mitad de CADA palabra. Una errata de una
    // letra no rompe ambas mitades, así que no se pierden esas coincidencias. Descartamos
    // así la puntuación cara en casi todas las 37M filas.
    const groups = preNormalized ? probeGroups(queryTokens) : [];

    const stream = await this.source.openStream(name);
    const gunzip = createGunzip();
    const decoder = new StringDecoder('utf8');
    const top = new TopMatches(limit);
    let carry = '';

    const consume = (line: string): void => {
      const bar = line.indexOf('|');
      if (bar < 0) return;
      const rest = line.slice(bar + 1);
      let nameTokens: string[];
      let display: string;
      if (preNormalized && rest.indexOf('|') < 0) {
        // Camino normal: "dni|APELLIDOS NOMBRES" ya normalizado.
        for (let g = 0; g < groups.length; g++) {
          const probes = groups[g];
          let hit = false;
          for (let i = 0; i < probes.length; i++) if (rest.indexOf(probes[i]) >= 0) { hit = true; break; }
          if (!hit) return; // a esta palabra no la calza ni de lejos: descartar la fila
        }
        display = rest;
        nameTokens = rest ? rest.split(' ') : [];
      } else {
        // Respaldo (índice viejo o data.bin con 16 campos): tomar campos 1-3 y normalizar.
        const nombre = rest.indexOf('|') < 0 ? rest : rest.split('|').slice(0, 3).join(' ');
        display = nombre.replace(/\s+/g, ' ').trim();
        nameTokens = tokenizeName(nombre);
      }
      const score = scoreName(queryTokens, nameTokens);
      if (score >= MIN_SCORE) top.add({ dni: line.slice(0, bar), nombre: display, score });
    };

    await new Promise<void>((resolve, reject) => {
      const fail = (e: unknown) => { stream.destroy(); reject(e instanceof Error ? e : new Error(String(e))); };
      stream.on('error', fail);
      gunzip.on('error', fail);
      gunzip.on('data', (chunk: Buffer) => {
        carry += decoder.write(chunk);
        let from = 0;
        let nl: number;
        while ((nl = carry.indexOf('\n', from)) !== -1) {
          consume(carry.slice(from, nl));
          from = nl + 1;
        }
        carry = carry.slice(from);
      });
      gunzip.on('end', () => {
        carry += decoder.end();
        consume(carry);
        resolve();
      });
      stream.pipe(gunzip);
    });

    return top.results();
  }
}
