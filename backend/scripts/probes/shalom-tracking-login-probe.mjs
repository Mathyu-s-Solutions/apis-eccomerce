// Desde el 30-nov-2026 Shalom pide iniciar sesión con Shalom Pro para rastrear. Esta prueba
// inicia sesión con la cuenta de la plataforma (secretos shalom-tracking-* de Secret Manager,
// que nunca se muestran) y prueba rastrea/buscar con una guía inventada en varias variantes,
// para ver qué deja pasar nginx:
//   - "nginx 403": nginx la cortó (lo que pasa en producción).
//   - JSON (p. ej. "No se encontró la orden de servicio"): llegó a Shalom, la variante sirve.
// Uso (lo corre el dueño de la cuenta): node scripts/probes/shalom-tracking-login-probe.mjs
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

const BASE = 'https://shalom.com.pe';
const SITEKEY = '6LeGp5EtAAAAADF5427odqjDKEoxPudnerojGTt2';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const secret = (name) => execSync(`gcloud secrets versions access latest --secret=${name} --project=mathyu-apis`, { encoding: 'utf8' }).trim();
const email = secret('shalom-tracking-email');
const password = secret('shalom-tracking-password');

const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ userAgent: UA, locale: 'es-PE' })).newPage();
await page.goto(`${BASE}/rastrea`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForFunction(() => !!window.grecaptcha, { timeout: 20000 });
const captcha = (action) =>
  page.evaluate(({ action, key }) => new Promise((res) => window.grecaptcha.ready(() => window.grecaptcha.execute(key, { action }).then(res))), { action, key: SITEKEY });

const h = { 'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest', Origin: BASE, Referer: `${BASE}/rastrea` };
async function session(key) {
  const r = await fetch(`${BASE}/api/local/session`, { headers: { ...h, 'X-Session-Key': key } });
  return { key, csrf: (await r.json()).csrf, cookies: (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]) };
}
const dec = (key, b) => {
  const r = Buffer.from(b, 'base64');
  const d = crypto.createDecipheriv('aes-256-cbc', Buffer.from(key, 'base64'), r.subarray(0, 16));
  return Buffer.concat([d.update(r.subarray(16)), d.final()]).toString();
};
async function post(s, path, body, extra = {}, cookies = []) {
  const all = [...s.cookies, ...cookies];
  const r = await fetch(`${BASE}/api/v1/web/${path}`, {
    method: 'POST',
    headers: { ...h, 'Content-Type': 'application/json', 'X-Proxy-Token': s.csrf, 'X-Session-Key': s.key, ...(all.length ? { cookie: all.join('; ') } : {}), ...extra },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let j = null;
  try {
    j = JSON.parse(text);
    if (j?.encrypted) j = JSON.parse(dec(s.key, j.data));
  } catch {}
  const set = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]);
  return { status: r.status, nginx: /<center>nginx<\/center>/.test(text), json: j, setCookies: set.map((c) => c.split('=')[0]), cookiePairs: set };
}
const show = (label, r) => console.log(label.padEnd(52), r.status, r.nginx ? 'nginx 403' : JSON.stringify({ success: r.json?.success, message: r.json?.message }).slice(0, 110));
const guide = () => ({ numero: '12345678', codigo: 'AB12', ose_id: '' });

const k1 = crypto.randomBytes(32).toString('base64');
let s1 = await session(k1);
const login = await post(s1, 'pro/login', { email, password, recaptcha_token: await captcha('rastrea_login') });
const tok = login.json?.data?.token?.access_token;
console.log('login'.padEnd(52), login.status, login.json?.success, login.json?.message ?? '', '| token:', tok ? `sí (expira en ${login.json.data.token.expires_in} s)` : 'NO', '| cookies del login:', login.setCookies.join(',') || 'ninguna');
if (!tok) process.exit(1);
const auth = { 'X-Auth-Token': tok };
const loginCookies = login.cookiePairs; // los valores no se imprimen
show('A) misma sesión del login, con X-Auth-Token', await post(s1, 'rastrea/buscar', { ...guide(), recaptcha_token: await captcha('rastrea_buscar') }, auth));
const s2 = await session(crypto.randomBytes(32).toString('base64'));
show('B) otra sesión (otra X-Session-Key), con X-Auth-Token', await post(s2, 'rastrea/buscar', { ...guide(), recaptcha_token: await captcha('rastrea_buscar') }, auth));
s1 = await session(k1);
show('C) misma X-Session-Key, csrf renovado, con token', await post(s1, 'rastrea/buscar', { ...guide(), recaptcha_token: await captcha('rastrea_buscar') }, auth));
show('D) misma sesión, sin X-Auth-Token', await post(s1, 'rastrea/buscar', { ...guide(), recaptcha_token: await captcha('rastrea_buscar') }, {}, loginCookies));
if (loginCookies.length) show('E) otra sesión, con token y las cookies del login', await post(await session(crypto.randomBytes(32).toString('base64')), 'rastrea/buscar', { ...guide(), recaptcha_token: await captcha('rastrea_buscar') }, auth, loginCookies));
await browser.close();
