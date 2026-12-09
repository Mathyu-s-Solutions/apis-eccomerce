import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { chromium } from 'patchright';
import { UpstreamError } from '../../../common/errors/upstream.error';
import { CONFIG_TOKEN, type AppConfig } from '../../../config/configuration';
import { blockUnneeded } from '../browser-block';
import { ShalomProxyPool } from '../proxy-pool';
import type { StickyProxy } from '../sticky-proxy';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const SHALOM_PRO = 'shalom-pro';
const NAV_TIMEOUT_MS = 45_000;

/**
 * Inicia sesión en pro.shalom.pe con un navegador real sigiloso (patchright) que sale por la IP
 * residencial peruana del proxy, en vez de resolver el reCAPTCHA v3 con un proveedor de captcha de
 * pago (Surfsky). Devuelve las cookies de la sesión de Laravel Sanctum (XSRF-TOKEN y
 * enviashalom_session), que ShalomProClient reutiliza para todas las llamadas autenticadas (crear
 * guías, listar envíos, descargar rótulos). Así la creación de guías no depende de Surfsky.
 */
@Injectable()
export class ShalomProBrowserLogin {
  private readonly logger = new Logger(ShalomProBrowserLogin.name);

  private readonly proxies: ShalomProxyPool;

  constructor(
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    @Optional() proxies?: ShalomProxyPool,
  ) {
    this.proxies = proxies ?? new ShalomProxyPool(config);
  }

  /** Activo con modo navegador y proxy configurado. */
  get enabled(): boolean {
    return this.config.shalom.trackingMode === 'browser' && !!this.config.shalom.webProxyUrl;
  }

  /**
   * Entra con la cuenta y devuelve las cookies de la sesión. Lanza si Shalom no deja entrar. Si falla
   * saliendo por el proxy principal y este resulta sin servicio (p. ej. DataImpulse sin saldo), se
   * repite una vez por el de respaldo; un rechazo de Shalom (400: clave mala) no se repite.
   */
  async login(email: string, password: string): Promise<Record<string, string>> {
    const proxy = (await this.proxies.pick())!;
    try {
      return await this.loginVia(proxy, email, password);
    } catch (err) {
      const rejected = err instanceof UpstreamError && err.getStatus() === 400;
      if (!rejected && (await this.proxies.failedWith(proxy.role))) {
        this.logger.warn('Proxy principal sin servicio en el login de Shalom Pro: se repite por el de respaldo.');
        return this.loginVia((await this.proxies.pick())!, email, password);
      }
      if (err instanceof HttpException) throw err;
      // Falló Chromium (timeout, página caída): 502 con mensaje, no un 500 "error inesperado".
      this.logger.warn(`Login de Shalom Pro por navegador falló: ${String(err).split('\n')[0]}`);
      throw new UpstreamError(SHALOM_PRO, 'No se pudo entrar a Shalom Pro: la página no respondió a tiempo. Reintenta en unos minutos.', { status: 502, cause: err });
    }
  }

  private async loginVia(proxy: StickyProxy, email: string, password: string): Promise<Record<string, string>> {
    const base = this.config.shalom.proBase.replace(/\/+$/, '');
    const browser = await chromium.launch({ headless: true, proxy: { server: proxy.server, username: proxy.username, password: proxy.password } });
    try {
      const ctx = await browser.newContext({ locale: 'es-PE', timezoneId: 'America/Lima', userAgent: UA });
      const page = await ctx.newPage();
      // Sin imágenes, fuentes ni analítica: menos proxy y carga más rápida en IPs residenciales lentas.
      if (!(await blockUnneeded(ctx, page))) this.logger.warn('No se pudo bloquear recursos del navegador (gastará más proxy).');
      let status: number | undefined;
      let body = '';
      page.on('response', async (r) => {
        if (/\/auth\/login/.test(r.url())) {
          status = r.status();
          try {
            body = await r.text();
          } catch {
            /* ignore */
          }
        }
      });
      await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await page.waitForSelector('input[type=password]', { timeout: 20_000 });
      await page.waitForResponse((r) => /recaptcha\/api2\/anchor/.test(r.url()), { timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(2000);
      await page.fill('input[type=email]', email);
      await page.fill('input[type=password]', password);
      // Enviar con reintentos: el POST solo sale cuando grecaptcha terminó de inicializar.
      for (let attempt = 0; attempt < 4 && status === undefined; attempt++) {
        await page.press('input[type=password]', 'Enter').catch(() => undefined);
        await page.getByRole('button', { name: /iniciar sesi|ingresar/i }).first().click().catch(() => undefined);
        for (let i = 0; i < 20 && status === undefined; i++) await page.waitForTimeout(500);
      }
      if (status === undefined) throw new UpstreamError(SHALOM_PRO, 'El login por navegador no obtuvo respuesta de Shalom Pro.', { status: 502 });
      // Laravel deja la cookie de sesión aunque el login falle: el estado es lo que dice si entró.
      // Sin esto, una clave mala "entraba" y el cliente veía luego "aceptó el login pero no abrió la sesión".
      if (status >= 400) {
        const msg = this.messageOf(this.parse(body));
        // reCAPTCHA rechazado (422 "Verificación de seguridad fallida"), CSRF (419) o caída: reintentable.
        if (status === 419 || status >= 500 || /verificaci[oó]n de seguridad/i.test(msg ?? '')) {
          throw new UpstreamError(SHALOM_PRO, `Shalom Pro respondió ${status} al iniciar sesión (navegador)${msg ? `: ${msg}` : ''}.`, { status: 502 });
        }
        throw new UpstreamError(SHALOM_PRO, `Shalom Pro no aceptó el ingreso: ${msg ?? 'revisa el correo y la contraseña'}.`, { status: 400 });
      }
      await page.waitForTimeout(1500);
      const jar: Record<string, string> = {};
      for (const c of await ctx.cookies()) {
        if (/^(XSRF-TOKEN|enviashalom_session|remember_web)/i.test(c.name)) jar[c.name] = c.value;
      }
      if (!Object.keys(jar).some((n) => /session/i.test(n))) {
        const payload = this.parse(body);
        if (status >= 500) throw new UpstreamError(SHALOM_PRO, `Shalom Pro respondió ${status} al iniciar sesión (navegador).`, { status: 502 });
        throw new UpstreamError(SHALOM_PRO, `Shalom Pro no aceptó el ingreso (navegador): ${this.messageOf(payload) ?? 'revisa el correo y la contraseña'}.`, { status: 400 });
      }
      this.logger.log('Login de Shalom Pro por navegador OK');
      return jar;
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  private parse(text: string): any {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private messageOf(body: any): string | undefined {
    if (body && typeof body === 'object') {
      if (typeof body.message === 'string' && body.message) return body.message;
      const errors = body.errors;
      if (errors && typeof errors === 'object') {
        const first = Object.values(errors)[0];
        const msg = Array.isArray(first) ? first[0] : first;
        if (typeof msg === 'string' && msg) return msg;
      }
    }
    return undefined;
  }
}
