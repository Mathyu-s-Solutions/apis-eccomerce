import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShipmentStatus, type TrackingResult } from '../src/common/courier/tracking.model';
import { fingerprint, TrackingSubscriptionsService } from '../src/modules/webhooks/tracking-subscriptions.service';
import { DeferredWrites } from '../src/prisma/deferred-writes';
import type { PrismaService } from '../src/prisma/prisma.service';

const at = (hhmm: string) => new Date(`2026-11-20T${hhmm}:00Z`);
const MIN = 60_000;

const tracking = (rawStatus: string, status = ShipmentStatus.AT_DESTINATION): TrackingResult =>
  ({ status, events: [{ status, rawStatus, at: '2026-11-20 10:00' }] }) as unknown as TrackingResult;

/** Una guía vigilada de Olva, vista por última vez con `rawStatus`. */
const sub = (id: string, rawStatus: string, next: Date, status = ShipmentStatus.AT_DESTINATION) => ({
  id,
  userId: 'u1',
  product: 'olva',
  orderNumber: id,
  orderCode: '26',
  upstreamRef: null,
  status,
  fingerprint: fingerprint(tracking(rawStatus, status)),
  failures: 0,
  active: true,
  createdAt: at('08:00'),
  lastCheckedAt: null,
  nextCheckAt: next,
});

/**
 * El servicio con la base de mentira (anota cada consulta) y Olva respondiendo lo que diga
 * `olvaSays` (o fallando si dice 'error').
 */
function service(rows: ReturnType<typeof sub>[], olvaSays: Record<string, string>, inDb: Array<ReturnType<typeof sub>> = rows) {
  const db: string[] = [];
  const updates: Array<{ where: unknown; data: unknown }> = [];
  const prisma = {
    enabled: true,
    trackingSubscription: {
      findMany: async () => (db.push('findMany'), rows),
      findUnique: async ({ where }: { where: { id: string } }) => (db.push(`findUnique ${where.id}`), inDb.find((r) => r.id === where.id) ?? null),
      aggregate: async () => (db.push('aggregate'), { _min: { nextCheckAt: null } }),
      update: async ({ where }: { where: { id: string } }) => (db.push(`update ${where.id}`), {}),
      updateMany: (args: { where: unknown; data: unknown }) => (updates.push(args), { count: 1 }),
    },
    $transaction: async (ops: unknown[]) => (db.push(`transaction ${ops.length}`), ops),
  } as unknown as PrismaService;
  const olva = {
    track: async ({ orderNumber }: { orderNumber: string }) => {
      if (olvaSays[orderNumber] === 'error') throw new Error('Olva no responde');
      return tracking(olvaSays[orderNumber] ?? 'EN AGENCIA');
    },
  };
  const enqueued: string[] = [];
  const webhooks = { enqueue: async (_u: string, _e: string, _d: unknown, subId: string) => void enqueued.push(subId) };
  const deferred = new DeferredWrites();
  const subs = new TrackingSubscriptionsService(prisma, {} as never, olva as never, webhooks as never, undefined, undefined, deferred);
  return { subs, db, updates, enqueued, deferred };
}

describe('guías rastreadas desde la memoria', () => {
  afterEach(() => vi.useRealTimers());

  it('el turno de la :30 rastrea las que vencen; solo la que cambió toca la base', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:00'));
    const w = service([sub('igual', 'EN AGENCIA', at('10:30')), sub('cambia', 'EN AGENCIA', at('10:30')), sub('despues', 'EN AGENCIA', at('11:00'))], {
      cambia: 'EN REPARTO',
    });
    await w.subs.planAhead(at('11:31'));
    w.db.length = 0;

    vi.setSystemTime(at('10:30'));
    expect(await w.subs.checkRemembered(at('10:32'))).toEqual({ checked: 2, changed: 1, errors: 0 });
    // Antes de guardar relee la fila, como el rastreo con la base.
    expect(w.db).toEqual(['findUnique cambia', 'update cambia']);
    expect(w.enqueued).toEqual(['cambia']);
    // La que no cambió espera para escribir su fecha.
    expect(w.deferred.pending()).toBe(1);
  });

  it('una guía de cada 30 min sigue en memoria y se vuelve a rastrear en el turno siguiente', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:00'));
    const w = service([sub('g1', 'EN AGENCIA', at('10:30'))], {});
    await w.subs.planAhead(at('11:31'));

    vi.setSystemTime(at('10:30'));
    expect((await w.subs.checkRemembered(at('10:32'), { now: at('10:30') })).checked).toBe(1);
    // A la :00 siguiente (con lo que adelanta) vuelve a tocarle: vence a las 11:00.
    vi.setSystemTime(at('11:00'));
    expect((await w.subs.checkRemembered(at('11:31'), { now: at('11:00') })).checked).toBe(1);
    // Recién rastreada: no se repite en el mismo turno.
    expect((await w.subs.checkRemembered(at('11:02'), { now: at('11:00') })).checked).toBe(0);
  });

  it('con `defer` no toca la base hasta settleRemembered, que guarda y avisa', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:02'));
    const w = service([sub('cambia', 'EN AGENCIA', at('11:00')), sub('igual', 'EN AGENCIA', at('11:00'))], { cambia: 'EN REPARTO' });
    await w.subs.planAhead(at('12:31'));
    w.db.length = 0;

    vi.setSystemTime(at('11:00'));
    expect(await w.subs.checkRemembered(at('11:31'), { defer: true, now: at('11:00') })).toEqual({ checked: 2, changed: 1, errors: 0 });
    expect(w.db).toEqual([]);
    expect(w.enqueued).toEqual([]);

    expect(await w.subs.settleRemembered()).toEqual({ changed: 1, errors: 0 });
    expect(w.db).toEqual(['findUnique cambia', 'update cambia']);
    expect(w.enqueued).toEqual(['cambia']);
    // Ya guardada: no se repite.
    expect(await w.subs.settleRemembered()).toEqual({ changed: 0, errors: 0 });
  });

  it('la que falla sale de la memoria (la revisa pollDue, que cuenta los fallos)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:00'));
    const w = service([sub('rota', 'EN AGENCIA', at('10:30'))], { rota: 'error' });
    await w.subs.planAhead(at('11:31'));

    vi.setSystemTime(at('10:30'));
    expect(await w.subs.checkRemembered(at('10:32'))).toEqual({ checked: 0, changed: 0, errors: 1 });
    vi.setSystemTime(at('11:00'));
    expect((await w.subs.checkRemembered(at('11:31'))).errors).toBe(0);
  });

  it('las fechas de las revisiones sin cambios se escriben con lo demás, sin pisar una más nueva', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:00'));
    const w = service([sub('a', 'EN AGENCIA', at('10:30')), sub('b', 'EN AGENCIA', at('10:30'))], {});
    await w.subs.planAhead(at('11:31'));
    vi.setSystemTime(at('10:30'));
    await w.subs.checkRemembered(at('10:32'), { now: at('10:30') });
    w.db.length = 0;

    await w.deferred.flush();
    expect(w.db).toEqual(['transaction 2']);
    expect(w.updates).toEqual([
      {
        where: { id: 'a', active: true, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: at('10:30') } }] },
        data: { lastCheckedAt: at('10:30'), nextCheckAt: new Date(at('10:30').getTime() + 30 * MIN) },
      },
      expect.objectContaining({ where: expect.objectContaining({ id: 'b' }) }),
    ]);
    expect(w.deferred.pending()).toBe(0);
  });

  it('sin memoria reciente de esta instancia (el tick lo corrió la otra) no rastrea desde ella', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('08:00'));
    const w = service([sub('vieja', 'EN AGENCIA', at('08:30'))], { vieja: 'EN REPARTO' });
    expect(w.subs.planned).toBe(false);
    await w.subs.planAhead(at('09:31'));
    expect(w.subs.planned).toBe(true);

    vi.setSystemTime(at('10:30'));
    expect(w.subs.planned).toBe(false);
    expect(await w.subs.checkRemembered(at('10:32'))).toEqual({ checked: 0, changed: 0, errors: 0 });
    expect(w.enqueued).toEqual([]);
  });

  it('si la dejaron de vigilar mientras tanto (portal, otra instancia), no la reactiva ni avisa', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:00'));
    const g = sub('quitada', 'EN AGENCIA', at('10:30'));
    const w = service([g], { quitada: 'EN REPARTO' }, [{ ...g, active: false }]);
    await w.subs.planAhead(at('11:31'));
    w.db.length = 0;

    vi.setSystemTime(at('10:30'));
    expect(await w.subs.checkRemembered(at('10:32'))).toEqual({ checked: 1, changed: 0, errors: 0 });
    expect(w.db).toEqual(['findUnique quitada']);
    expect(w.enqueued).toEqual([]);
    // Y sale de la memoria.
    vi.setSystemTime(at('11:00'));
    expect((await w.subs.checkRemembered(at('11:31'))).checked).toBe(0);
  });
});
