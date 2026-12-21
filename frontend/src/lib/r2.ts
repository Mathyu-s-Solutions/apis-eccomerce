import { createHash, createHmac } from 'node:crypto';

const ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const BUCKET = process.env.R2_BUCKET ?? 'mathyu-apis';
const ACCESS_KEY = process.env.R2_ACCESS_KEY_ID;
const SECRET = process.env.R2_SECRET_KEY;

export function r2Configured(): boolean {
  return !!(ACCOUNT_ID && ACCESS_KEY && SECRET);
}

function sign(method: string, url: string, extra: Record<string, string> = {}, bodyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'): Record<string, string> {
  const now = new Date();
  const dateStamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const h: Record<string, string> = {
    host: new URL(url).host,
    'x-amz-content-sha256': bodyHash,
    'x-amz-date': amzDate,
    ...extra,
  };
  const sortedKeys = Object.keys(h).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${h[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const canonicalRequest = [method, new URL(url).pathname, '', canonicalHeaders, signedHeaders, bodyHash].join('\n');
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');
  const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest();
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${SECRET}`, dateStamp), 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return { ...h, authorization: `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${credentialScope},SignedHeaders=${signedHeaders},Signature=${signature}` };
}

/**
 * Sube un comprobante a R2 y devuelve la clave del objeto: `proofs/{id}` la primera
 * captura y `proofs/{id}-2`, `-3`… las demás de un pago en varias operaciones.
 */
export async function uploadProof(paymentId: string, data: Buffer, mime: string, number = 1): Promise<string> {
  const key = number > 1 ? `proofs/${paymentId}-${number}` : `proofs/${paymentId}`;
  const url = `https://${ACCOUNT_ID}.r2.cloudflarestorage.com/${BUCKET}/${key}`;
  const bodyHash = createHash('sha256').update(data).digest('hex');
  const res = await fetch(url, {
    method: 'PUT',
    headers: sign('PUT', url, { 'content-type': mime }, bodyHash),
    body: new Uint8Array(data),
  });
  if (!res.ok) throw new Error(`R2 PUT respondió HTTP ${res.status}`);
  return key;
}

/** Lee un comprobante desde R2. Devuelve null si no existe. */
export async function fetchProof(key: string): Promise<Buffer | null> {
  const url = `https://${ACCOUNT_ID}.r2.cloudflarestorage.com/${BUCKET}/${key}`;
  const res = await fetch(url, { headers: sign('GET', url) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`R2 GET respondió HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
