import net from 'node:net';
import tls from 'node:tls';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { emailLayout, escapeHtml, p } from '../notifications/email-layout';
import { Mailer } from '../notifications/mailer';
import { DEFAULT_STICKY_FORMAT, stickyProxy, type StickyProxy } from './sticky-proxy';

export type ProxyRole = 'primary' | 'fallback';
export interface ProxyChoice {
  role: ProxyRole;
  url: string;
  sticky: string;
}
export type ProxyCheck = { ok: true; status: number } | { ok: false; status?: number; reason: string };

/** Mientras se usa el respaldo, cada cuánto se vuelve a probar el principal (en segundo plano). */
export const RECHECK_MS = 15 * 60_000;
const CHECK_TIMEOUT_MS = 8_000;
const CHECK_TARGET = 'shalom.com.pe:443';

/**
 * Prueba un proxy con un CONNECT y lee solo la línea de estado: 200 = da servicio; otra = lo rechaza
 * (DataImpulse sin saldo: "407 TRAFFIC_EXHAUSTED"; credenciales malas: "407 NO_USER"). No pasa datos
 * por el túnel: no gasta tráfico. Nunca lanza.
 */
export function checkProxy(proxyUrl: string, sticky: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<ProxyCheck> {
  let s: StickyProxy;
  let u: URL;
  try {
    s = stickyProxy(proxyUrl, sticky);
    u = new URL(proxyUrl);
  } catch (err) {
    return Promise.resolve({ ok: false, reason: `URL del proxy inválida: ${String(err)}` });
  }
  const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  const auth = Buffer.from(`${s.username}:${s.password}`).toString('base64');
  const request = `CONNECT ${CHECK_TARGET} HTTP/1.1\r\nHost: ${CHECK_TARGET}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`;
  return new Promise((resolve) => {
    const socket =
      u.protocol === 'https:' ? tls.connect({ host: u.hostname, port, servername: u.hostname }) : net.connect({ host: u.hostname, port });
    let done = false;
    let head = '';
    const finish = (r: ProxyCheck) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: `sin respuesta en ${timeoutMs / 1000} s` }), timeoutMs);
    socket.once(u.protocol === 'https:' ? 'secureConnect' : 'connect', () => socket.write(request));
    socket.on('data', (chunk: Buffer) => {
      head += chunk.toString('latin1');
      const eol = head.indexOf('\r\n');
      if (eol < 0) return;
      const m = /^HTTP\/1\.[01] (\d{3})\s*(.*)$/.exec(head.slice(0, eol));
      if (!m) return finish({ ok: false, reason: `respuesta rara: ${head.slice(0, Math.min(eol, 80))}` });
      const status = Number(m[1]);
      finish(status === 200 ? { ok: true, status } : { ok: false, status, reason: `${status} ${m[2]}`.trim() });
    });
    socket.on('error', (err) => finish({ ok: false, reason: `no conecta: ${err.message}` }));
    socket.on('close', () => finish({ ok: false, reason: 'cerró la conexión sin responder' }));
  });
}

/**
 * El proxy por el que sale Shalom (rastreo por navegador, login de Shalom Pro, sesiones del cliente
 * web): el principal (SHALOM_WEB_PROXY_URL) mientras dé servicio, y el de respaldo
 * (SHALOM_WEB_PROXY_FALLBACK_URL) cuando el principal lo rechaza, p. ej. DataImpulse sin saldo
 * (407 TRAFFIC_EXHAUSTED). Así se gasta todo el saldo del principal antes de tocar el respaldo. Cada
 * RECHECK_MS se vuelve a probar el principal y, si volvió (recarga), se regresa a él.
 */
@Injectable()
export class ShalomProxyPool {
  private readonly logger = new Logger(ShalomProxyPool.name);
  /** El principal dio servicio en el último chequeo (o aún no se probó). */
  private primaryOk = true;
  private lastPrimaryCheck = 0;
  private checking?: Promise<void>;
  /** Para las pruebas. */
  check: (url: string, sticky: string) => Promise<ProxyCheck> = checkProxy;

  constructor(
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    @Optional() private readonly mailer?: Mailer,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  get primary(): ProxyChoice | undefined {
    const { webProxyUrl: url, webProxySticky } = this.config.shalom;
    return url ? { role: 'primary', url, sticky: webProxySticky ?? DEFAULT_STICKY_FORMAT } : undefined;
  }

  get fallback(): ProxyChoice | undefined {
    const { webProxyFallbackUrl: url, webProxyFallbackSticky } = this.config.shalom;
    return url ? { role: 'fallback', url, sticky: webProxyFallbackSticky ?? DEFAULT_STICKY_FORMAT } : undefined;
  }

  /** El proxy a usar ahora. Con el principal sin servicio, el respaldo (y se reprueba el principal cada RECHECK_MS). */
  current(): ProxyChoice | undefined {
    const primary = this.primary;
    const fallback = this.fallback;
    if (!primary || this.primaryOk || !fallback) return primary;
    if (Date.now() - this.lastPrimaryCheck > RECHECK_MS) void this.checkPrimary();
    return fallback;
  }

  /** Una sesión fija nueva (IP de Perú) del proxy actual, con su rol. `undefined` sin proxy. */
  sticky(): (StickyProxy & { role: ProxyRole }) | undefined {
    const c = this.current();
    return c && { ...stickyProxy(c.url, c.sticky), role: c.role };
  }

  /**
   * Algo falló saliendo por el proxy `role`. Si fue el principal, se prueba: si el proxy lo rechaza, se
   * pasa al respaldo. `true` = ahora se sale por otro proxy (vale reintentar una vez).
   */
  async failedWith(role: ProxyRole | undefined): Promise<boolean> {
    if (role !== 'primary' || !this.fallback) return false;
    return !(await this.checkPrimary());
  }

  /** Prueba el principal. `true` = da servicio. Nunca lanza; chequeos simultáneos se juntan en uno. */
  async checkPrimary(): Promise<boolean> {
    const primary = this.primary;
    if (!primary || !this.fallback) return true;
    this.checking ??= (async () => {
      const r = await this.check(primary.url, primary.sticky).catch((err): ProxyCheck => ({ ok: false, reason: String(err) }));
      this.lastPrimaryCheck = Date.now();
      const was = this.primaryOk;
      this.primaryOk = r.ok;
      if (was && !r.ok) {
        this.logger.warn(`Proxy principal sin servicio (${r.reason}): Shalom sale por el de respaldo.`);
        await this.alert('fallback', r.reason);
      } else if (!was && r.ok) {
        this.logger.log('El proxy principal volvió a dar servicio: Shalom sale otra vez por él.');
      }
    })().finally(() => {
      this.checking = undefined;
    });
    await this.checking;
    return this.primaryOk;
  }

  /**
   * Para el cron: prueba el principal y, si se está usando el respaldo, también el respaldo (si tampoco
   * da servicio, avisa: el rastreo y el login de Shalom Pro se caen). `null` sin respaldo configurado.
   */
  async tick(): Promise<{ primary: boolean; fallback?: boolean } | null> {
    const fallback = this.fallback;
    if (!this.primary || !fallback) return null;
    if (await this.checkPrimary()) return { primary: true };
    const r = await this.check(fallback.url, fallback.sticky).catch((err): ProxyCheck => ({ ok: false, reason: String(err) }));
    if (!r.ok) {
      this.logger.error(`Ni el proxy principal ni el de respaldo dan servicio (respaldo: ${r.reason}).`);
      await this.alert('down', r.reason);
    }
    return { primary: false, fallback: r.ok };
  }

  /** Correo al admin, una vez por día y tipo (clave en sent_emails, compartida entre instancias). Nunca lanza. */
  private async alert(kind: 'fallback' | 'down', reason: string): Promise<void> {
    const to = this.config.email.adminEmails;
    if (!this.mailer?.enabled || !to.length) return;
    const key = `shalom-proxy-${kind}:${new Date().toISOString().slice(0, 10)}`;
    try {
      if (this.prisma?.enabled) {
        const { count } = await this.prisma.sentEmail.createMany({ data: [{ key }], skipDuplicates: true });
        if (count !== 1) return;
      }
      const hosts = { primary: hostOf(this.primary?.url), fallback: hostOf(this.fallback?.url) };
      const subject =
        kind === 'fallback'
          ? '⚠️ Shalom: el proxy principal no da servicio; se usa el de respaldo'
          : '🔴 Shalom: ningún proxy da servicio (rastreo y login de Shalom Pro caídos)';
      const body =
        kind === 'fallback'
          ? [
              p(`El proxy principal (<b>${escapeHtml(hosts.primary)}</b>) respondió <b>${escapeHtml(reason)}</b> (sin saldo, si dice TRAFFIC_EXHAUSTED).`),
              p(`El rastreo y el login de Shalom Pro siguen funcionando por el de respaldo (<b>${escapeHtml(hosts.fallback)}</b>). Cada 15 min se vuelve a probar el principal: si lo recargas, se regresa a él solo.`),
              p('Revisa que al respaldo le quede tráfico.', true),
            ]
          : [
              p(`El de respaldo (<b>${escapeHtml(hosts.fallback)}</b>) tampoco da servicio: <b>${escapeHtml(reason)}</b>.`),
              p('Mientras tanto fallan el rastreo de guías cualquiera y el login de Shalom Pro (crear guías con una sesión vencida). Recarga uno de los dos.', true),
            ];
      await this.mailer.send({ to, subject, html: emailLayout({ title: subject.replace(/^\S+ /, ''), body: body.join('') }) });
    } catch (err) {
      this.logger.warn(`No se pudo avisar por correo del proxy: ${String(err)}`);
    }
  }
}

function hostOf(url?: string): string {
  try {
    return url ? new URL(url).host : '—';
  } catch {
    return '—';
  }
}
