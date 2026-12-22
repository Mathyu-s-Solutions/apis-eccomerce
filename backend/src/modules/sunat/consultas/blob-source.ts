import { createHash, createHmac } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

/** De dónde se leen los archivos del padrón: una carpeta local o un bucket de Cloud Storage. */
export interface BlobSource {
  /** Lee un archivo completo, o solo el rango de bytes [start, end]. */
  read(name: string, range?: { start: number; end: number }): Promise<Buffer>;
  /**
   * Abre un archivo entero como stream, para recorrerlo sin cargarlo en memoria
   * (p. ej. buscar por nombre en todo el padrón RENIEC). No todos los orígenes lo
   * implementan.
   */
  openStream?(name: string): Promise<Readable>;
}

/** Un stream puede tardar más que una lectura por rango: no lo cortamos a los 15 s. */
const STREAM_TIMEOUT_MS = 10 * 60_000;

export class FileBlobSource implements BlobSource {
  constructor(private readonly dir: string) {}

  async read(name: string, range?: { start: number; end: number }): Promise<Buffer> {
    const file = path.join(this.dir, name);
    if (!range) return fs.readFile(file);
    const handle = await fs.open(file, 'r');
    try {
      const length = range.end - range.start + 1;
      const { buffer } = await handle.read(Buffer.allocUnsafe(length), 0, length, range.start);
      return buffer;
    } finally {
      await handle.close();
    }
  }

  async openStream(name: string): Promise<Readable> {
    return createReadStream(path.join(this.dir, name));
  }
}

const METADATA_TOKEN = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

/**
 * Cloud Storage por su API JSON, con el token de la cuenta de servicio de
 * Cloud Run (servidor de metadatos). Sin SDK: solo hacen falta lecturas por rango.
 */
export class GcsBlobSource implements BlobSource {
  private token?: { value: string; expiresAt: number };

  constructor(
    private readonly bucket: string,
    private readonly prefix: string,
    private readonly timeoutMs = 15_000,
    /** Token fijo (desarrollo local): `gcloud auth print-access-token`. */
    private readonly staticToken?: string,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.staticToken) return this.staticToken;
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const res = await fetch(METADATA_TOKEN, { headers: { 'metadata-flavor': 'Google' }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`El servidor de metadatos respondió HTTP ${res.status}`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return json.access_token;
  }

  async read(name: string, range?: { start: number; end: number }): Promise<Buffer> {
    const object = encodeURIComponent(this.prefix ? `${this.prefix}/${name}` : name);
    const res = await fetch(`https://storage.googleapis.com/storage/v1/b/${this.bucket}/o/${object}?alt=media`, {
      headers: { authorization: `Bearer ${await this.accessToken()}`, ...(range ? { range: `bytes=${range.start}-${range.end}` } : {}) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 401) this.token = undefined;
    if (!res.ok) throw new Error(`Cloud Storage respondió HTTP ${res.status} al leer ${name}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async openStream(name: string): Promise<Readable> {
    const object = encodeURIComponent(this.prefix ? `${this.prefix}/${name}` : name);
    const res = await fetch(`https://storage.googleapis.com/storage/v1/b/${this.bucket}/o/${object}?alt=media`, {
      headers: { authorization: `Bearer ${await this.accessToken()}` },
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
    if (res.status === 401) this.token = undefined;
    if (!res.ok || !res.body) throw new Error(`Cloud Storage respondió HTTP ${res.status} al abrir ${name}`);
    return Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  }
}

/**
 * Cloudflare R2 con la API S3-compatible (AWS Signature V4).
 * Region siempre es "auto" según la documentación de R2.
 */
export class R2BlobSource implements BlobSource {
  constructor(
    private readonly accountId: string,
    private readonly bucket: string,
    private readonly prefix: string,
    private readonly accessKeyId: string,
    private readonly secretKey: string,
    private readonly timeoutMs = 15_000,
  ) {}

  async read(name: string, range?: { start: number; end: number }): Promise<Buffer> {
    const key = this.prefix ? `${this.prefix}/${name}` : name;
    const url = `https://${this.accountId}.r2.cloudflarestorage.com/${this.bucket}/${key}`;
    const res = await fetch(url, {
      headers: this.sign('GET', url, range ? `bytes=${range.start}-${range.end}` : undefined),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`R2 respondió HTTP ${res.status} al leer ${name}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async openStream(name: string): Promise<Readable> {
    const key = this.prefix ? `${this.prefix}/${name}` : name;
    const url = `https://${this.accountId}.r2.cloudflarestorage.com/${this.bucket}/${key}`;
    const res = await fetch(url, {
      headers: this.sign('GET', url),
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
    if (!res.ok || !res.body) throw new Error(`R2 respondió HTTP ${res.status} al abrir ${name}`);
    return Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  }

  private sign(method: string, url: string, range?: string): Record<string, string> {
    const now = new Date();
    const dateStamp = now.toISOString().slice(0, 10).replace(/-/g, '');
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const bodyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

    const h: Record<string, string> = {
      host: new URL(url).host,
      'x-amz-content-sha256': bodyHash,
      'x-amz-date': amzDate,
    };
    if (range) h['range'] = range;

    const sortedKeys = Object.keys(h).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${h[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [method, new URL(url).pathname, '', canonicalHeaders, signedHeaders, bodyHash].join('\n');

    const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');

    const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest();
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${this.secretKey}`, dateStamp), 'auto'), 's3'), 'aws4_request');
    const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');

    return { ...h, authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope},SignedHeaders=${signedHeaders},Signature=${signature}` };
  }
}

/** `gs://bucket/prefijo`, `r2://bucket/prefijo` o una ruta local (también `file:///ruta`). */
export function blobSourceFrom(
  url: string,
  opts: { timeoutMs?: number; token?: string; r2AccountId?: string; r2AccessKeyId?: string; r2SecretKey?: string } = {},
): BlobSource {
  const r2 = /^r2:\/\/([^/]+)\/?(.*)$/.exec(url);
  if (r2 && opts.r2AccountId && opts.r2AccessKeyId && opts.r2SecretKey)
    return new R2BlobSource(opts.r2AccountId, r2[1], r2[2].replace(/\/+$/, ''), opts.r2AccessKeyId, opts.r2SecretKey, opts.timeoutMs);
  const gs = /^gs:\/\/([^/]+)\/?(.*)$/.exec(url);
  if (gs) return new GcsBlobSource(gs[1], gs[2].replace(/\/+$/, ''), opts.timeoutMs, opts.token);
  return new FileBlobSource(url.replace(/^file:\/\//, ''));
}
