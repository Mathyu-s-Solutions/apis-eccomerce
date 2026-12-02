import crypto from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { chromium } from 'playwright';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { UpstreamError } from '../errors/upstream.error';
import { CaptchaProvider, type CaptchaSite } from './captcha.provider';

interface SiteSpec {
  url: string;
  siteKey: string;
  enterprise: boolean;
}

interface SurfskySesion {
  ws_url: string;
  internal_uuid: string;
}

/**
 * Resuelve reCAPTCHA conectando Playwright al scraping browser de Surfsky.
 * El browser corre en servidores de Surfsky (IPs no-datacenter) → score alto.
 * Cada token abre una sesión one-time y la cierra al terminar.
 */
@Injectable()
export class SurfskyCapchaProvider extends CaptchaProvider {
  private readonly logger = new Logger(SurfskyCapchaProvider.name);

  constructor(@Inject(CONFIG_TOKEN) private readonly config: AppConfig) {
    super();
  }

  private spec(site: CaptchaSite): SiteSpec {
    const { shalom, olva } = this.config;
    if (site === 'pro') return { url: `${shalom.proBase}/login`, siteKey: shalom.recaptchaSiteKey, enterprise: false };
    if (site === 'olva') return { url: `${olva.registroWeb.replace(/\/+$/, '')}/`, siteKey: olva.recaptchaSiteKey, enterprise: true };
    return { url: `${shalom.webBase}/rastrea`, siteKey: shalom.recaptchaSiteKey, enterprise: false };
  }

  /**
   * Para el rastreo de Shalom (site 'web'): resuelve el captcha a través del proxy residencial
   * peruano de DataImpulse (sticky, misma IP durante el solve). Así el token reCAPTCHA se genera
   * desde una IP de Perú con buena reputación (score alto y estable) en vez de las IPs de Surfsky,
   * que a veces dan "Verificación de seguridad fallida". Otros sitios (pro, olva) no se tocan.
   */
  private proxyFor(site: CaptchaSite): string | undefined {
    if (site !== 'web') return undefined;
    const base = this.config.shalom.webProxyUrl;
    if (!base) return undefined;
    try {
      const u = new URL(base);
      u.username = `${u.username}__cr.pe__sid.${crypto.randomBytes(8).toString('hex')}`;
      return u.toString();
    } catch {
      return base;
    }
  }

  async getToken(action: string, site: CaptchaSite = 'web'): Promise<string> {
    const { surfsky, navTimeoutMs, tokenTimeoutMs } = this.config.shalom.captcha;
    const apiKey = surfsky?.apiKey;
    const apiHost = surfsky?.apiHost ?? 'https://api-us1.surfsky.io';
    if (!apiKey) throw new UpstreamError('surfsky', 'SURFSKY_API_KEY no está configurada', { status: 500 });

    const proxy = this.proxyFor(site);
    const startRes = await fetch(`${apiHost}/profiles/one_time`, {
      method: 'POST',
      headers: { 'X-Cloud-Api-Token': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(proxy ? { proxy } : {}),
    });
    if (!startRes.ok) {
      const body = await startRes.text().catch(() => '');
      throw new UpstreamError('surfsky', `No se pudo crear sesión: ${startRes.status} ${body}`, { status: 502 });
    }
    const session = await startRes.json() as SurfskySesion;
    this.logger.log(`Surfsky sesión iniciada: ${session.internal_uuid} (${site}/${action})`);

    const stopSession = () =>
      fetch(`${apiHost}/profiles/${session.internal_uuid}/stop`, {
        method: 'POST',
        headers: { 'X-Cloud-Api-Token': apiKey },
      }).catch((e: unknown) => this.logger.warn(`No se pudo detener sesión ${session.internal_uuid}: ${String(e)}`));

    const browser = await chromium.connectOverCDP(session.ws_url).catch(async (err: unknown) => {
      await stopSession();
      throw new UpstreamError('surfsky', `No se pudo conectar al browser: ${String(err)}`, { status: 502, cause: err });
    });

    try {
      const context = browser.contexts()[0];
      const page = context.pages()[0] ?? await context.newPage();
      const { url, siteKey, enterprise } = this.spec(site);

      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: navTimeoutMs });

      if (enterprise) {
        await page.evaluate((key) => {
          type El = { id: string; src: string; async: boolean };
          const w = globalThis as unknown as {
            grecaptcha?: { enterprise?: unknown };
            document: { getElementById(id: string): unknown; createElement(tag: string): El; head: { appendChild(el: El): void } };
          };
          if (w.grecaptcha?.enterprise || w.document.getElementById('google-recaptcha-enterprise')) return;
          const script = w.document.createElement('script');
          script.id = 'google-recaptcha-enterprise';
          script.src = `https://www.google.com/recaptcha/enterprise.js?render=${encodeURIComponent(key)}`;
          script.async = true;
          w.document.head.appendChild(script);
        }, siteKey);
      }

      await page
        .waitForFunction(
          (ent) => {
            const g = (globalThis as unknown as { grecaptcha?: { enterprise?: unknown } }).grecaptcha;
            return ent ? !!g?.enterprise : !!g;
          },
          enterprise,
          { timeout: navTimeoutMs },
        )
        .catch(() => { throw new Error(`grecaptcha no apareció en ${url}`); });

      await new Promise<void>((r) => setTimeout(r, 1200));

      const token = await page.evaluate(
        ({ action, fallback, enterprise, timeoutMs }) =>
          new Promise<string>((resolve, reject) => {
            type Grecaptcha = {
              ready: (cb: () => void) => void;
              execute: (key: string, opts: { action: string }) => Promise<string>;
            };
            const w = globalThis as unknown as {
              grecaptcha?: Grecaptcha & { enterprise?: Grecaptcha };
              RECAPTCHA_SITE_KEY?: string;
            };
            const key = (!enterprise && w.RECAPTCHA_SITE_KEY) || fallback;
            const client = enterprise ? w.grecaptcha?.enterprise : w.grecaptcha;
            if (!client) return reject(new Error('grecaptcha no cargó'));
            const timer = setTimeout(() => reject(new Error('timeout grecaptcha')), timeoutMs);
            client.ready(() => {
              client.execute(key, { action })
                .then((t) => { clearTimeout(timer); resolve(t); })
                .catch((e) => { clearTimeout(timer); reject(e); });
            });
          }),
        { action, fallback: siteKey, enterprise, timeoutMs: tokenTimeoutMs },
      );
      if (!token) throw new Error('token vacío');
      this.logger.log(`Surfsky captcha resuelto para ${site}/${action}`);
      return token;
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      throw new UpstreamError('surfsky-captcha', `No se pudo generar token reCAPTCHA (${site}/${action}): ${String(err)}`, {
        status: 502,
        cause: err,
      });
    } finally {
      await browser.close().catch(() => {});
      await stopSession();
    }
  }
}
