import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { TrackingSubscription } from '../../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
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
/** Guías vigiladas a la vez por cuenta y API. */
export const MAX_ACTIVE = { free: 5, paid: 1000 };

const NOT_FOUND: Record<Courier, string> = {
  shalom: 'No se encontró la guía con esa clave en Shalom.',
  olva: 'No se encontró la guía en Olva con ese año de emisión.',
};

/** Estado + último evento: si cambia, hay aviso. */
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
  /** Las guías que el tick de la :00 dejó para el de la :30 (ver planHalfHour). */
  private halfHour: TrackingSubscription[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly shalom: ShalomService,
    private readonly olva: OlvaService,
    private readonly webhooks: WebhooksService,
    @Optional() @Inject(API_KEY_STORE) private readonly keys?: ApiKeyStore,
    @Optional() private readonly secrets?: SecretBox,
  ) {}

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
    const { raw: _raw, ...current } = tracking;
    return { subscription: view(sub), tracking: current, ...(active ? {} : { message: 'La guía ya terminó: no hay cambios que vigilar.' }) };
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
    if (!count) throw new NotFoundException('No estás vigilando esa guía.');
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
   * Para el tick de la :00, con la base despierta: guarda en memoria las guías que vencen hasta
   * `horizon` (las que se revisan cada 30 min), para que el tick de la :30 las rastree sin leer
   * la base. Devuelve cuándo vence la próxima de las demás.
   */
  async planHalfHour(horizon: Date): Promise<Date | null> {
    const [soon, later] = await Promise.all([
      this.prisma.trackingSubscription.findMany({ where: { active: true, nextCheckAt: { lte: horizon } }, orderBy: { nextCheckAt: 'asc' }, take: 500 }),
      this.prisma.trackingSubscription.aggregate({ where: { active: true, nextCheckAt: { gt: horizon } }, _min: { nextCheckAt: true } }),
    ]);
    this.halfHour = soon;
    return later._min.nextCheckAt;
  }

  /**
   * Tick de la :30: rastrea las guías que dejó el de la :00 sin tocar la base. Si una cambió,
   * ahí sí la actualiza y encola el aviso (eso despierta la base, pero hay algo que avisar). Lo
   * que no cambió, falló o ya no aparece lo vuelve a ver el tick de la :00 (en la base siguen
   * vencidas). Una instancia que no corrió el de la :00 no tiene nada que revisar.
   */
  async checkHalfHour(concurrency = 5, now = new Date()): Promise<{ checked: number; changed: number; errors: number }> {
    const subs = this.halfHour;
    this.halfHour = [];
    const stats = { checked: 0, changed: 0, errors: 0 };
    let i = 0;
    const lane = async () => {
      while (i < subs.length) {
        const s = subs[i++];
        try {
          const tracking = await this.current(s);
          if (!tracking) throw new Error('El courier ya no encuentra la guía.');
          stats.checked++;
          if (fingerprint(tracking) !== s.fingerprint && (await this.apply(s, tracking, now)) === 'changed') stats.changed++;
        } catch (err) {
          stats.errors++;
          this.logger.warn(`Guía ${s.product} ${s.id} (turno de la :30): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, subs.length) }, lane));
    return stats;
  }

  /** Guarda el estado nuevo de una guía y encola el aviso si cambió. */
  private async apply(s: TrackingSubscription, tracking: TrackingResult, now: Date): Promise<'changed' | 'same'> {
    const fp = fingerprint(tracking);
    const changed = fp !== s.fingerprint;
    const expired = now.getTime() - s.createdAt.getTime() > MAX_AGE_MS;
    await this.prisma.trackingSubscription.update({
      where: { id: s.id },
      data: {
        status: tracking.status,
        fingerprint: fp,
        failures: 0,
        active: !FINAL.has(tracking.status) && !expired,
        lastCheckedAt: now,
        nextCheckAt: nextCheck(tracking.status, now),
      },
    });
    if (changed) {
      await this.webhooks.enqueue(s.userId, 'tracking.updated', eventData(s.product as Courier, tracking, s.status), s.id);
    }
    return changed ? 'changed' : 'same';
  }
}
