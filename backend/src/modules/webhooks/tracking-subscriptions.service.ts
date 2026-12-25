import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { TrackingSubscription } from '../../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import { DeferredWrites } from '../../prisma/deferred-writes';
import { API_KEY_STORE, type ApiKeyRecord, type ApiKeyStore } from '../../auth/api-key.store';
import { quotaScope } from '../../auth/plan-quota';
import { ShipmentStatus, type TrackingResult } from '../../common/courier/tracking.model';
import { SecretBox } from '../../common/crypto/secret-box';
import { UpstreamError } from '../../common/errors/upstream.error';
import { ShalomService } from '../shalom/shalom.service';
import { OlvaService } from '../olva/olva.service';
import { WebhooksService } from './webhooks.service';

export type Courier = 'shalom' | 'olva';

const MIN = 60_000;
/** Cada cuánto se revisa una guía según su estado. */
const CHECK_EVERY: Partial<Record<ShipmentStatus, number>> = {
  [ShipmentStatus.REGISTERED]: 120 * MIN,
  [ShipmentStatus.IN_TRANSIT]: 60 * MIN,
  [ShipmentStatus.AT_DESTINATION]: 30 * MIN,
  [ShipmentStatus.OUT_FOR_DELIVERY]: 30 * MIN,
  [ShipmentStatus.INCIDENT]: 60 * MIN,
};
const DEFAULT_EVERY = 120 * MIN;
/** Estados después de los cuales ya no hay nada que vigilar. */
const FINAL = new Set<ShipmentStatus>([ShipmentStatus.DELIVERED, ShipmentStatus.RETURNED]);
/** Se deja de vigilar una guía después de 60 días o 20 errores seguidos. */
const MAX_AGE_MS = 60 * 24 * 60 * MIN;
const MAX_FAILURES = 20;
/** La memoria de guías (planAhead) vale hasta el tick de la :00 siguiente, con margen. */
const PLAN_FRESH_MS = 65 * MIN;
/**
 * Una suscripción que se acaba de crear o leer de la base vale en memoria este tiempo para
 * repetirla sin ir a la base: hay clientes que vuelven a suscribir las mismas guías cada 5 min
 * (21-dic), y cada vez se leía y escribía la fila, con lo que Neon no se apagaba.
 */
const SUBSCRIBED_MEMORY_MS = 120 * MIN;
const MAX_SUBSCRIBED = 10_000;
/** Guías vigiladas a la vez por cuenta y API. */
export const MAX_ACTIVE = { free: 5, paid: 1000 };

const NOT_FOUND: Record<Courier, string> = {
  shalom: 'No se encontró la guía con esa clave en Shalom.',
  olva: 'No se encontró la guía en Olva con ese año de emisión.',
};

/** Estado + último evento: si cambia, hay aviso. */
function subscribedKey(userId: string, courier: Courier, orderNumber: string): string {
  return `${userId}|${courier}|${orderNumber}`;
}

export function fingerprint(t: TrackingResult): string {
  const last = t.events.at(-1);
  return [t.status, t.events.length, last?.at ?? '', last?.rawStatus ?? ''].join('|');
}

export function nextCheck(status: ShipmentStatus, now = new Date()): Date {
  return new Date(now.getTime() + (CHECK_EVERY[status] ?? DEFAULT_EVERY));
}

/** Lo que va en el webhook: el seguimiento normalizado, sin la respuesta cruda. */
function eventData(courier: Courier, t: TrackingResult, previousStatus: string | null) {
  const { raw: _raw, ...tracking } = t;
  return { ...tracking, carrier: courier, previousStatus, lastEvent: t.events.at(-1) ?? null };
}

function view(s: TrackingSubscription) {
  return {
    id: s.id,
    carrier: s.product,
    orderNumber: s.orderNumber,
    status: s.status,
    active: s.active,
    lastCheckedAt: s.lastCheckedAt,
    nextCheckAt: s.active ? s.nextCheckAt : null,
    createdAt: s.createdAt,
  };
}

@Injectable()
export class TrackingSubscriptionsService {
  private readonly logger = new Logger(TrackingSubscriptionsService.name);
  /**
   * Las guías que el último tick de la :00 dejó en memoria (ver planAhead), con cuándo toca
   * revisarlas: el de la :30 las rastrea desde aquí sin la base, y el de la :00 antes de
   * despertarla.
   */
  private remembered = new Map<string, { sub: TrackingSubscription; next: number }>();
  /** Revisiones desde la memoria sin cambios: su fecha se escribe con lo demás que espera (DeferredWrites). */
  private readonly checkedInMemory = new Map<string, { lastCheckedAt: Date; nextCheckAt: Date }>();
  /** Cambios vistos desde la memoria que esperan a la base (checkRemembered con `defer`). */
  private toApply: Array<{ s: TrackingSubscription; tracking: TrackingResult; now: Date }> = [];
  /** Cuándo armó la memoria el tick de esta instancia (0: nunca). */
  private planAt = 0;
  /** Lo último que escribió o leyó esta instancia de cada guía suscrita (ver repeatFromMemory). */
  private readonly subscribed = new Map<string, { sub: TrackingSubscription; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly shalom: ShalomService,
    private readonly olva: OlvaService,
    private readonly webhooks: WebhooksService,
    @Optional() @Inject(API_KEY_STORE) private readonly keys?: ApiKeyStore,
    @Optional() private readonly secrets?: SecretBox,
    @Optional() deferred?: DeferredWrites,
  ) {
    if (prisma.enabled) {
      deferred?.register({
        name: 'revisiones de guías',
        pending: () => this.checkedInMemory.size,
        flush: () => this.writeChecked(),
        refresh: () => this.preloadSubscribed(),
      });
    }
  }

  /** Webhooks y suscripciones son de una cuenta del portal. */
  static ownerOf(record: ApiKeyRecord): string {
    if (!record.userId) {
      throw new ForbiddenException('Los webhooks son de una cuenta: usa una API key creada en tu panel.');
    }
    return record.userId;
  }

  async subscribe(record: ApiKeyRecord, courier: Courier, guide: { orderNumber: string; orderCode?: string }) {
    const userId = TrackingSubscriptionsService.ownerOf(record);
    // Una guía que Shalom acaba de decir que no está: 404 sin ir a la base (hay clientes que
    // reintentan cada pocos minutos, y cada consulta despertaría Neon).
    if (courier === 'shalom' && (await this.shalom.knownNotFound(guide))) throw new NotFoundException(NOT_FOUND.shalom);

    // Primero se valida la guía con el courier y recién después se lee la base: si el courier
    // falla (guía que no existe, Shalom caído) no se toca la base. Hay clientes que reintentan
    // cada 5 min, y leer la base en cada intento la tenía despierta (1-dic: 71% de la noche con
    // el rastreo de Shalom caído). En Shalom se guarda el ose_id, nunca la clave. Lo que cuesta:
    // un cliente que ya está en su máximo gasta un rastreo antes del 409.
    let tracking: TrackingResult | null;
    let upstreamRef: string | null = null;
    if (courier === 'shalom') {
      const found = await this.shalom.trackGuide(guide, { userId });
      if (!found) throw new NotFoundException(NOT_FOUND.shalom);
      upstreamRef = found.oseId;
      tracking = found.tracking;
    } else {
      tracking = await this.olva.track(guide);
      if (!tracking) throw new NotFoundException(NOT_FOUND.olva);
    }

    const repeated = this.repeatFromMemory(userId, courier, guide, tracking, upstreamRef);
    if (repeated) return repeated;

    const existing = await this.prisma.trackingSubscription.findUnique({
      where: { userId_product_orderNumber: { userId, product: courier, orderNumber: guide.orderNumber } },
    });
    if (!existing?.active) {
      const maxFor = (r: ApiKeyRecord) => {
        const scope = quotaScope(r, courier);
        return scope.kind === 'plan' && scope.plan !== 'free' ? MAX_ACTIVE.paid : MAX_ACTIVE.free;
      };
      let max = maxFor(record);
      const active = await this.prisma.trackingSubscription.count({ where: { userId, product: courier, active: true } });
      // La key puede venir de memoria con el plan de antes: se relee antes de rechazar.
      if (active >= max && this.keys) max = maxFor(await this.keys.refreshRecord(record));
      if (active >= max) {
        throw new ConflictException(`Ya vigilas ${active} guías de ${courier} (máximo ${max} con tu plan). Quita alguna o sube de plan.`);
      }
    }

    const now = new Date();
    const active = !FINAL.has(tracking.status);
    const data = {
      // Olva: el año, en claro. Shalom: la clave cifrada, para re-rastrear por número+clave (así el
      // modo navegador cubre también guías ajenas; el ose_id no lo expone la web pública).
      orderCode:
        courier === 'olva'
          ? (guide.orderCode ?? null)
          : guide.orderCode && this.secrets?.available
            ? this.secrets.seal(guide.orderCode)
            : null,
      upstreamRef,
      status: tracking.status,
      fingerprint: fingerprint(tracking),
      active,
      failures: 0,
      lastCheckedAt: now,
      nextCheckAt: nextCheck(tracking.status, now),
    };
    const sub = await this.prisma.trackingSubscription.upsert({
      where: { userId_product_orderNumber: { userId, product: courier, orderNumber: guide.orderNumber } },
      create: { userId, product: courier, orderNumber: guide.orderNumber, ...data },
      update: { ...data, createdAt: existing?.active ? undefined : now },
    });
    this.remember(sub);
    this.rememberSubscribed(sub);
    const { raw: _raw, ...current } = tracking;
    return { subscription: view(sub), tracking: current, ...(active ? {} : { message: 'La guía ya terminó: no hay cambios que vigilar.' }) };
  }

  /**
   * Volver a suscribir una guía que esta instancia ya tiene suscrita, sin cambios (mismo estado,
   * misma clave, sin fallos): se responde lo mismo que respondería la base y solo la fecha de la
   * revisión queda para escribir con lo demás que espera (DeferredWrites). Cualquier diferencia,
   * o pasado SUBSCRIBED_MEMORY_MS desde que se leyó la fila, va a la base como siempre.
   */
  private repeatFromMemory(userId: string, courier: Courier, guide: { orderNumber: string; orderCode?: string }, tracking: TrackingResult, upstreamRef: string | null) {
    const key = subscribedKey(userId, courier, guide.orderNumber);
    const hit = this.subscribed.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at >= SUBSCRIBED_MEMORY_MS) {
      this.subscribed.delete(key);
      return null;
    }
    const s = hit.sub;
    if (!s.active || s.failures || FINAL.has(tracking.status) || s.status !== tracking.status || s.fingerprint !== fingerprint(tracking)) return null;
    if (s.upstreamRef !== upstreamRef) return null;
    // La clave guardada tiene que quedar igual que si se escribiera de nuevo.
    const sameCode =
      courier === 'olva'
        ? (guide.orderCode ?? null) === s.orderCode
        : guide.orderCode
          ? !!this.secrets?.available && this.shalomCode(s) === guide.orderCode
          : s.orderCode === null;
    if (!sameCode) return null;

    const now = new Date();
    const sub: TrackingSubscription = { ...s, lastCheckedAt: now, nextCheckAt: nextCheck(tracking.status, now) };
    hit.sub = sub;
    this.checkedInMemory.set(sub.id, { lastCheckedAt: now, nextCheckAt: sub.nextCheckAt });
    const planned = this.remembered.get(sub.id);
    if (planned) {
      planned.sub = sub;
      planned.next = sub.nextCheckAt.getTime();
    }
    const { raw: _raw, ...current } = tracking;
    return { subscription: view(sub), tracking: current };
  }

  /**
   * Con la base despierta (tick): deja en memoria las guías suscritas activas, para que volver a
   * suscribir una sin cambios se responda sin la base aunque la haya suscrito otra instancia o
   * haga más de 2 h (era la mitad de lo que despertaba la base desde esta ruta).
   */
  async preloadSubscribed(): Promise<void> {
    const rows = await this.prisma.trackingSubscription.findMany({ where: { active: true }, take: MAX_SUBSCRIBED });
    for (const sub of rows) {
      // Lo revisado en memoria que aún no se escribió gana sobre la fila.
      if (this.checkedInMemory.has(sub.id)) continue;
      this.rememberSubscribed(sub);
    }
  }

  private rememberSubscribed(sub: TrackingSubscription): void {
    const key = subscribedKey(sub.userId, sub.product as Courier, sub.orderNumber);
    this.subscribed.delete(key);
    if (this.subscribed.size >= MAX_SUBSCRIBED) this.subscribed.delete(this.subscribed.keys().next().value!);
    this.subscribed.set(key, { sub, at: Date.now() });
  }

  private forgetSubscribed(id: string): void {
    for (const [key, { sub }] of this.subscribed) if (sub.id === id) this.subscribed.delete(key);
  }

  async list(record: ApiKeyRecord, courier: Courier, includeInactive: boolean) {
    const userId = TrackingSubscriptionsService.ownerOf(record);
    const subs = await this.prisma.trackingSubscription.findMany({
      where: { userId, product: courier, ...(includeInactive ? {} : { active: true }) },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    return subs.map(view);
  }

  async unsubscribe(record: ApiKeyRecord, courier: Courier, orderNumber: string) {
    const userId = TrackingSubscriptionsService.ownerOf(record);
    const { count } = await this.prisma.trackingSubscription.updateMany({
      where: { userId, product: courier, orderNumber, active: true },
      data: { active: false },
    });
    this.subscribed.delete(subscribedKey(userId, courier, orderNumber));
    if (!count) throw new NotFoundException('No estás vigilando esa guía.');
    for (const [id, { sub }] of this.remembered) {
      if (sub.userId === userId && sub.product === courier && sub.orderNumber === orderNumber) this.forget(id);
    }
    return { orderNumber, active: false };
  }

  /** El estado actual de una guía vigilada. */
  private current(s: TrackingSubscription): Promise<TrackingResult | null> {
    if (s.product === 'shalom') {
      // Con la clave guardada (cifrada), se rastrea por número+clave: el modo navegador cubre así
      // las guías ajenas. Sin ella (suscripciones viejas, o sin SUNAT_SECRETS_KEY), por su ose_id.
      const code = this.shalomCode(s);
      if (code) return this.shalom.track({ orderNumber: s.orderNumber, orderCode: code }, { userId: s.userId });
      if (!s.upstreamRef) return Promise.resolve(null);
      return this.shalom.statusByOseId(s.upstreamRef, s.orderNumber, s.userId);
    }
    return this.olva.track({ orderNumber: s.orderNumber, orderCode: s.orderCode ?? undefined });
  }

  /** La clave (cifrada) de una guía de Shalom vigilada, descifrada; `null` si no se guardó o no se puede. */
  private shalomCode(s: TrackingSubscription): string | null {
    if (!s.orderCode || !this.secrets?.available) return null;
    try {
      return this.secrets.open(s.orderCode);
    } catch {
      return null;
    }
  }

  /**
   * Revisa las guías que tocan (reservadas con SKIP LOCKED) y encola un aviso
   * por cada cambio. Lo llama el worker. Con `dueBy` revisa también las que vencen hasta
   * esa hora (el tick de la :00 adelanta las que tocarían a la :30, que no usa la base).
   */
  async pollDue(limit = 100, concurrency = 5, now = new Date(), dueBy = now): Promise<{ checked: number; changed: number; errors: number }> {
    // Las fechas las escribe la app: se comparan con su reloj, no con el de Postgres.
    const due = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "tracking_subscriptions" SET "next_check_at" = ${new Date(now.getTime() + 10 * 60_000)}
       WHERE "id" IN (
         SELECT "id" FROM "tracking_subscriptions"
          WHERE "active" AND "next_check_at" <= ${dueBy}
          ORDER BY "next_check_at" LIMIT ${limit}
          FOR UPDATE SKIP LOCKED)
      RETURNING "id"`;
    const stats = { checked: 0, changed: 0, errors: 0 };
    let i = 0;
    const lane = async () => {
      while (i < due.length) {
        const { id } = due[i++];
        const r = await this.check(id, now);
        stats.checked++;
        if (r === 'changed') stats.changed++;
        if (r === 'error') stats.errors++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, lane));
    return stats;
  }

  async check(id: string, now = new Date()): Promise<'changed' | 'same' | 'error'> {
    const s = await this.prisma.trackingSubscription.findUniqueOrThrow({ where: { id } });
    let tracking: TrackingResult | null;
    try {
      tracking = await this.current(s);
      if (!tracking) throw new Error('El courier ya no encuentra la guía.');
    } catch (err) {
      // Shalom limitando (o la cola de rastreos llena) no es que la guía falle: no cuenta
      // como fallo (con 20 se apaga) y se revisa en el siguiente tick (pollDue ya la corrió 10 min).
      if (err instanceof UpstreamError && err.getStatus() === 503) {
        this.logger.warn(`Guía ${s.product} ${id}: ${err.message}`);
        return 'error';
      }
      const failures = s.failures + 1;
      this.checkedInMemory.delete(id);
      this.forgetSubscribed(id);
      await this.prisma.trackingSubscription.update({
        where: { id },
        data: {
          failures,
          active: failures < MAX_FAILURES,
          lastCheckedAt: now,
          nextCheckAt: new Date(now.getTime() + Math.min(6 * 60 * MIN, 15 * MIN * 2 ** Math.min(failures, 5))),
        },
      });
      this.logger.warn(`Guía ${s.product} ${id}: ${err instanceof Error ? err.message : String(err)}`);
      return 'error';
    }

    return this.apply(s, tracking, now);
  }

  /**
   * Con la base despierta (al final del tick de la :00): deja en memoria las guías que vencen
   * hasta `horizon` (el tick de la :00 siguiente y lo que este adelante), para que el de la :30
   * las rastree sin la base y el de la :00 las rastree antes de despertarla. Devuelve cuándo vence
   * la próxima de las demás.
   */
  async planAhead(horizon: Date): Promise<Date | null> {
    const [soon, later] = await Promise.all([
      this.prisma.trackingSubscription.findMany({ where: { active: true, nextCheckAt: { lte: horizon } }, orderBy: { nextCheckAt: 'asc' }, take: 500 }),
      this.prisma.trackingSubscription.aggregate({ where: { active: true, nextCheckAt: { gt: horizon } }, _min: { nextCheckAt: true } }),
    ]);
    this.remembered = new Map(soon.map((sub) => [sub.id, { sub, next: sub.nextCheckAt.getTime() }]));
    this.planAt = Date.now();
    return later._min.nextCheckAt;
  }

  /**
   * Rastrea desde la memoria las guías que vencen hasta `dueBy`, sin leer la base. Las que no
   * cambiaron quedan en memoria con su próxima revisión, y su fecha se escribe después con lo
   * demás que espera (DeferredWrites). La que cambió (o cumplió 60 días) se guarda y avisa:
   * al toque, o con `defer` (tick de la :00, que rastrea antes de despertar la base) cuando se
   * llame a settleRemembered. La que falla sale de la memoria: la revisa el próximo pollDue,
   * que cuenta los fallos.
   */
  async checkRemembered(
    dueBy: Date,
    opts: { defer?: boolean; concurrency?: number; now?: Date } = {},
  ): Promise<{ checked: number; changed: number; errors: number }> {
    const now = opts.now ?? new Date();
    if (!this.planned) return { checked: 0, changed: 0, errors: 0 };
    const due = [...this.remembered.values()].filter((e) => e.next <= dueBy.getTime());
    const stats = { checked: 0, changed: 0, errors: 0 };
    let i = 0;
    const lane = async () => {
      while (i < due.length) {
        const entry = due[i++];
        const s = entry.sub;
        try {
          const tracking = await this.current(s);
          if (!tracking) throw new Error('El courier ya no encuentra la guía.');
          stats.checked++;
          const expired = now.getTime() - s.createdAt.getTime() > MAX_AGE_MS;
          if (fingerprint(tracking) !== s.fingerprint || expired) {
            if (opts.defer) {
              this.toApply.push({ s, tracking, now });
              if (fingerprint(tracking) !== s.fingerprint) stats.changed++;
            } else if ((await this.applyFresh(s.id, tracking, now)) === 'changed') stats.changed++;
            continue;
          }
          const nextCheckAt = nextCheck(tracking.status, now);
          entry.sub = { ...s, lastCheckedAt: now, nextCheckAt };
          entry.next = nextCheckAt.getTime();
          this.checkedInMemory.set(s.id, { lastCheckedAt: now, nextCheckAt });
        } catch (err) {
          stats.errors++;
          this.forget(s.id, { keepWrite: true });
          this.logger.warn(`Guía ${s.product} ${s.id} (desde la memoria): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 5, due.length) }, lane));
    return stats;
  }

  /** Con la base despierta: guarda (y avisa) lo que checkRemembered con `defer` vio cambiar. */
  async settleRemembered(): Promise<{ changed: number; errors: number }> {
    const pending = this.toApply;
    this.toApply = [];
    const stats = { changed: 0, errors: 0 };
    for (const { s, tracking, now } of pending) {
      try {
        if ((await this.applyFresh(s.id, tracking, now)) === 'changed') stats.changed++;
      } catch (err) {
        // Sigue vencida en la base: la revisa el pollDue que viene.
        stats.errors++;
        this.forget(s.id);
        this.logger.warn(`Guía ${s.product} ${s.id}: no se guardó el cambio: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return stats;
  }

  /**
   * Si la memoria es del último tick de la :00 y lo armó esta instancia. Si el tick lo corrió la
   * otra (Cloud Run levanta hasta 2), lo que hay aquí puede estar viejo: comparar con eso daría
   * avisos repetidos, así que se trabaja con la base.
   */
  get planned(): boolean {
    return this.planAt > 0 && Date.now() - this.planAt < PLAN_FRESH_MS;
  }

  /**
   * Guarda lo que se vio desde la memoria comparándolo con la fila de ahora, como check(): si la
   * dejaron de vigilar (desde el portal o la otra instancia) no se reactiva, y si otro ya guardó
   * ese mismo estado no se avisa dos veces.
   */
  private async applyFresh(id: string, tracking: TrackingResult, now: Date): Promise<'changed' | 'same' | 'gone'> {
    const row = await this.prisma.trackingSubscription.findUnique({ where: { id } });
    if (!row?.active) {
      this.forget(id);
      return 'gone';
    }
    return this.apply(row, tracking, now);
  }

  /** Lo que la base dice ahora de una guía: así la memoria no la rastrea con datos viejos. */
  private remember(sub: TrackingSubscription): void {
    this.checkedInMemory.delete(sub.id);
    if (sub.active) this.remembered.set(sub.id, { sub, next: sub.nextCheckAt.getTime() });
    else this.remembered.delete(sub.id);
  }

  private forget(id: string, opts: { keepWrite?: boolean } = {}): void {
    this.remembered.delete(id);
    this.forgetSubscribed(id);
    if (!opts.keepWrite) this.checkedInMemory.delete(id);
  }

  /** Escribe las fechas de las revisiones sin cambios. Nunca pisa una revisión más nueva. */
  private async writeChecked(): Promise<void> {
    const rows = [...this.checkedInMemory];
    this.checkedInMemory.clear();
    try {
      await this.prisma.$transaction(
        rows.map(([id, d]) =>
          this.prisma.trackingSubscription.updateMany({
            where: { id, active: true, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: d.lastCheckedAt } }] },
            data: d,
          }),
        ),
      );
    } catch (err) {
      for (const [id, d] of rows) if (!this.checkedInMemory.has(id)) this.checkedInMemory.set(id, d);
      throw err;
    }
  }

  private async apply(s: TrackingSubscription, tracking: TrackingResult, now: Date): Promise<'changed' | 'same'> {
    const fp = fingerprint(tracking);
    const changed = fp !== s.fingerprint;
    const expired = now.getTime() - s.createdAt.getTime() > MAX_AGE_MS;
    const data = {
      status: tracking.status,
      fingerprint: fp,
      failures: 0,
      active: !FINAL.has(tracking.status) && !expired,
      lastCheckedAt: now,
      nextCheckAt: nextCheck(tracking.status, now),
    };
    this.checkedInMemory.delete(s.id);
    await this.prisma.trackingSubscription.update({ where: { id: s.id }, data });
    if (this.remembered.has(s.id)) this.remember({ ...s, ...data });
    // Lo recién escrito es lo que vale para repetir la suscripción desde la memoria.
    const key = subscribedKey(s.userId, s.product as Courier, s.orderNumber);
    if (this.subscribed.get(key)?.sub.id === s.id) {
      if (data.active) this.subscribed.set(key, { sub: { ...s, ...data }, at: Date.now() });
      else this.subscribed.delete(key);
    }
    if (changed) {
      await this.webhooks.enqueue(s.userId, 'tracking.updated', eventData(s.product as Courier, tracking, s.status), s.id);
    }
    return changed ? 'changed' : 'same';
  }
}
