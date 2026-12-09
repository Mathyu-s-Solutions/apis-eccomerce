import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type {
  Agency,
  CourierAdapter,
  Place,
  TrackQuery,
} from '../../common/courier/courier-adapter.interface';
import type { TrackingResult } from '../../common/courier/tracking.model';
import { TtlCache } from '../../common/cache/ttl-cache';
import { filterAgencies } from '../../common/courier/agency-search';
import { departmentId, provinceId } from '../../common/courier/locations';
import { UpstreamError } from '../../common/errors/upstream.error';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { ShalomAuthError, ShalomWebClient } from './shalom-web.client';
import { ShalomBrowserTracker } from './shalom-browser-tracker';
import { ShalomProxyPool } from './proxy-pool';
import { ShalomTrackingAuth } from './shalom-tracking-auth';
import { guideKey, type GuideState, ShalomGuideCache } from './shalom-guide-cache';
import { CAPTCHA_PROVIDER, type CaptchaProvider, NoneCaptchaProvider } from '../../common/captcha/captcha.provider';
import { mapShalomAgency, mapShalomStatus, type ShalomSearch } from './shalom.mapper';
import { ShalomProService } from './pro/shalom-pro.service';

const HOUR = 60 * 60 * 1000;
/** Lo que espera su turno cada guía de /track/batch (Cloud Run corta a los 300 s). */
const BATCH_MAX_WAIT_MS = 150_000;
/**
 * Unos días después de entregada, Shalom deja de mostrar la guía (ni por ose_id). Una que
 * encontró antes y ahora no se responde 404 sin volver a preguntarle durante este tiempo.
 */
export const GONE_TTL_MS = 6 * HOUR;
/**
 * Una guía que Shalom nunca encontró (clave mal escrita, o entregada antes de consultarla) se
 * responde 404 sin volver a preguntarle durante este tiempo. Más corto: el cliente recibe guía
 * y clave en el comprobante, cuando Shalom ya la registró, pero por si tarda en aparecer.
 */
export const MISSING_TTL_MS = 2 * HOUR;
/**
 * Si Shalom rechaza el rastreo (401/403) aun con una sesión recién iniciada, o sin login, no
 * se insiste por este tiempo: cada intento gasta captcha y, con login, inicia sesión con la
 * cuenta de Shalom Pro de un cliente (la que usa para crear guías). Pasó el 30-nov-2026 (su
 * propia web tampoco rastreaba) y el 1-dic (403 desde Google Cloud y captcha rechazado).
 */
export const TRACKING_BLOCK_MS = 15 * 60_000;
const byName = (a: Place, b: Place) => a.name.localeCompare(b.name, 'es');

/**
 * Por qué no se pudo rastrear una guía con el rastreo público de Shalom bloqueado: va en
 * `detail.reason` del 503 (y está en la documentación pública, sección Rastreo).
 */
export type ShalomTrackingBlockedReason =
  /** No se creó con POST /v1/shalom/shipments (o la API key no es de una cuenta del panel). */
  | 'not_created_with_api'
  /** Se creó con una cuenta de Shalom Pro que ya no está conectada. */
  | 'pro_account_disconnected'
  /** La cuenta que la creó está conectada, pero la guía no aparece en sus envíos. */
  | 'pro_guide_not_listed'
  /** No se pudo consultar la cuenta de Shalom Pro que la creó. */
  | 'pro_unavailable';

const fmtDate = (d: Date) => d.toISOString().slice(0, 10);

/** Qué pasó con el login de un intento de rastreo: si se inició sesión en él y si Shalom lo rechazó. */
interface TrackingLogin {
  done: boolean;
  failed: boolean;
}

/** Una guía buscada y sus estados, leídos en la misma sesión de Shalom. */
interface ShalomLookup {
  oseId: string;
  search: ShalomSearch;
  message?: string;
  data: Record<string, any> | null;
}

/** Cómo se busca una guía en Shalom: con guía + clave, o con su ose_id. */
export type LookupBy ={ orderNumber: string; orderCode: string } | { oseId: string };

/** Una guía rastreada y su ose_id (lo que guarda la suscripción, nunca la clave). */
export interface TrackedGuide {
  oseId: string;
  tracking: TrackingResult;
}

export interface ShalomQuote {
  origin: { code: string; name: string };
  destination: { code: string; name: string };
  service: 'ground' | 'air';
  leadTime: string | null;
  distanceKm: number | null;
  currency: 'PEN';
  /** Mínimo por carga (peso o volumen). */
  minimumCharge: number | null;
  /** Precio por tamaño de caja (sobre, paquete XXS a L). */
  packages: Record<'envelope' | 'xxs' | 'xs' | 's' | 'm' | 'l', number | null>;
  /** Recargo por entrega a domicilio en el distrito de destino, por tamaño. */
  homeDelivery?: Array<{ size: string; price: number }>;
  raw?: unknown;
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

@Injectable()
export class ShalomService implements CourierAdapter {
  readonly carrier = 'shalom' as const;
  private readonly logger = new Logger(ShalomService.name);
  private readonly agenciesCache = new TtlCache<Agency[]>(6 * HOUR);
  private readonly placesCache = new TtlCache<Place[]>(24 * HOUR);
  // 5 min por ose_id: quien hace polling de la misma guía no gasta un rastreo (navegador/captcha)
  // cada vez — el estado de un envío no cambia por minuto. Protege contra clientes que consultan
  // seguido en vez de usar webhooks. El cron de suscripciones rastrea cada 30 min, así que no se
  // afecta por esta caché.
  private readonly statusCache = new TtlCache<ShalomLookup | null>(5 * 60_000);
  // Las tarifas cambian poco: un captcha por ruta cada 6 h.
  private readonly quoteCache = new TtlCache<Record<string, any>>(6 * HOUR);
  private readonly repartoCache = new TtlCache<Array<{ size: string; price: number }>>(24 * HOUR);

  constructor(
    private readonly web: ShalomWebClient,
    @Inject(CAPTCHA_PROVIDER) private readonly captcha: CaptchaProvider,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    private readonly guides: ShalomGuideCache,
    @Optional() private readonly auth?: ShalomTrackingAuth,
    @Optional() private readonly pro?: ShalomProService,
    @Optional() private readonly browser?: ShalomBrowserTracker,
    @Optional() private readonly proxies?: ShalomProxyPool,
  ) {}

  /**
   * Todas las agencias (sin captcha, con caché de 6 h). Una lista vacía es Shalom fallando, no
   * "sin agencias": se responde 502, no un 400 de "no existe la agencia" ni una lista vacía.
   */
  allAgencies(): Promise<Agency[]> {
    return this.agenciesCache.get('all', async () => {
      const res = await this.web.post<{ data: Array<Record<string, any>> }>('agencias/listar', {});
      const list = (res?.data ?? []).map(mapShalomAgency);
      if (!list.length) throw new UpstreamError('shalom', 'Shalom no devolvió su lista de agencias: reintenta en unos segundos.', { status: 502 });
      return list;
    });
  }

  async agencies(filter: { q?: string; department?: string; province?: string; district?: string } = {}): Promise<Agency[]> {
    return filterAgencies(await this.allAgencies(), filter);
  }

  // ─── Ubicaciones (los ids de Shalom son los códigos del INEI) ──────────────

  private places(route: string, body: Record<string, number>, toId: (row: Record<string, any>) => string): Promise<Place[]> {
    return this.placesCache.get(
      `${route}:${JSON.stringify(body)}`,
      async () => {
        const res = await this.web.post<{ data?: Array<Record<string, any>> }>(route, body);
        return (res?.data ?? []).map((r) => ({ id: toId(r), name: String(r.name ?? '').trim() })).sort(byName);
      },
      (l) => l.length > 0,
    );
  }

  departments(): Promise<Place[]> {
    return this.places('agencias/departamentos', {}, (r) => String(r.id).padStart(2, '0'));
  }

  async provinces(department: string): Promise<Place[] | null> {
    const dep = departmentId(department);
    if (!dep || !(await this.departments()).some((d) => d.id === dep)) return null;
    return this.places('agencias/provincias', { depid: Number(dep) }, (r) => `${dep}${String(r.id).padStart(2, '0')}`);
  }

  async districts(department: string, province: string): Promise<Place[] | null> {
    const dep = departmentId(department);
    const prov = dep && provinceId(dep, province);
    if (!dep || !prov) return null;
    const provinces = await this.provinces(dep);
    if (!provinces?.some((p) => p.id === prov)) return null;
    return this.places('agencias/distritos', { depid: Number(dep), provid: Number(prov.slice(2)) }, (r) =>
      r.ubi_id ? String(r.ubi_id).padStart(6, '0') : `${prov}${String(r.id).padStart(2, '0')}`,
    );
  }

  // ─── Rastreo ───────────────────────────────────────────────────────────────

  /**
   * Busca la guía (rastrea/buscar, un reCAPTCHA de action rastrea_buscar) y lee
   * sus estados en la misma sesión: desde nov-2026 rastrea/estados solo responde
   * la orden que buscó esa sesión. Con SHALOM_CAPTCHA_PROVIDER=none devuelve 501.
   * Desde el 30-nov-2026 las dos van con la sesión de Shalom Pro del cliente `userId` (o la
   * de la plataforma): ver ShalomTrackingAuth. Si Shalom rechaza el token, inicia sesión de
   * nuevo y reintenta una vez.
   * `null` = Shalom no tiene esa guía (con esa clave, o con ese ose_id).
   */
  private async lookup(by: LookupBy, maxWaitMs?: number, userId?: string, now = Date.now()): Promise<ShalomLookup | null> {
    if (this.trackingBlockedUntil > now) throw this.trackingBlocked(this.trackingBlockedUntil - now);
    // Primero el turno (Shalom corta pasadas ~20 búsquedas por minuto): si no hay, el 503
    // sale sin gastar captcha. El login y el rastreo van en la misma sesión aislada (mismo
    // sessionKey): Shalom valida que la sesión del login sea la del rastreo.
    await this.web.trackSlot(maxWaitMs);
    for (let attempt = 0; ; attempt++) {
      const login: TrackingLogin = { done: false, failed: false };
      try {
        return await this.search(by, userId, login);
      } catch (err) {
        if (login.failed) {
          // Shalom no dejó iniciar sesión (captcha o contraseña rechazados): tampoco se insiste,
          // o cada consulta volvería a intentar el login y la cuenta terminaría bloqueada.
          if (err instanceof ShalomAuthError || (err instanceof UpstreamError && err.getStatus() === 400)) throw this.pause(err);
          throw err;
        }
        if (!(err instanceof ShalomAuthError)) throw err;
        // La sesión era de antes (reutilizada) y su login pudo vencer: isolated() la descartó y el
        // reintento abre otra e inicia sesión de nuevo, una vez.
        if (attempt === 0 && this.auth?.enabled && !login.done) continue;
        // Ni con sesión recién iniciada (o sin login, apagado): Shalom no deja rastrear.
        throw this.pause(err);
      }
    }
  }

  /** No se insiste por un rato: cada intento gasta captcha y, con login, la cuenta de un cliente. */
  private pause(err: Error): ShalomAuthError {
    this.trackingBlockedUntil = Date.now() + TRACKING_BLOCK_MS;
    this.logger.warn(`Shalom rechaza el rastreo (${err.message}): se pausa ${TRACKING_BLOCK_MS / 60_000} min.`);
    return this.trackingBlocked(TRACKING_BLOCK_MS);
  }

  /** Hasta cuándo no se intenta rastrear (Shalom rechazó el rastreo con sesión recién iniciada). */
  private trackingBlockedUntil = 0;

  private trackingBlocked(ms: number): ShalomAuthError {
    const s = Math.max(1, Math.ceil(ms / 1000));
    return new ShalomAuthError(
      '/rastrea/buscar',
      403,
      'Shalom está rechazando las consultas a su rastreo público (desde el 30-nov-2026 pide iniciar sesión y rechaza las consultas automáticas). ' +
        `Reintenta en ${Math.ceil(s / 60)} min.`,
      s,
    );
  }

  private async search(by: LookupBy, userId: string | undefined, login: TrackingLogin): Promise<ShalomLookup | null> {
    // Modo navegador: rastreo arbitrario por número + clave con patchright (pasa el reCAPTCHA v3).
    // Maneja su propia sesión. El rastreo por ose_id no lo expone la web pública, así que no hay
    // forma de hacerlo por navegador: se corta acá (502) y fromPro da el mensaje (guía del cliente
    // por su cuenta Pro, o reconectar la cuenta). No se usa ningún captcha (ya no usamos Surfsky).
    if (this.browser?.enabled) {
      if ('oseId' in by) {
        throw new UpstreamError('shalom', 'El rastreo público por ose_id no está disponible (el rastreo por navegador va por número + clave).', { status: 502 });
      }
      login.done = true;
      const found = await this.browser.lookup(by);
      if (found) this.lastFoundAt = Date.now();
      return found;
    }
    const recaptchaToken = await this.captcha.getToken('rastrea_buscar');
    const auth = this.auth;
    const found = await this.web.isolated(
      async (post) => {
        let found: { data?: Record<string, any> };
        try {
          found = await post<{ data?: Record<string, any> }>(
            'rastrea/buscar',
            {
              numero: 'oseId' in by ? '' : by.orderNumber,
              codigo: 'oseId' in by ? '' : by.orderCode,
              ose_id: 'oseId' in by ? by.oseId : '',
              recaptcha_token: recaptchaToken,
            },
          );
        } catch (err) {
          // Shalom responde "No se encontró la orden de servicio."
          if (err instanceof UpstreamError && err.getStatus() === 400 && /no se encontr/i.test(err.message)) {
            return null;
          }
          throw err;
        }
        const oseId = found?.data?.ose_id;
        if (!oseId) return null;
        const status = await post<{ message?: string; data?: Record<string, any> }>('rastrea/estados', { ose_id: String(oseId) });
        return { oseId: String(oseId), search: found.data ?? {}, message: status?.message, data: status?.data ?? null };
      },
      // Solo cuando isolated() abre una sesión nueva (no al reutilizar una).
      auth?.enabled
        ? async (post) => {
            login.done = true;
            try {
              return await auth.loginInSession(post, userId);
            } catch (err) {
              login.failed = true;
              throw err;
            }
          }
        : undefined,
    );
    if (found) this.lastFoundAt = Date.now();
    return found;
  }

  /** Cuándo se rastreó completa (buscar y estados) una guía por última vez en esta instancia. */
  private lastFoundAt = 0;

  /** Si en los últimos `ms` se rastreó completa alguna guía: el rastreo funciona. */
  trackedRecently(ms: number): boolean {
    return Date.now() - this.lastFoundAt < ms;
  }

  /**
   * Pre-calienta el navegador de rastreo (modo navegador): lo deja lanzado y logueado para que el
   * próximo /track no arranque en frío (~47 s → ~15 s). Lo llama el cron. No lanza.
   */
  async warmupTracking(): Promise<void> {
    await this.browser?.warmup();
  }

  /**
   * Para el cron: prueba el proxy principal (y el de respaldo si se está usando), para cambiar al
   * respaldo antes de que un cliente choque con el principal sin saldo. `null` sin respaldo. No lanza.
   */
  async checkProxies(): Promise<{ primary: boolean; fallback?: boolean } | null> {
    return (await this.proxies?.tick().catch(() => null)) ?? null;
  }

  /**
   * Para la página de estado: el rastreo completo (captcha, buscar y estados), sin
   * cachés. `null` = Shalom no tiene esa guía.
   */
  async probe(by: LookupBy, maxWaitMs?: number): Promise<TrackingResult | null> {
    const found = await this.lookup(by, maxWaitMs);
    return found && ShalomService.toResult(found, found.oseId);
  }

  /** Lo consultado hace menos de un minuto sale del caché, sin captcha. */
  private lookupCached(oseId: string, by: LookupBy, maxWaitMs?: number, userId?: string): Promise<ShalomLookup | null> {
    return this.statusCache.get(oseId, () => this.lookup(by, maxWaitMs, userId), (found) => found !== null);
  }

  private static toResult(found: ShalomLookup, trackingNumber: string): TrackingResult {
    return mapShalomStatus(trackingNumber, found.message, found.data, found.search);
  }

  /**
   * Estado por ose_id (un captcha, como el rastreo por guía). `null` = Shalom no
   * tiene ese ose_id.
   * ⚠️ Los ose_id son correlativos: usar SOLO ids que el cliente provea (o que
   * resolvimos con su guía y clave), nunca enumerarlos. Ver docs/investigacion-upstreams.md §1.1 y §4.
   */
  async statusByOseId(oseId: string, trackingNumber = oseId, userId?: string): Promise<TrackingResult | null> {
    // Shalom Pro primero: si es una guía del cliente, se rastrea con su cuenta (sin captcha).
    const own = await this.proFirst(userId, { oseId });
    if (own) return { ...own.tracking, trackingNumber };
    try {
      const found = await this.lookupCached(oseId, { oseId }, undefined, userId);
      return found && ShalomService.toResult(found, trackingNumber);
    } catch (err) {
      const fallback = await this.fromPro(err, userId, { oseId });
      return fallback && { ...fallback.tracking, trackingNumber };
    }
  }

  /**
   * Shalom Pro primero: si la guía la creó este cliente con POST /v1/shalom/shipments, se lee de la
   * cuenta de Shalom Pro que la creó (con su sesión, sin captcha), aunque el rastreo público esté
   * caído, pausado o bloqueado por el reCAPTCHA. Solo devuelve algo cuando la guía es del cliente y
   * aparece en su cuenta ('found'); en cualquier otro caso (no es suya, la cuenta se desconectó, no
   * está listada, o Shalom Pro no respondió) devuelve `null` y el rastreo sigue por la web pública.
   */
  private async proFirst(userId: string | undefined, by: { oseId: string } | { orderNumber: string }): Promise<TrackedGuide | null> {
    if (!this.pro || !userId) return null;
    let r: Awaited<ReturnType<ShalomProService['trackOwn']>>;
    try {
      r = await this.pro.trackOwn(userId, by);
    } catch (err) {
      this.logger.warn(`Rastreo por Shalom Pro (primero) de ${userId}: ${String(err)}`);
      return null;
    }
    return r.kind === 'found' ? { oseId: r.oseId, tracking: r.tracking } : null;
  }

  /**
   * El rastreo público de Shalom no respondió (bloqueado, pausado, limitando) y la guía no se
   * resolvió antes con Shalom Pro (`proFirst`): si la creó este cliente con POST /v1/shalom/shipments
   * con una cuenta que ya no está conectada o que no la lista, el 503 dice por qué (`detail.reason`)
   * y qué hacer. `null` no sale de aquí: que la guía no exista lo dice el rastreo público.
   */
  private async fromPro(err: unknown, userId: string | undefined, by: { oseId: string } | { orderNumber: string }): Promise<TrackedGuide> {
    if (!this.pro || !(err instanceof UpstreamError) || err.getStatus() < 500) throw err;
    if (!userId) throw ShalomService.explain(err, 'not_created_with_api', 'Las guías creadas con POST /v1/shalom/shipments se rastrean con la cuenta de Shalom Pro que las creó, pero esta API key no es de una cuenta del panel.');
    let r: Awaited<ReturnType<ShalomProService['trackOwn']>>;
    try {
      r = await this.pro.trackOwn(userId, by);
    } catch (e) {
      this.logger.warn(`Rastreo por Shalom Pro de ${userId}: ${String(e)}`);
      throw ShalomService.explain(err, 'pro_unavailable', 'Si la guía se creó con POST /v1/shalom/shipments, se rastrea con la cuenta de Shalom Pro que la creó, pero ahora no se pudo consultar.');
    }
    switch (r.kind) {
      case 'found':
        return { oseId: r.oseId, tracking: r.tracking };
      case 'not-own':
        throw ShalomService.explain(
          err,
          'not_created_with_api',
          'Las guías creadas con POST /v1/shalom/shipments se siguen rastreando con la cuenta de Shalom Pro que las creó; esta no se creó con la API desde tu cuenta, así que depende del rastreo público de Shalom.',
        );
      case 'account-gone':
        throw ShalomService.explain(
          err,
          'pro_account_disconnected',
          `Esta guía se creó con la API, pero con una cuenta de Shalom Pro que ya no está conectada (era tu cuenta "${r.ref}" el ${fmtDate(r.createdAt)}, y después conectaste otra). ` +
            'Para rastrearla, vuelve a conectar esa cuenta: con el plan Plataforma, como una cuenta más (PUT /v1/shalom/pro/accounts/{account}).',
        );
      case 'not-listed':
        throw ShalomService.explain(
          err,
          'pro_guide_not_listed',
          `Esta guía se creó con tu cuenta de Shalom Pro "${r.account}", pero no aparece entre sus envíos pendientes, en tránsito ni entregados recientes de pro.shalom.pe (pudo anularse).`,
        );
      case 'unavailable':
        throw ShalomService.explain(err, 'pro_unavailable', `Esta guía se creó con la API, pero no se pudo consultar tu cuenta de Shalom Pro "${r.account}": ${r.message.replace(/\.?$/, '.')}`);
    }
  }

  /** El error del rastreo público, con por qué no se pudo usar Shalom Pro y el motivo en `detail.reason`. */
  private static explain(err: UpstreamError, reason: ShalomTrackingBlockedReason, why: string): UpstreamError {
    const body = err.getResponse() as { message?: unknown; detail?: unknown };
    const detail = body.detail && typeof body.detail === 'object' ? (body.detail as Record<string, unknown>) : {};
    const message = `${String(body.message ?? err.message).replace(/\.?$/, '.')} ${why}`;
    return err instanceof ShalomAuthError
      ? new ShalomAuthError('/rastrea/buscar', 403, message, Number(detail.retryAfterSeconds) || undefined, { ...detail, reason })
      : new UpstreamError(err.upstream, message, { status: err.getStatus(), detail: { ...detail, reason } });
  }

  /**
   * Rastreo por guía + clave, con su ose_id. El ose_id se guarda (sin la clave):
   * con él, consultar de nuevo antes del minuto no gasta captcha. `null` = Shalom
   * no tiene esa guía con esa clave.
   */
  async trackGuide(query: TrackQuery, opts: { maxWaitMs?: number; userId?: string } = {}): Promise<TrackedGuide | null> {
    // Shalom Pro primero: las guías creadas con la API se rastrean con la cuenta que las creó, sin
    // captcha (y aunque el rastreo público esté caído). Las demás siguen por la web pública.
    const own = await this.proFirst(opts.userId, { orderNumber: query.orderNumber });
    if (own) return own;
    try {
      return await this.trackGuidePublic(query, opts);
    } catch (err) {
      return this.fromPro(err, opts.userId, { orderNumber: query.orderNumber });
    }
  }

  /** Rastreo por guía + clave en la web pública de Shalom (captcha), con sus cachés. */
  private async trackGuidePublic(query: TrackQuery, opts: { maxWaitMs?: number; userId?: string }): Promise<TrackedGuide | null> {
    const by = { orderNumber: query.orderNumber, orderCode: query.orderCode ?? '' };
    const key = await guideKey(by.orderNumber, by.orderCode);
    // Con el rastreo pausado, lo que se sabe en memoria responde y lo demás es 503 al toque,
    // sin mirar el caché de guías: una guía que esta instancia no conoce se lee de la base,
    // y un cliente que recorre sus guías cada 5 min la tenía despierta (1-dic: 91%).
    const now = Date.now();
    if (this.trackingBlockedUntil > now) {
      if (this.notFoundIn(this.guides.peek(key), now)) return null;
      throw this.trackingBlocked(this.trackingBlockedUntil - now);
    }
    const cached = await this.guides.find(key);
    // Shalom la encontró antes y hace poco dejó de mostrarla (entregada): 404 sin
    // preguntarle de nuevo, que cada búsqueda gasta captcha y del cupo por minuto.
    if (cached?.goneAt && Date.now() - cached.goneAt.getTime() < GONE_TTL_MS) return null;
    // Nunca la encontró y la buscó hace poco: lo mismo.
    if (!cached) {
      const missing = await this.guides.missingSince(key);
      if (missing && Date.now() - missing.getTime() < MISSING_TTL_MS) return null;
    }
    let found: ShalomLookup | null;
    if (cached) {
      found = await this.lookupCached(cached.oseId, by, opts.maxWaitMs, opts.userId);
      if (found) this.guides.touch(key);
      else this.guides.markGone(key);
    } else {
      found = await this.lookup(by, opts.maxWaitMs, opts.userId);
      if (!found) {
        this.guides.markMissing(key);
        return null;
      }
      const t = found.search.tiempo_llegada;
      await this.guides.save(key, { oseId: found.oseId, transitTime: typeof t === 'string' && t.trim() ? t.trim() : null });
      // Así la siguiente consulta antes del minuto no vuelve a Shalom.
      this.statusCache.set(found.oseId, found);
    }
    return found && { oseId: found.oseId, tracking: ShalomService.toResult(found, query.orderNumber) };
  }

  /**
   * Shalom ya dijo hace poco que esta guía no está (nunca la encontró, o dejó de mostrarla), sin
   * ir a la base: lo que trackGuide respondería 404 sin preguntarle. Para rechazar antes de
   * trabajo que sí usa la base (p. ej. una suscripción que se reintenta cada pocos minutos).
   */
  async knownNotFound(query: TrackQuery, now = Date.now()): Promise<boolean> {
    return this.notFoundIn(this.guides.peek(await guideKey(query.orderNumber, query.orderCode ?? '')), now);
  }

  /** Lo que se sabe de una guía dice que Shalom hace poco no la tenía (404 sin preguntarle). */
  private notFoundIn(state: GuideState | undefined, now: number): boolean {
    if (!state) return false;
    if (state.guide) return !!state.guide.goneAt && now - state.guide.goneAt.getTime() < GONE_TTL_MS;
    return !!state.missingAt && now - state.missingAt.getTime() < MISSING_TTL_MS;
  }

  /** Rastreo por guía + clave. `null` = Shalom no tiene esa guía con esa clave. */
  async track(query: TrackQuery, opts: { maxWaitMs?: number; userId?: string } = {}): Promise<TrackingResult | null> {
    return (await this.trackGuide(query, opts))?.tracking ?? null;
  }

  /**
   * Varias guías, en el mismo orden; `null` en las que no existen. Cada guía
   * resuelve su captcha: van de a tantas como páginas tenga el pool de Chromium,
   * al ritmo que admite Shalom (20 guías: ~1 min). Cada una espera su turno hasta
   * BATCH_MAX_WAIT_MS, no los 20 s de un rastreo suelto.
   */
  async trackBatch(queries: TrackQuery[], userId?: string): Promise<Array<TrackingResult | null>> {
    const results: Array<TrackingResult | null> = new Array(queries.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < queries.length) {
        const i = next++;
        results[i] = await this.track(queries[i], { maxWaitMs: BATCH_MAX_WAIT_MS, userId });
      }
    };
    const lanes = Math.max(1, Math.min(this.config.shalom.captcha.poolSize, queries.length));
    await Promise.all(Array.from({ length: lanes }, worker));
    return results;
  }

  // ─── Cotización ────────────────────────────────────────────────────────────

  /**
   * Tarifa entre dos agencias (por su `code`), terrestre o aérea. Resuelve un
   * captcha (action tarifa_mostrar) por ruta cada 6 h. Con `homeDelivery`, suma
   * el recargo por entregar a domicilio en el distrito de la agencia de destino.
   */
  async quote(input: { origin: string; destination: string; air?: boolean; homeDelivery?: boolean }): Promise<ShalomQuote> {
    const agencies = await this.allAgencies();
    const origin = agencies.find((a) => a.code === input.origin);
    const destination = agencies.find((a) => a.code === input.destination);
    if (!origin) throw new BadRequestException(`No existe la agencia de origen ${input.origin} (usa el code de GET /v1/shalom/agencies).`);
    if (!destination) throw new BadRequestException(`No existe la agencia de destino ${input.destination}.`);
    if (origin.sendsShipments === false) throw new BadRequestException(`La agencia ${origin.name} no despacha envíos.`);
    if (!destination.receivesShipments) throw new BadRequestException(`La agencia ${destination.name} no recibe envíos.`);
    if (input.air && !destination.airService) throw new BadRequestException(`La agencia ${destination.name} no recibe envíos aéreos.`);

    const air = !!input.air;
    const key = `${origin.code}:${destination.code}:${air}`;
    // La tarifa pública pide un reCAPTCHA de shalom.com.pe: sin proveedor, que el cliente sepa qué usar.
    if (this.captcha instanceof NoneCaptchaProvider && !this.quoteCache.peek(key)) {
      throw new UpstreamError(
        'shalom',
        'La cotización pública de Shalom no está disponible por ahora (su web pide un reCAPTCHA). ' +
          'Cotiza con tu cuenta de Shalom Pro: POST /v1/shalom/shipments/quote, con los mismos origin, destination y air, más el package (conéctala antes con PUT /v1/shalom/pro/account).',
        { status: 503, detail: { reason: 'public_quote_unavailable', alternative: 'POST /v1/shalom/shipments/quote' } },
      );
    }
    const data = await this.quoteCache.get(key, async () => {
      const res = await this.web.post<{ data?: Record<string, any> }>('tarifa/mostrar', {
        origin: Number(origin.code),
        // Shalom marca el destino aéreo con un 0 delante.
        destiny: air ? `0${destination.code}` : Number(destination.code),
        recaptcha_token: await this.captcha.getToken('tarifa_mostrar'),
      });
      return res?.data ?? {};
    });
    const t = (data.tariff ?? {}) as Record<string, unknown>;
    const quote: ShalomQuote = {
      origin: { code: origin.code, name: origin.name },
      destination: { code: destination.code, name: destination.name },
      service: air ? 'air' : 'ground',
      leadTime: data.lead_time ?? data.data_tarifa?.lead_time ?? null,
      distanceKm: num(data.data_tarifa?.distancia) || null,
      currency: 'PEN',
      minimumCharge: num(data.price),
      packages: {
        envelope: num(t.sobre),
        xxs: num(t.cajapaquetexxs),
        xs: num(t.cajapaquetexs),
        s: num(t.cajapaquetes),
        m: num(t.cajapaquetem),
        l: num(t.cajapaquetel),
      },
      raw: data,
    };
    if (input.homeDelivery) quote.homeDelivery = await this.homeDelivery(destination);
    return quote;
  }

  /** Recargo de reparto a domicilio en el distrito de una agencia (sin captcha). */
  private homeDelivery(agency: Agency) {
    const r = (agency.raw ?? {}) as Record<string, unknown>;
    const body = { dep_id: Number(r.dep_id), prov_id: Number(r.prov_id), dist_id: Number(r.dist_id) };
    return this.repartoCache.get(
      JSON.stringify(body),
      async () => {
        const res = await this.web.post<{ data?: Array<Record<string, unknown>> }>('tarifa/reparto', body);
        return (res?.data ?? []).map((x) => ({ size: String(x.des_nombre ?? '').replace(/\s+/g, ' ').trim(), price: Number(x.cs_costo) }));
      },
      (l) => l.length > 0,
    );
  }
}
