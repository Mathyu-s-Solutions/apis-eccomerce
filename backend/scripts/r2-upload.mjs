// Sube un archivo grande a Cloudflare R2 por multipart (S3 API + AWS Sig V4), sin
// dependencias. Wrangler corta en 300 MiB; esto no. Lee las credenciales del entorno:
//
//   R2_ACCOUNT_ID   id de cuenta de Cloudflare (85099ddbe138f65fec4852d7e5a34736)
//   R2_ACCESS_KEY_ID / R2_SECRET_KEY   token S3 de R2 (Object Read & Write)
//   R2_BUCKET       nombre del bucket (por defecto: mathyu-apis)
//
//   node scripts/r2-upload.mjs <archivo local> <clave en R2> [content-type]
//
// Ej.: node scripts/r2-upload.mjs ./out/data.bin reniec/data.bin application/octet-stream
import fs from 'node:fs';
import { createHash, createHmac } from 'node:crypto';

const ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const ACCESS_KEY = process.env.R2_ACCESS_KEY_ID;
const SECRET = process.env.R2_SECRET_KEY;
const BUCKET = process.env.R2_BUCKET ?? 'mathyu-apis';

const [filePath, key, contentType = 'application/octet-stream'] = process.argv.slice(2);
if (!filePath || !key) {
  console.error('Uso: node scripts/r2-upload.mjs <archivo local> <clave en R2> [content-type]');
  process.exit(1);
}
if (!ACCOUNT_ID || !ACCESS_KEY || !SECRET) {
  console.error('Faltan R2_ACCOUNT_ID, R2_ACCESS_KEY_ID o R2_SECRET_KEY en el entorno.');
  process.exit(1);
}

const HOST = `${ACCOUNT_ID}.r2.cloudflarestorage.com`;
const BASE = `https://${HOST}`;
const PART_SIZE = 100 * 1024 * 1024; // 100 MiB por parte
const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// Firma AWS Sig V4 (region=auto, service=s3). `query` ya viene canónico (ordenado y codificado).
function sign(method, path, query, headers, bodyHash) {
  const now = new Date();
  const dateStamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const h = { ...headers, host: HOST, 'x-amz-content-sha256': bodyHash, 'x-amz-date': amzDate };
  const keys = Object.keys(h).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonicalHeaders = keys.map((k) => `${k}:${lower[k]}\n`).join('');
  const signedHeaders = keys.join(';');
  const canonicalRequest = [method, path, query, canonicalHeaders, signedHeaders, bodyHash].join('\n');
  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');
  const hmac = (k, d) => createHmac('sha256', k).update(d).digest();
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${SECRET}`, dateStamp), 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return {
    ...h,
    authorization: `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`,
  };
}

const path = `/${BUCKET}/${key.split('/').map(enc).join('/')}`;

async function main() {
  const size = fs.statSync(filePath).size;
  const parts = Math.ceil(size / PART_SIZE);
  console.log(`Subiendo ${(size / 1e6).toFixed(0)} MB a r2://${BUCKET}/${key} en ${parts} partes…`);

  // 1. Iniciar multipart.
  const createRes = await fetch(`${BASE}${path}?uploads=`, {
    method: 'POST',
    headers: sign('POST', path, 'uploads=', { 'content-type': contentType }, EMPTY_HASH),
  });
  const createXml = await createRes.text();
  if (!createRes.ok) throw new Error(`CreateMultipartUpload HTTP ${createRes.status}: ${createXml}`);
  const uploadId = createXml.match(/<UploadId>([^<]+)<\/UploadId>/)?.[1];
  if (!uploadId) throw new Error(`Sin UploadId en la respuesta: ${createXml}`);

  // 2. Subir cada parte.
  const fd = fs.openSync(filePath, 'r');
  const etags = [];
  try {
    for (let i = 0; i < parts; i++) {
      const start = i * PART_SIZE;
      const len = Math.min(PART_SIZE, size - start);
      const body = Buffer.allocUnsafe(len);
      fs.readSync(fd, body, 0, len, start);
      const partNo = i + 1;
      const q = `partNumber=${partNo}&uploadId=${enc(uploadId)}`;
      const hash = createHash('sha256').update(body).digest('hex');
      const res = await fetch(`${BASE}${path}?${q}`, {
        method: 'PUT',
        headers: sign('PUT', path, q, {}, hash),
        body: new Uint8Array(body),
      });
      if (!res.ok) throw new Error(`UploadPart ${partNo} HTTP ${res.status}: ${await res.text()}`);
      const etag = res.headers.get('etag');
      if (!etag) throw new Error(`Parte ${partNo} sin ETag`);
      etags.push({ partNo, etag });
      console.log(`  parte ${partNo}/${parts} ✓ (${(len / 1e6).toFixed(0)} MB)`);
    }
  } finally {
    fs.closeSync(fd);
  }

  // 3. Completar.
  const xml = `<CompleteMultipartUpload>${etags
    .map((p) => `<Part><PartNumber>${p.partNo}</PartNumber><ETag>${p.etag}</ETag></Part>`)
    .join('')}</CompleteMultipartUpload>`;
  const q = `uploadId=${enc(uploadId)}`;
  const bodyHash = createHash('sha256').update(xml).digest('hex');
  const res = await fetch(`${BASE}${path}?${q}`, {
    method: 'POST',
    headers: sign('POST', path, q, { 'content-type': 'application/xml' }, bodyHash),
    body: xml,
  });
  const out = await res.text();
  if (!res.ok || /<Error>/.test(out)) throw new Error(`CompleteMultipartUpload HTTP ${res.status}: ${out}`);
  console.log(`Listo: r2://${BUCKET}/${key}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
