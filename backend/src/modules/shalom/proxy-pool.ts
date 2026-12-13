import crypto from 'node:crypto';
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

/** Con el principal sin respuesta (caída pasajera, no sin saldo), cada cuánto se vuelve a probar (en segundo plano). */
export const RECHECK_MS = 15 * 60_000;
/** Antes de abrir un navegador o una sesión por el principal se lo prueba si el último chequeo es más viejo que esto. */
export const PRECHECK_MS = 2 * 60_000;
/** Cuánto se espera la lectura de la BD de si el principal ya se retiró (si no llega, decide el CONNECT). */
const LOAD_TIMEOUT_MS = 5_000;
const CHECK_TIMEOUT_MS = 8_000;
const CHECK_TARGET = 'shalom.com.pe:443';
/**
 * Cuántas sesiones distintas (otra IP residencial cada una) se prueban en el respaldo antes de avisar
 * que no da servicio: una salida suelta mala (Geonode "470 Target Not Resolved": ese equipo no resolvió
 * el DNS) no es una caída.
 */
export const FALLBACK_TRIES = 3;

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
 * (SHALOM_WEB_PROXY_FALLBACK_URL) después. Así se gasta todo el saldo del principal antes de tocar el
 * respaldo.
 *
 * - Sin saldo (el proveedor rechaza el CONNECT con un 4xx; DataImpulse: "407 TRAFFIC_EXHAUSTED"): el
 *   principal se RETIRA para siempre. Queda anotado en sent_emails (clave por URL del principal,
 *   compartida entre instancias y reinicios), todo sale por el respaldo y el principal no se vuelve a
 *   probar: la idea es terminar migrando al respaldo (Geonode). Cambiar SHALOM_WEB_PROXY_URL (otra
 *   cuenta o clave) lo vuelve a habilitar.
 * - Caída pasajera (no conecta, sin respuesta, 5xx): el respaldo solo un rato; cada RECHECK_MS se
 *   reprueba el principal y, si responde, se vuelve a él.
 */
@Injectable()
export class ShalomProxyPool {
  private readonly logger = new Logger(ShalomProxyPool.name);
  /** El principal respondió en el último chequeo (o aún no se probó). Un fallo pasajero lo pone en false. */
  private primaryOk = true;
  /** El principal se quedó sin saldo (o lo rechazan): no se vuelve a usar ni a probar. */
  private retired = false;
  private lastPrimaryCheck = 0;
  private checking?: Promise<void>;
  private loaded?: Promise<void>;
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

  /** El principal ya se retiró (sin saldo): todo sale por el respaldo. */
  get primaryRetired(): boolean {
    return this.retired;
  }

  /**
   * El proxy a usar ahora: el principal, o el respaldo si el principal se retiró (para siempre) o no
   * respondió hace poco (se reprueba cada RECHECK_MS).
   */
  current(): ProxyChoice | undefined {
    const primary = this.primary;
    const fallback = this.fallback;
    if (!primary || !fallback) return primary;
    if (this.retired) return fallback;
    if (this.primaryOk) return primary;
    if (Date.now() - this.lastPrimaryCheck > RECHECK_MS) void this.checkPrimary();
    return fallback;
  }

  /** Una sesión fija nueva (IP de Perú) del proxy actual, con su rol. `undefined` sin proxy. */
  sticky(): (StickyProxy & { role: ProxyRole }) | undefined {
    const c = this.current();
    return c && { ...stickyProxy(c.url, c.sticky), role: c.role };
  }

  /**
   * Para abrir un navegador o una sesión: como sticky(), pero antes lee de la BD si el principal ya se
   * retiró (una vez por instancia) y, si va a salir por el principal y hace más de PRECHECK_MS que no
   * se prueba, lo prueba (un CONNECT, < 1 s). Así no se lanza un navegador por un proxy sin saldo:
   * Chromium se queda colgado hasta el timeout (~45 s) en vez de fallar.
   */
  async pick(): Promise<(StickyProxy & { role: ProxyRole }) | undefined> {
    await this.load();
    if (this.current()?.role === 'primary' && this.fallback && Date.now() - this.lastPrimaryCheck > PRECHECK_MS) {
      await this.checkPrimary();
    }
    return this.sticky();
  }

  /**
   * Algo falló saliendo por el proxy `role`. Si fue el principal, se prueba: si no da servicio, se pasa
   * al respaldo. `true` = ahora se sale por otro proxy (vale reintentar una vez).
   */
  async failedWith(role: ProxyRole | undefined): Promise<boolean> {
    if (role !== 'primary' || !this.fallback) return false;
    return !(await this.checkPrimary());
  }

  /**
   * Prueba el principal (salvo que ya se haya retirado). `true` = da servicio. Un rechazo 4xx del
   * proveedor (sin saldo) lo retira para siempre. Nunca lanza; chequeos simultáneos se juntan en uno.
   */
  async checkPrimary(): Promise<boolean> {
    const primary = this.primary;
    if (!primary || !this.fallback) return true;
    if (this.retired) return false;
    this.checking ??= (async () => {
      const r = await this.check(primary.url, primary.sticky).catch((err): ProxyCheck => ({ ok: false, reason: String(err) }));
      this.lastPrimaryCheck = Date.now();
      if (!r.ok && r.status !== undefined && r.status >= 400 && r.status < 500) return this.retire(r.reason);
      const was = this.primaryOk;
      this.primaryOk = r.ok;
      if (was && !r.ok) {
        this.logger.warn(`Proxy principal sin respuesta (${r.reason}): por ahora Shalom sale por el de respaldo; se reprueba en ${RECHECK_MS / 60_000} min.`);
      } else if (!was && r.ok) {
        this.logger.log('El proxy principal volvió a responder: Shalom sale otra vez por él.');
      }
    })().finally(() => {
      this.checking = undefined;
    });
    await this.checking;
    return !this.retired && this.primaryOk;
  }

  /**
   * Para el cron: prueba el principal (si no se retiró) y, si se sale por el respaldo, también el
   * respaldo (si tampoco da servicio, avisa: el rastreo y el login de Shalom Pro se caen). `null` sin
   * respaldo configurado.
   */
  async tick(): Promise<{ primary: boolean; retired?: true; fallback?: boolean } | null> {
    const fallback = this.fallback;
    if (!this.primary || !fallback) return null;
    await this.load();
    if (await this.checkPrimary()) return { primary: true };
    const r = await this.checkFallback(fallback);
    if (!r.ok) {
      this.logger.error(`Ni el proxy principal ni el de respaldo dan servicio (respaldo: ${r.reason}).`);
      await this.alert('down', r.reason, `shalom-proxy-down:${new Date().toISOString().slice(0, 10)}`);
    }
    return { primary: false, ...(this.retired ? { retired: true as const } : {}), fallback: r.ok };
  }

  /**
   * Prueba el respaldo hasta FALLBACK_TRIES veces, cada una con una sesión nueva (otra IP de salida).
   * Un 407 (sin saldo o credenciales malas) es de la cuenta, no de la salida: no se reintenta.
   */
  private async checkFallback(fallback: ProxyChoice): Promise<ProxyCheck> {
    let r: ProxyCheck = { ok: false, reason: 'sin probar' };
    for (let i = 0; i < FALLBACK_TRIES; i++) {
      r = await this.check(fallback.url, fallback.sticky).catch((err): ProxyCheck => ({ ok: false, reason: String(err) }));
      if (r.ok || r.status === 407) return r;
      if (i < FALLBACK_TRIES - 1) this.logger.warn(`El proxy de respaldo falló por una salida (${r.reason}): se prueba otra.`);
    }
    return r;
  }

  /** Clave en sent_emails que marca el principal como retirado (por URL: otra cuenta o clave no hereda el retiro). */
  private retiredKey(): string | undefined {
    const url = this.primary?.url;
    return url && `shalom-proxy-retired:${crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)}`;
  }

  /** Lee de la BD si el principal ya se retiró. Una vez por instancia; nunca lanza. */
  private load(): Promise<void> {
    this.loaded ??= (async () => {
      const key = this.retiredKey();
      if (!key || !this.fallback || !this.prisma?.enabled) return;
      try {
        const row = await withTimeout(this.prisma.sentEmail.findUnique({ where: { key } }), LOAD_TIMEOUT_MS);
        if (row && !this.retired) {
          this.retired = true;
          this.logger.log(`El proxy principal está retirado desde el ${row.createdAt.toISOString().slice(0, 10)} (sin saldo): Shalom sale por el de respaldo.`);
        }
      } catch (err) {
        this.logger.warn(`No se pudo leer si el proxy principal está retirado (decide el CONNECT): ${String(err)}`);
      }
    })();
    return this.loaded;
  }

  /** Retira el principal: lo anota en la BD (todas las instancias) y avisa al admin una sola vez. */
  private async retire(reason: string): Promise<void> {
    this.retired = true;
    this.logger.warn(`Proxy principal rechazado (${reason}): se retira y desde ahora Shalom sale siempre por el de respaldo.`);
    let first = true;
    const key = this.retiredKey();
    if (key && this.prisma?.enabled) {
      try {
        first = (await this.prisma.sentEmail.createMany({ data: [{ key }], skipDuplicates: true })).count === 1;
      } catch (err) {
        this.logger.warn(`No se pudo anotar el retiro del proxy principal: ${String(err)}`);
      }
    }
    if (first) await this.alert('retired', reason);
  }

  /** Correo al admin. Con `dedupeKey`, una sola vez por clave (en sent_emails, compartida entre instancias). Nunca lanza. */
  private async alert(kind: 'retired' | 'down', reason: string, dedupeKey?: string): Promise<void> {
    const to = this.config.email.adminEmails;
    if (!this.mailer?.enabled || !to.length) return;
    try {
      if (dedupeKey && this.prisma?.enabled) {
        const { count } = await this.prisma.sentEmail.createMany({ data: [{ key: dedupeKey }], skipDuplicates: true });
        if (count !== 1) return;
      }
      const hosts = { primary: hostOf(this.primary?.url), fallback: hostOf(this.fallback?.url) };
      const subject =
        kind === 'retired'
          ? '⚠️ Shalom: el proxy principal se quedó sin saldo; desde ahora todo sale por el de respaldo'
          : '🔴 Shalom: ningún proxy da servicio (rastreo y login de Shalom Pro caídos)';
      const body =
        kind === 'retired'
          ? [
              p(`El proxy principal (<b>${escapeHtml(hosts.primary)}</b>) respondió <b>${escapeHtml(reason)}</b> (sin saldo, si dice TRAFFIC_EXHAUSTED).`),
              p(`Desde ahora el rastreo, el login de Shalom Pro y las sesiones de Shalom salen siempre por el de respaldo (<b>${escapeHtml(hosts.fallback)}</b>), en todas las instancias, y el principal no se vuelve a probar.`),
              p('Para terminar la migración, pon el de respaldo como principal (SHALOM_WEB_PROXY_URL y SHALOM_WEB_PROXY_STICKY) y quita SHALOM_WEB_PROXY_FALLBACK_URL. Revisa que al respaldo le quede tráfico.', true),
            ]
          : [
              p(`El de respaldo (<b>${escapeHtml(hosts.fallback)}</b>) tampoco da servicio: <b>${escapeHtml(reason)}</b>.`),
              p('Mientras tanto fallan el rastreo de guías cualquiera y el login de Shalom Pro (crear guías con una sesión vencida). Recarga el de respaldo.', true),
            ];
      await this.mailer.send({ to, subject, html: emailLayout({ title: subject.replace(/^\S+ /, ''), body: body.join('') }) });
    } catch (err) {
      this.logger.warn(`No se pudo avisar por correo del proxy: ${String(err)}`);
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`sin respuesta en ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function hostOf(url?: string): string {
  try {
    return url ? new URL(url).host : '—';
  } catch {
    return '—';
  }
}
