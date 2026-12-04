import crypto from 'node:crypto';
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { type Browser, type BrowserContext, chromium, type Page } from 'patchright';
import { UpstreamError } from '../../common/errors/upstream.error';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import type { ShalomSearch } from './shalom.mapper';

/** Una guía buscada y sus estados (misma forma que ShalomService usa internamente). */
export interface ShalomLookup {
  oseId: string;
  search: ShalomSearch;
  message?: string;
  data: Record<string, any> | null;
}

export type BrowserLookupBy = { orderNumber: string; orderCode: string };

const WEB = 'https://shalom.com.pe';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
/** La sesión del login de rastreo dura ~30 min; se renueva antes. */
const SESSION_TTL_MS = 25 * 60_000;
const NAV_TIMEOUT_MS = 45_000;
/** Cuánto se espera la respuesta de buscar tras enviar el formulario. */
const BUSCAR_WAIT_MS = 30_000;
/**
 * Lo que el rastreo no necesita: no se baja, para ahorrar ancho de banda del proxy (DataImpulse
 * cobra por GB). Va por CDP (Network.setBlockedURLs) y NO con context.route: route desactiva la
 * caché HTTP de Chromium y cada búsqueda volvía a bajar ~2.1 MB de JS (con caché: ~55 KB). El
 * reCAPTCHA no entra en ningún patrón. Medido el 3-dic-2026: login 4.9 → 1.8 MB.
 */
const BLOCKED_URLS = [
  // Imágenes, fuentes y media.
  '*.png*', '*.jpg*', '*.jpeg*', '*.gif*', '*.webp*', '*.svg*', '*.ico*', '*.woff*', '*.ttf*', '*.otf*', '*.mp4*', '*.webm*',
  // Analítica y chat.
  '*googletagmanager.com*', '*google-analytics.com*', '*doubleclick.net*', '*metricool.com*', '*botmaker.com*',
  // La lista de agencias (2.7 MB) que la web pide al cargar; el login y el rastreo no la usan.
  '*/api/v1/web/agencias/listar*',
];

/**
 * Rastrea guías de Shalom con un navegador real sigiloso (patchright) que sale por la IP
 * residencial peruana del proxy (SHALOM_WEB_PROXY_URL). Desde el 30-nov-2026 Shalom exige
 * iniciar sesión y resuelve un reCAPTCHA v3 que solo pasa un navegador real; patchright headless
 * lo logra donde fetch + token de servicio no (ver investigacion-upstreams y la memoria del
 * proyecto). Inicia sesión una vez con la cuenta de la plataforma y reutiliza la página para
 * cada búsqueda; serializa (un navegador por instancia). Para el rastreo arbitrario por
 * número + clave; las guías creadas por la API se rastrean antes con la cuenta Pro (sin navegador).
 */
@Injectable()
export class ShalomBrowserTracker implements OnModuleDestroy {
  private readonly logger = new Logger(ShalomBrowserTracker.name);
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private loginAt = 0;
  /** Serializa: un solo navegador, una búsqueda a la vez. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(@Inject(CONFIG_TOKEN) private readonly config: AppConfig) {}

  /** Activo solo con modo navegador, proxy y credenciales de la plataforma. */
  get enabled(): boolean {
    const s = this.config.shalom;
    return s.trackingMode === 'browser' && !!s.webProxyUrl && !!s.tracking.email && !!s.tracking.password;
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  /**
   * Deja el navegador lanzado y con sesión iniciada (sin buscar nada), para que el próximo rastreo
   * no arranque en frío (Chrome + login tardan ~25 s). Lo llama el cron cada tick. No lanza.
   */
  async warmup(): Promise<void> {
    if (!this.enabled) return;
    const run = this.chain.then(
      () => this.session().then(() => undefined),
      () => this.session().then(() => undefined),
    );
    this.chain = run.catch(() => undefined);
    await run.catch((err) => this.logger.warn(`Pre-calentado del navegador falló: ${String(err)}`));
  }

  /** Rastrea una guía por número + clave. `null` = Shalom no la tiene. Serializado. */
  async lookup(by: BrowserLookupBy): Promise<ShalomLookup | null> {
    const run = this.chain.then(
      () => this.doLookup(by),
      () => this.doLookup(by),
    );
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doLookup(by: BrowserLookupBy): Promise<ShalomLookup | null> {
    const page = await this.session();
    const cap: { key?: string; buscar?: any; estados?: any; buscarStatus?: number } = {};
    const onReq = (r: { url(): string; headers(): Record<string, string> }) => {
      if (/rastrea\/(buscar|estados)/.test(r.url())) {
        const k = r.headers()['x-session-key'];
        if (k) cap.key = k;
      }
    };
    const onRes = async (r: { url(): string; status(): number; text(): Promise<string> }) => {
      const m = r.url().match(/rastrea\/(buscar|estados)/);
      if (!m) return;
      try {
        const body = JSON.parse(await r.text());
        cap[m[1] as 'buscar' | 'estados'] = body;
        if (m[1] === 'buscar') cap.buscarStatus = r.status();
      } catch {
        /* ignore */
      }
    };
    page.on('request', onReq as never);
    page.on('response', onRes as never);
    try {
      await page.goto(`${WEB}/rastrea/`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await page.waitForResponse((r) => /recaptcha\/api2\/anchor/.test(r.url()), { timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      await this.fillSearch(page, by);
      // Enviar con reintentos: el POST de buscar solo sale cuando grecaptcha terminó de inicializar.
      for (let attempt = 0; attempt < 4 && cap.buscarStatus === undefined; attempt++) {
        await page.getByRole('button', { name: /buscar/i }).first().click().catch(() => undefined);
        for (let i = 0; i < 20 && cap.buscarStatus === undefined; i++) await page.waitForTimeout(500);
      }
      await this.waitFor(() => cap.buscarStatus !== undefined, BUSCAR_WAIT_MS, page);
      if (cap.buscarStatus === undefined) throw new UpstreamError('shalom', 'El rastreo por navegador no obtuvo respuesta de Shalom.', { status: 502 });
      const buscar = this.decryptMaybe(cap.key, cap.buscar);
      if (buscar?.success === false || !buscar?.data?.ose_id) return null; // Shalom no tiene esa guía con esa clave.
      // Los estados llegan justo después del buscar (la página carga el detalle de la guía encontrada).
      await this.waitFor(() => cap.estados !== undefined, 10_000, page);
      const estados = this.decryptMaybe(cap.key, cap.estados);
      return { oseId: String(buscar.data.ose_id), search: buscar.data as ShalomSearch, message: estados?.message, data: estados?.data ?? null };
    } finally {
      page.off('request', onReq as never);
      page.off('response', onRes as never);
    }
  }

  private async fillSearch(page: Page, by: BrowserLookupBy): Promise<void> {
    await page.waitForSelector('input', { timeout: 20_000 });
    for (const input of await page.$$('input')) {
      const ph = (await input.getAttribute('placeholder')) ?? '';
      if (/c[oó]digo/i.test(ph)) await input.fill(by.orderCode);
      else if (/orden/i.test(ph)) await input.fill(by.orderNumber);
    }
  }

  /** La respuesta de Shalom puede venir AES-256-CBC cifrada con la sessionKey (igual que el web client). */
  private decryptMaybe(sessionKeyB64: string | undefined, payload: any): any {
    if (payload?.encrypted !== true || !payload?.data || !sessionKeyB64) return payload;
    try {
      const raw = Buffer.from(payload.data, 'base64');
      const key = Buffer.from(sessionKeyB64, 'base64');
      const d = crypto.createDecipheriv('aes-256-cbc', key, raw.subarray(0, 16));
      const txt = Buffer.concat([d.update(raw.subarray(16)), d.final()]).toString('utf8');
      return JSON.parse(txt);
    } catch (err) {
      throw new UpstreamError('shalom', 'No se pudo descifrar la respuesta de Shalom (navegador).', { cause: err });
    }
  }

  // ─── Sesión del navegador ──────────────────────────────────────────────────

  /** La página logueada, reutilizada; reinicia sesión si venció o se cayó. */
  private async session(): Promise<Page> {
    if (this.page && !this.page.isClosed() && Date.now() - this.loginAt < SESSION_TTL_MS) return this.page;
    await this.close();
    return this.login();
  }

  private stickyProxy(): { server: string; username: string; password: string } {
    const u = new URL(this.config.shalom.webProxyUrl!);
    return {
      server: `${u.protocol}//${u.host}`,
      username: `${u.username}__cr.pe__sid.${crypto.randomBytes(8).toString('hex')}`,
      password: u.password,
    };
  }

  private async login(): Promise<Page> {
    const { email, password } = this.config.shalom.tracking;
    this.browser = await chromium.launch({ headless: true, proxy: this.stickyProxy() });
    this.context = await this.browser.newContext({ locale: 'es-PE', timezoneId: 'America/Lima', userAgent: UA });
    const page = await this.context.newPage();
    await this.blockUnneeded(page);
    let loginStatus: number | undefined;
    const onRes = (r: { url(): string; status(): number }) => {
      if (/pro\/login/.test(r.url())) loginStatus = r.status();
    };
    page.on('response', onRes as never);
    try {
      await page.goto(`${WEB}/rastrea/login`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await page.waitForSelector('input[type=password]', { timeout: 20_000 });
      await page.waitForResponse((r) => /recaptcha\/api2\/anchor/.test(r.url()), { timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      await page.fill('input[type=email]', email!);
      await page.fill('input[type=password]', password!);
      for (let attempt = 0; attempt < 4 && loginStatus === undefined; attempt++) {
        await page.press('input[type=password]', 'Enter').catch(() => undefined);
        await page.getByRole('button', { name: /^ingresar$/i }).first().click().catch(() => undefined);
        for (let i = 0; i < 20 && loginStatus === undefined; i++) await page.waitForTimeout(500);
      }
      if (loginStatus === undefined || loginStatus >= 400) {
        throw new UpstreamError('shalom', `El login de rastreo por navegador no pasó (${loginStatus ?? 'sin respuesta'}).`, { status: 502 });
      }
      this.page = page;
      this.loginAt = Date.now();
      this.logger.log('Login de rastreo por navegador OK');
      return page;
    } catch (err) {
      page.off('response', onRes as never);
      await this.close();
      throw err;
    } finally {
      page.off('response', onRes as never);
    }
  }

  /** Bloquea BLOCKED_URLS en la página. Si CDP falla, se rastrea igual (solo gasta más). */
  private async blockUnneeded(page: Page): Promise<void> {
    try {
      const cdp = await this.context!.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setBlockedURLs', { urls: BLOCKED_URLS });
    } catch (err) {
      this.logger.warn(`No se pudo bloquear recursos del navegador (gastará más proxy): ${String(err)}`);
    }
  }

  private async waitFor(cond: () => boolean, ms: number, page: Page): Promise<void> {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await page.waitForTimeout(400);
  }

  private async close(): Promise<void> {
    const browser = this.browser;
    this.page = undefined;
    this.context = undefined;
    this.browser = undefined;
    this.loginAt = 0;
    if (browser) await browser.close().catch(() => undefined);
  }
}
