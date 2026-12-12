#!/usr/bin/env node
/**
 * Publica los servidores MCP en el registro oficial (registry.modelcontextprotocol.io), igual
 * que `mcp-publisher login http` + `publish`, sin instalar el CLI.
 *
 * El nombre com.mathyusolutions.<sub>/mcp se prueba con el archivo
 * https://<sub>.mathyusolutions.com/.well-known/mcp-registry-auth (frontend/src/app/.well-known),
 * firmando la hora con la clave privada Ed25519, que NO está en el repo
 * (por defecto ~/.mcp-registry/ed25519.pem; otra ruta con MCP_REGISTRY_KEY).
 *
 *   node mcp-registry/publish.mjs --login-only shalom.server.json   # prueba el login, no publica
 *   node mcp-registry/publish.mjs shalom.server.json olva.server.json
 *
 * Para cambiar una ficha ya publicada, sube "version" en su JSON: el registro no admite repetirla.
 */
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REGISTRY = 'https://registry.modelcontextprotocol.io';
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const loginOnly = args.includes('--login-only');
const files = args.filter((a) => !a.startsWith('--'));
if (files.length === 0) {
  console.error('Uso: node mcp-registry/publish.mjs [--login-only] <archivo.server.json>...');
  process.exit(1);
}

const key = createPrivateKey(readFileSync(process.env.MCP_REGISTRY_KEY ?? join(homedir(), '.mcp-registry', 'ed25519.pem')));

async function post(path, body, token) {
  const res = await fetch(`${REGISTRY}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${text}`);
  return JSON.parse(text);
}

/** Token del registro para un dominio: firma la hora (RFC 3339, sin milisegundos) con la clave. */
async function login(domain) {
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const signed = sign(null, Buffer.from(timestamp), key).toString('hex');
  const { registry_token } = await post('/v0/auth/http', { domain, timestamp, signed_timestamp: signed });
  return registry_token;
}

for (const file of files) {
  const server = JSON.parse(readFileSync(resolve(here, file), 'utf8'));
  // com.mathyusolutions.shalom/mcp → shalom.mathyusolutions.com
  const domain = server.name.split('/')[0].split('.').reverse().join('.');
  const token = await login(domain);
  if (loginOnly) {
    console.log(`${server.name}: login OK con ${domain}`);
    continue;
  }
  const out = await post('/v0/publish', server, token);
  const meta = out._meta?.['io.modelcontextprotocol.registry/official'];
  console.log(`${server.name}@${server.version}: publicado${meta?.status ? ` (${meta.status})` : ''}`);
}
