import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiKeyRecord } from '../src/auth/api-key.store';
import { ShipmentStatus, type TrackingResult } from '../src/common/courier/tracking.model';
import { TrackingSubscriptionsService } from '../src/modules/webhooks/tracking-subscriptions.service';
import { DeferredWrites } from '../src/prisma/deferred-writes';
import type { PrismaService } from '../src/prisma/prisma.service';

const RECORD: ApiKeyRecord = { id: 'k', prefix: 'k', name: 'k', monthlyLimit: null, enabled: true, product: 'all', userId: 'u1', plans: {} };
const MIN = 60_000;
const at = (hhmm: string) => new Date(`2026-12-21T${hhmm}:00Z`);

const tracking = (rawStatus: string, status = ShipmentStatus.IN_TRANSIT): TrackingResult =>
  ({ status, events: [{ status, rawStatus, at: '2026-12-21 10:00' }] }) as unknown as TrackingResult;

/**
 * Olva respondiendo lo que diga `olvaSays` y una base de mentira con la fila de cada guía, que
 * anota cada consulta: así se ve qué suscripción toca la base y cuál no.
 */
function service(olvaSays: Record<string, string>) {
  const db: string[] = [];
  const rows = new Map<string, any>();
  let seq = 0;
  const keyOf = (w: any) => `${w.userId_product_orderNumber.userId}|${w.userId_product_orderNumber.product}|${w.userId_product_orderNumber.orderNumber}`;
  const prisma = {
    enabled: true,
    trackingSubscription: {
      findUnique: async ({ where }: any) => (db.push('findUnique'), rows.get(keyOf(where)) ?? null),
      count: async () => (db.push('count'), [...rows.values()].filter((r) => r.active).length),
      upsert: async ({ where, create, update }: any) => {
        db.push('upsert');
        const key = keyOf(where);
        const prev = rows.get(key);
        const row = prev ? { ...prev, ...Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined)) } : { id: `s${++seq}`, createdAt: new Date(), ...create };
        rows.set(key, row);
        return row;
      },
      updateMany: async ({ where }: any) => (db.push(`updateMany ${where.id ?? ''}`.trim()), { count: 1 }),
      findMany: async ({ where }: any) => (db.push('findMany'), [...rows.values()].filter((r) => !where?.active || r.active)),
    },
    $transaction: async (ops: unknown[]) => (db.push(`transaction ${ops.length}`), ops),
  } as unknown as PrismaService;
  const olva = { track: async ({ orderNumber }: { orderNumber: string }) => tracking(olvaSays[orderNumber] ?? 'EN TRANSITO') };
  const deferred = new DeferredWrites();
  const subs = new TrackingSubscriptionsService(prisma, {} as never, olva as never, {} as never, undefined, undefined, deferred);
  return { subs, db, rows, deferred };
}

describe('suscribir otra vez la misma guía', () => {
  afterEach(() => vi.useRealTimers());

  it('sin cambios responde lo mismo desde la memoria, y solo la fecha espera a la base', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('14:00'));
    const w = service({});
    const first = await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });
    expect(w.db).toEqual(['findUnique', 'count', 'upsert']);

    // Un cliente que la vuelve a suscribir cada 5 min.
    w.db.length = 0;
    for (const t of ['14:05', '14:10', '14:15']) {
      vi.setSystemTime(at(t));
      const again = await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });
      expect(again.subscription).toMatchObject({ id: first.subscription.id, status: first.subscription.status, active: true, lastCheckedAt: at(t) });
      expect(again.tracking).toEqual(first.tracking);
    }
    expect(w.db).toEqual([]);
    // La fecha de la última revisión se escribe con lo demás que espera.
    expect(w.deferred.pending()).toBe(1);
    await w.deferred.flush();
    expect(w.db).toContain('transaction 1');
  });

  it('si cambió el estado, la clave o pasaron 2 h, va a la base como siempre', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('14:00'));
    const olvaSays: Record<string, string> = {};
    const w = service(olvaSays);
    await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });

    w.db.length = 0;
    olvaSays['111'] = 'EN REPARTO';
    vi.setSystemTime(at('14:05'));
    await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });
    expect(w.db).toEqual(['findUnique', 'upsert']);

    w.db.length = 0;
    vi.setSystemTime(at('14:10'));
    await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '25' });
    expect(w.db).toEqual(['findUnique', 'upsert']);

    w.db.length = 0;
    vi.setSystemTime(new Date(at('14:10').getTime() + 120 * MIN));
    await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '25' });
    expect(w.db).toEqual(['findUnique', 'upsert']);
  });

  it('una guía que dejaron de vigilar no se responde desde la memoria', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('14:00'));
    const w = service({});
    await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });
    await w.subs.unsubscribe(RECORD, 'olva', '111');

    w.db.length = 0;
    vi.setSystemTime(at('14:05'));
    await w.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });
    expect(w.db).toContain('upsert');
  });

  it('tras el tick, una guía que suscribió otra instancia (o hace más de 2 h) se repite sin la base', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('14:00'));
    const first = service({});
    await first.subs.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });

    // Otra instancia con la misma base: no la suscribió ella.
    const other = new TrackingSubscriptionsService((first.subs as any).prisma, {} as never, (first.subs as any).olva, {} as never, undefined, undefined, new DeferredWrites());
    vi.setSystemTime(at('17:01'));
    await other.preloadSubscribed();
    first.db.length = 0;
    vi.setSystemTime(at('17:10'));
    const again = await other.subscribe(RECORD, 'olva', { orderNumber: '111', orderCode: '26' });
    expect(again.subscription).toMatchObject({ active: true, lastCheckedAt: at('17:10') });
    expect(first.db).toEqual([]);
  });
});
