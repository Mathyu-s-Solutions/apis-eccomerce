/**
 * Servicio standalone de captcha con Playwright.
 * Deploy en la VM de Oracle Cloud Free Tier (o cualquier servidor con Node 20+).
 *
 * Instalar:   npm install playwright && npx playwright install chromium --with-deps
 * Arrancar:   CAPTCHA_SERVICE_SECRET=<secreto> node captcha-service.mjs
 *
 * ENV:
 *   PORT                      (default 3001)
 *   CAPTCHA_SERVICE_SECRET    clave que el API de GCP envía en X-Secret (obligatoria en prod)
 *   SHALOM_HEADLESS           true|false (default true)
 *   SHALOM_POOL_SIZE          páginas 'web' en el pool (default 1)
 */
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const PORT    = Number(process.env.PORT ?? 3001);
const SECRET  = process.env.CAPTCHA_SERVICE_SECRET ?? '';
const HEADLESS = process.env.SHALOM_HEADLESS !== 'false';
const POOL_SIZE = Number(process.env.SHALOM_POOL_SIZE ?? 1);
const PROXY_URL = process.env.CAPTCHA_PROXY_URL ?? ''; // e.g. http://user:pass@proxy.packetstream.io:31112
const NAV_MS  = 30_000;
const TOKEN_MS = 25_000;
const PAGE_TTL_MS = 5 * 60_000;

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const SITES = {
  web:  { url: 'https://shalom.com.pe/rastrea',                      siteKey: '6LeGp5EtAAAAADF5427odqjDKEoxPudnerojGTt2', enterprise: false },
  pro:  { url: 'https://pro.shalom.pe/login',                        siteKey: '6LeGp5EtAAAAADF5427odqjDKEoxPudnerojGTt2', enterprise: false },
  olva: { url: 'https://registrodeenvios.olvacourier.com/',          siteKey: '6Lfa4NosAAAAADgRBeI_fElqt1l4bmxfDCLX2Typ',  enterprise: true  },
};

// Estado del pool
let browser = null;
let context = null;
const slots  = []; // { page, site, navigatedAt, busy }
let launching = null;

async function launch() {
  console.log(`[captcha] Lanzando Chromium headless=${HEADLESS} pool=${POOL_SIZE} proxy=${PROXY_URL ? 'sí' : 'no'}`);
  const launchOpts = {
    headless: HEADLESS,
    args: [
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1920,1080',
    ],
  };
  if (PROXY_URL) launchOpts.proxy = { server: PROXY_URL };
  browser = await chromium.launch(launchOpts);
  context = await browser.newContext({
    userAgent: UA,
    locale: 'es-PE',
    timezoneId: 'America/Lima',
    viewport: { width: 1920, height: 1080 },
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    globalThis.chrome = { runtime: {}, loadTimes: () => null, csi: () => null, app: {} };
    const fp = [
      { name: 'Chrome PDF Plugin',  filename: 'internal-pdf-viewer',              description: 'Portable Document Format' },
      { name: 'Chrome PDF Viewer',  filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
      { name: 'Native Client',      filename: 'internal-nacl-plugin',              description: '' },
    ];
    Object.defineProperty(navigator, 'plugins', { get: () => Object.assign(fp, { item: i => fp[i], namedItem: () => null, refresh: () => null }) });
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
    Object.defineProperty(navigator, 'deviceMemory',        { get: () => 8 });
  });
  slots.length = 0;
  for (let i = 0; i < POOL_SIZE; i++) {
    const page = await context.newPage();
    await navigate(page, 'web');
    slots.push({ page, site: 'web', navigatedAt: Date.now(), busy: false });
  }
  console.log('[captcha] Listo');
}

async function navigate(page, site) {
  const { url, siteKey, enterprise } = SITES[site];
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_MS });
  if (enterprise) {
    await page.evaluate((key) => {
      if (document.getElementById('google-recaptcha-enterprise')) return;
      const s = document.createElement('script');
      s.id  = 'google-recaptcha-enterprise';
      s.src = `https://www.google.com/recaptcha/enterprise.js?render=${encodeURIComponent(key)}`;
      s.async = true;
      document.head.appendChild(s);
    }, siteKey);
  }
  await page.waitForFunction(
    (ent) => { const g = globalThis.grecaptcha; return ent ? !!g?.enterprise : !!g; },
    enterprise,
    { timeout: NAV_MS },
  ).catch(() => { throw new Error(`grecaptcha no cargó en ${url}`); });
}

async function ensureBrowser() {
  if (browser?.isConnected() && slots.length) return;
  if (launching) return launching;
  launching = launch().finally(() => { launching = null; });
  return launching;
}

async function teardown() {
  const b = browser;
  browser = null; context = null; slots.length = 0;
  try { await b?.close(); } catch {}
}

async function getToken(action, site) {
  if (!SITES[site]) throw Object.assign(new Error(`Sitio desconocido: ${site}`), { status: 400 });
  await ensureBrowser();

  // Adquirir slot
  const deadline = Date.now() + TOKEN_MS + 5000;
  let slot;
  for (;;) {
    slot = slots.find(s => s.site === site && !s.busy);
    if (slot) { slot.busy = true; break; }
    if (site !== 'web' && context && !slots.some(s => s.site === site)) {
      slot = { page: await context.newPage(), site, navigatedAt: 0, busy: true };
      slots.push(slot);
      break;
    }
    if (Date.now() > deadline) throw new Error('Pool ocupado');
    await new Promise(r => setTimeout(r, 50));
  }

  try {
    const stale = Date.now() - slot.navigatedAt > PAGE_TTL_MS;
    let fresh = false;
    if (stale || slot.page.isClosed()) {
      await navigate(slot.page, slot.site);
      slot.navigatedAt = Date.now();
      fresh = true;
    }
    if (fresh) await new Promise(r => setTimeout(r, 1200));

    const { siteKey, enterprise } = SITES[site];
    const token = await slot.page.evaluate(
      ({ action, fallback, enterprise, timeoutMs }) =>
        new Promise((resolve, reject) => {
          const w    = globalThis;
          const key  = (!enterprise && w.RECAPTCHA_SITE_KEY) || fallback;
          const cli  = enterprise ? w.grecaptcha?.enterprise : w.grecaptcha;
          if (!cli) return reject(new Error('grecaptcha no cargó'));
          const t    = setTimeout(() => reject(new Error('timeout grecaptcha')), timeoutMs);
          cli.ready(() => cli.execute(key, { action }).then(tk => { clearTimeout(t); resolve(tk); }).catch(e => { clearTimeout(t); reject(e); }));
        }),
      { action, fallback: siteKey, enterprise, timeoutMs: TOKEN_MS },
    );
    if (!token) throw new Error('token vacío');
    return token;
  } finally {
    slot.busy = false;
  }
}

// ── HTTP server ──────────────────────────────────────────────────────────────

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  if (SECRET && req.headers['x-secret'] !== SECRET) return json(res, 401, { error: 'Unauthorized' });

  if (req.method === 'GET' && req.url === '/health') return json(res, 200, { ok: true });

  if (req.method === 'POST' && req.url === '/token') {
    let body = '';
    req.on('data', d => (body += d));
    req.on('end', async () => {
      let parsed;
      try { parsed = JSON.parse(body); } catch { return json(res, 400, { error: 'JSON inválido' }); }
      const { action, site = 'web' } = parsed;
      if (!action) return json(res, 400, { error: 'action requerida' });
      try {
        const token = await getToken(action, site);
        json(res, 200, { token });
      } catch (err) {
        console.error('[captcha] Error:', err.message);
        await teardown(); // Reset del navegador para el próximo intento
        json(res, err.status ?? 502, { error: err.message });
      }
    });
    return;
  }

  json(res, 404, { error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => console.log(`[captcha-service] Escuchando en :${PORT}`));
process.on('SIGTERM', async () => { await teardown(); server.close(); });
