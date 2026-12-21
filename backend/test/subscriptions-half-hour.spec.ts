import { describe, expect, it } from 'vitest';
import { ShipmentStatus, type TrackingResult } from '../src/common/courier/tracking.model';
import { fingerprint, TrackingSubscriptionsService } from '../src/modules/webhooks/tracking-subscriptions.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const tracking = (rawStatus: string): TrackingResult =>
  ({ status: ShipmentStatus.AT_DESTINATION, events: [{ status: ShipmentStatus.AT_DESTINATION, rawStatus, at: '2026-12-20 10:00' }] }) as unknown as TrackingResult;

describe('guías de cada 30 min en el tick de la :30', () => {
  it('las rastrea desde la memoria y solo toca la base para la que cambió', async () => {
    const db: string[] = [];
    const sub = (id: string, rawStatus: string) => ({
      id,
      userId: 'u1',
      product: 'olva',
      orderNumber: id,
      orderCode: '26',
      status: ShipmentStatus.AT_DESTINATION,
      fingerprint: fingerprint(tracking(rawStatus)),
      failures: 0,
      active: true,
      createdAt: new Date(),
    });
    const later = new Date('2026-12-21T12:00:05Z');
    const prisma = {
      trackingSubscription: {
        findMany: async () => (db.push('findMany'), [sub('igual', 'EN AGENCIA'), sub('cambia', 'EN AGENCIA')]),
        aggregate: async () => (db.push('aggregate'), { _min: { nextCheckAt: later } }),
        update: async ({ where }: { where: { id: string } }) => (db.push(`update ${where.id}`), {}),
      },
    } as unknown as PrismaService;
    const olva = { track: async ({ orderNumber }: { orderNumber: string }) => tracking(orderNumber === 'cambia' ? 'EN REPARTO' : 'EN AGENCIA') };
    const enqueued: string[] = [];
    const webhooks = { enqueue: async (_u: string, _e: string, _d: unknown, subId: string) => void enqueued.push(subId) };
    const subs = new TrackingSubscriptionsService(prisma, {} as never, olva as never, webhooks as never);

    // Tick de la :00 (base despierta): deja en memoria las que vencen antes de la :30.
    expect(await subs.planHalfHour(new Date())).toEqual(later);
    db.length = 0;

    // Tick de la :30: rastrea las dos; solo la que cambió va a la base y avisa.
    expect(await subs.checkHalfHour()).toEqual({ checked: 2, changed: 1, errors: 0 });
    expect(db).toEqual(['update cambia']);
    expect(enqueued).toEqual(['cambia']);

    // La lista se usa una vez: el próximo tick de la :00 vuelve a armarla.
    expect(await subs.checkHalfHour()).toEqual({ checked: 0, changed: 0, errors: 0 });
  });
});
