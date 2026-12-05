import crypto from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { UpstreamError } from '../../common/errors/upstream.error';
import { type ProxyRole, ShalomProxyPool } from './proxy-pool';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** Lo más que un rastreo espera su turno antes de responder 503 (los clientes suelen cortar a los 30 s). */
export const TRACK_MAX_WAIT_MS = 20_000;
/** Shalom a veces no responde: que no deje un carril tomado ni al cliente esperando. */
const FETCH_TIMEOUT_MS = 20_000;
/** Búsquedas seguidas antes de ir al ritmo: en 60 s pasan a lo más TRACK_BURST + trackPerMinute. */
const TRACK_BURST = 3;
const SESSION_ROUTE = '/api/local/session';
/** Lo que usa un rastreo: si Shalom cortó cualquiera, el rastreo espera. */
const TRACK_ROUTES = ['/rastrea/buscar', '/rastrea/estados', SESSION_ROUTE];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Session {
  sessionKey: string; // base64 de 32 bytes, elegido por el cliente
  csrf: string;
  expiresAt: number; // epoch segundos
  cookies: string[];
  /** Proxy que abrió esta sesión: todas las llamadas de ella usan el mismo (sticky session). */
  proxy?: ProxyAgent;
  /** Cuál de los proxies (principal o respaldo) es. */
  proxyRole?: ProxyRole;
}

/** POST dentro de una sesión de Shalom. */
export type ShalomPost = <T = unknown>(
  path: string,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
) => Promise<T>;

/**
 * Cliente del proxy web de shalom.com.pe (/api/v1/web/*).
 * Protocolo reproducido en scripts/probes/shalom-probe.mjs y documentado en
 * docs/investigacion-upstreams.md §1.1:
 *   1) sessionKey aleatoria (cliente)  2) GET /api/local/session -> csrf
 *   3) POST /api/v1/web/<ruta> con X-Proxy-Token + X-Session-Key
 *   4) respuesta puede venir AES-256-CBC cifrada con la sessionKey
 */
/**
 * Shalom rechazó la llamada por falta de sesión (401/403). Desde el 30-nov-2026 el rastreo
 * exige iniciar sesión con una cuenta de Shalom Pro (ver ShalomTrackingAuth); sin ella, nginx
 * responde 403. Es 503 para el cliente: no es un error de lo que mandó.
 */
export class ShalomAuthError extends UpstreamError {
  constructor(route: string, status: number, message?: string, retryAfterSeconds?: number, extra?: Record<string, unknown>) {
    const detail = { ...extra, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) };
    super('shalom', message || `Shalom rechazó la sesión para rastrear (${status} en ${route}).`, {
      status: 503,
      ...(Object.keys(detail).length ? { detail } : {}),
    });
  }
}

@Injectable()
export class ShalomWebClient {
  private readonly logger = new Logger(ShalomWebClient.name);
  private readonly UPSTREAM = 'shalom';
  private session: Session | null = null;
  /** Sesiones del rastreo: cada una la usa un rastreo a la vez (ver `isolated`). */
  private readonly lanes: Array<{ session: Session | null; busy: boolean; loginHeaders: Record<string, string> }>;
  /** Ritmo de las búsquedas (GCRA): cuándo le tocaría a la siguiente, en ms. */
  private nextTrackAt = 0;
  private readonly trackIntervalMs: number;
  /** Rutas que Shalom cortó (429) → hasta cuándo (ms). Mientras tanto no se le llaman. */
  private readonly blockedUntil = new Map<string, number>();

  /** Principal o respaldo (ver proxy-pool.ts). */
  private readonly proxies: ShalomProxyPool;

  constructor(
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    @Optional() proxies?: ShalomProxyPool,
  ) {
    // Tantas como captchas a la vez: el rastreo no va más rápido que eso.
    this.lanes = Array.from({ length: Math.max(1, config.shalom.captcha?.poolSize ?? 1) }, () => ({ session: null, busy: false, loginHeaders: {} }));
    this.trackIntervalMs = 60_000 / Math.max(1, config.shalom.trackPerMinute ?? 15);
    this.proxies = proxies ?? new ShalomProxyPool(config);
  }

  /**
   * El turno de un rastreo (una búsqueda en Shalom). Shalom corta 60 s a la IP que pasa de
   * ~20 búsquedas por minuto, y en ese corte cada llamada igual gasta un captcha. Aquí van
   * unas pocas seguidas y luego una cada 60/trackPerMinute s; si Shalom cortó, se espera a
   * que levante. Si el turno tarda más de `maxWaitMs`: 503 con Retry-After, sin llamar a
   * Shalom ni gastar captcha.
   */
  async trackSlot(maxWaitMs = TRACK_MAX_WAIT_MS): Promise<void> {
    const now = Date.now();
    const deadline = now + maxWaitMs;
    const start = Math.max(now, this.trackBlockedUntil());
    const due = Math.max(this.nextTrackAt, start);
    const at = Math.max(start, due - this.trackIntervalMs * (TRACK_BURST - 1));
    if (at > deadline) throw start > now ? this.limited(at - now) : this.queueFull(at - now);
    this.nextTrackAt = due + this.trackIntervalMs;
    if (at > now) await sleep(at - now);
    // Si Shalom cortó mientras esperaba (el 429 de otro rastreo), se espera ese corte.
    const blocked = this.trackBlockedUntil();
    if (blocked > Date.now()) {
      if (blocked > deadline) throw this.limited(blocked - Date.now());
      await sleep(blocked - Date.now());
    }
  }

  private trackBlockedUntil(): number {
    return Math.max(0, ...TRACK_ROUTES.map((r) => this.blockedUntil.get(r) ?? 0));
  }

  private get base(): string {
    return this.config.shalom.webBase;
  }

  /**
   * Un ProxyAgent con sesión fija e IP residencial de Perú (que Shalom ve como un cliente real), del
   * proxy actual (principal, o respaldo si el principal no da servicio) y en su formato (ver
   * sticky-proxy.ts). Así openSession + login + buscar/estados de un mismo isolated() salen por la
   * misma IP peruana. `undefined` sin proxy: directo.
   */
  private async makeStickyProxy(): Promise<{ agent: ProxyAgent; role: ProxyRole } | undefined> {
    try {
      const s = await this.proxies.pick();
      return s && { agent: new ProxyAgent(s.url), role: s.role };
    } catch (err) {
      this.logger.warn(`Proxy mal configurado, se sale directo: ${String(err)}`);
      return undefined;
    }
  }

  /**
   * Abre una sesión por el proxy actual. Si falla saliendo por el principal y este resulta sin
   * servicio (p. ej. DataImpulse sin saldo), reintenta una vez por el de respaldo.
   */
  private async openSessionViaProxy(): Promise<Session> {
    const first = await this.makeStickyProxy();
    try {
      return await this.openSession(first);
    } catch (err) {
      if (first && (await this.proxies.failedWith(first.role))) return this.openSession(await this.makeStickyProxy());
      throw err;
    }
  }

  /** Vigente con margen: lo que se haga con ella (buscar + estados) cabe antes de que venza. */
  private static fresh(s: Session | null, marginS: number): s is Session {
    return !!s && Math.floor(Date.now() / 1000) < s.expiresAt - marginS;
  }

  /** La sesión compartida (agencias, ubicaciones, tarifas): se renueva al vencer. */
  private async ensureSession(): Promise<Session> {
    if (ShalomWebClient.fresh(this.session, 5)) return this.session;
    // Con proxy, también fija y por Perú: la URL a secas en algunos proveedores (Geonode) sale por
    // cualquier país, o es un puerto que exige sesión.
    this.session = await this.openSessionViaProxy();
    return this.session;
  }

  /**
   * Corre `fn` en una sesión que nadie más usa mientras tanto. Desde nov-2026 Shalom
   * guarda en la sesión la orden buscada y `rastrea/estados` solo responde esa ("Busque
   * nuevamente la orden de servicio." si no): buscar y estados van en la misma sesión,
   * sin que otra búsqueda a la vez la pise. Las sesiones se reutilizan hasta que vencen
   * (120 s): Shalom limita cuántas se abren por IP (429 "Too many requests").
   *
   * `loginFn`: cuando se abre una sesión nueva (no al reutilizarla), se llama primero con la
   * misma función `post` para que el login use el mismo `sessionKey` que el rastreo posterior.
   * Los headers que devuelve (p. ej. `x-auth-token`) se inyectan en todas las llamadas de esa
   * sesión. Si el rastreo falla con ShalomAuthError, la sesión se descarta para que el
   * siguiente intento abra una nueva y vuelva a iniciar sesión.
   */
  async isolated<T>(
    fn: (post: ShalomPost) => Promise<T>,
    loginFn?: (post: ShalomPost) => Promise<Record<string, string>>,
  ): Promise<T> {
    const lane = await this.acquireLane();
    try {
      if (!ShalomWebClient.fresh(lane.session, 30)) {
        lane.session = null;
        lane.loginHeaders = {};
        // Sticky session: mismo proxy (misma IP de salida) para openSession + login + buscar/estados.
        lane.session = await this.openSessionViaProxy();
        if (loginFn) {
          const s = lane.session;
          try {
            lane.loginHeaders = await loginFn((path, body, extra) => this.request(s, path, body, extra));
          } catch (err) {
            // Sin login la sesión no sirve para rastrear: que la próxima abra otra (y vuelva a entrar).
            lane.session = null;
            throw err;
          }
        }
      }
      const s = lane.session;
      const lh = lane.loginHeaders;
      try {
        return await fn((path, body, extra) => this.request(s, path, body, { ...lh, ...extra }));
      } catch (err) {
        if (err instanceof ShalomAuthError) {
          lane.session = null;
          lane.loginHeaders = {};
        }
        throw err;
      }
    } finally {
      lane.busy = false;
    }
  }

  /** Espera una sesión libre (hasta 30 s). */
  private async acquireLane() {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const free = this.lanes.find((l) => !l.busy);
      if (free) {
        free.busy = true;
        return free;
      }
      if (Date.now() > deadline) {
        throw new UpstreamError(this.UPSTREAM, 'Hay demasiados rastreos de Shalom en curso: reintenta en unos segundos.', {
          status: 503,
          detail: { retryAfterSeconds: 5 },
        });
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * Shalom limita por IP y por ruta: 429 "Too many requests" con Retry-After (60 s). Hasta
   * entonces esa ruta no se vuelve a llamar: cada intento solo gastaría un captcha.
   */
  private tooMany(route: string, res: Response): UpstreamError {
    const after = Number(res.headers.get('retry-after'));
    const ms = (after > 0 ? Math.min(after, 600) : 60) * 1000;
    this.blockedUntil.set(route, Date.now() + ms);
    this.logger.warn(`Shalom limitó ${route} por ${ms / 1000} s (429)`);
    return this.limited(ms);
  }

  private limited(ms: number): UpstreamError {
    const s = Math.max(1, Math.ceil(ms / 1000));
    return new UpstreamError(this.UPSTREAM, `Shalom está limitando las consultas (Too many requests): reintenta en ${s} s.`, {
      status: 503,
      detail: { retryAfterSeconds: s },
    });
  }

  private queueFull(ms: number): UpstreamError {
    const s = Math.max(1, Math.ceil(ms / 1000));
    return new UpstreamError(this.UPSTREAM, `Hay muchos rastreos de Shalom en cola (Shalom admite unos 20 por minuto): reintenta en ${s} s.`, {
      status: 503,
      detail: { retryAfterSeconds: s },
    });
  }

  /** Si Shalom cortó esa ruta, falla sin llamarla. */
  private assertOpen(route: string): void {
    const until = this.blockedUntil.get(route) ?? 0;
    if (until > Date.now()) throw this.limited(until - Date.now());
  }

  private fetchFailed(err: unknown, message: string): UpstreamError {
    if (err instanceof Error && err.name === 'TimeoutError') return UpstreamError.timeout(this.UPSTREAM, FETCH_TIMEOUT_MS);
    return new UpstreamError(this.UPSTREAM, message, { cause: err });
  }

  private async openSession(via?: { agent: ProxyAgent; role: ProxyRole }): Promise<Session> {
    const proxy = via?.agent;
    this.assertOpen(SESSION_ROUTE);
    const now = Math.floor(Date.now() / 1000);
    const sessionKey = crypto.randomBytes(32).toString('base64');
    let res: Response;
    try {
      res = await (proxy ? undiciFetch : fetch)(`${this.base}${SESSION_ROUTE}`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        dispatcher: proxy,
        headers: {
          'user-agent': UA,
          'x-requested-with': 'XMLHttpRequest',
          'x-session-key': sessionKey,
          origin: this.base,
          referer: `${this.base}/rastrea`,
        },
      });
    } catch (err) {
      throw this.fetchFailed(err, 'No se pudo abrir sesión con Shalom');
    }
    if (res.status === 429) throw this.tooMany(SESSION_ROUTE, res);
    const cookies = res.headers.getSetCookie?.() ?? [];
    const body = (await res.json().catch(() => null)) as {
      csrf?: string;
      expiresAt?: number;
    } | null;
    if (!body?.csrf) {
      throw new UpstreamError(this.UPSTREAM, 'Shalom no devolvió token de sesión', {
        status: 502,
      });
    }
    return {
      sessionKey,
      csrf: body.csrf,
      // Shalom da 120 s.
      expiresAt: body.expiresAt ?? now + 120,
      cookies: cookies.map((c) => c.split(';')[0]),
      proxy,
      proxyRole: via?.role,
    };
  }

  /** POST a /api/v1/web/<path> en la sesión compartida, descifrando la respuesta si viene cifrada. */
  async post<T = unknown>(
    path: string,
    body: Record<string, unknown>,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    return this.request(await this.ensureSession(), path, body, extraHeaders);
  }

  private async request<T = unknown>(
    s: Session,
    path: string,
    body: Record<string, unknown>,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    const proxy = s.proxy;
    const clean = path.startsWith('/') ? path : `/${path}`;
    this.assertOpen(clean);
    let res: Response;
    try {
      res = await (proxy ? undiciFetch : fetch)(`${this.base}/api/v1/web${clean}`, {
        method: 'POST',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        dispatcher: proxy,
        headers: {
          'user-agent': UA,
          'content-type': 'application/json',
          'x-requested-with': 'XMLHttpRequest',
          'x-proxy-token': s.csrf,
          'x-session-key': s.sessionKey,
          origin: this.base,
          referer: `${this.base}/rastrea`,
          ...(s.cookies.length ? { cookie: s.cookies.join('; ') } : {}),
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw this.fetchFailed(err, `Fallo de red en ${clean}`);
    }

    if (res.status === 429) throw this.tooMany(clean, res);
    let payload = (await res.json().catch(() => null)) as any;
    if (payload?.encrypted === true && payload?.data) {
      payload = this.decrypt(s.sessionKey, payload.data);
    }

    if (res.status === 401 || res.status === 403) throw new ShalomAuthError(clean, res.status, payload?.message);
    if (res.status >= 400 || payload?.success === false) {
      throw new UpstreamError(
        this.UPSTREAM,
        payload?.message ?? `Shalom respondió ${res.status} en ${clean}`,
        { status: res.status >= 500 ? 502 : 400, detail: payload },
      );
    }
    return payload as T;
  }

  private decrypt(sessionKeyB64: string, dataB64: string): unknown {
    try {
      const raw = Buffer.from(dataB64, 'base64');
      const iv = raw.subarray(0, 16);
      const ct = raw.subarray(16);
      const key = Buffer.from(sessionKeyB64, 'base64');
      const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
      const txt = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
      try {
        return JSON.parse(txt);
      } catch {
        return txt;
      }
    } catch (err) {
      throw new UpstreamError(this.UPSTREAM, 'No se pudo descifrar la respuesta de Shalom', {
        cause: err,
      });
    }
  }
}
