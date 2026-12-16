import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Meta firma cada webhook con la clave secreta de la app: `X-Hub-Signature-256: sha256=<hex>`,
 * HMAC-SHA256 del cuerpo tal como llegó (los bytes, no el JSON vuelto a serializar).
 */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!match) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(match[1], 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function signMetaBody(rawBody: string | Buffer, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}
