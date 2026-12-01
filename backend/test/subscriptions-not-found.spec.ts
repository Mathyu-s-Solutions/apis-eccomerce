import { NotFoundException } from '@nestjs/common';
import { UpstreamError } from '../src/common/errors/upstream.error';
import { describe, expect, it } from 'vitest';
import type { ApiKeyRecord } from '../src/auth/api-key.store';
import type { AppConfig } from '../src/config/configuration';
import { guideKey, ShalomGuideCache } from '../src/modules/shalom/shalom-guide-cache';
import { GONE_TTL_MS, MISSING_TTL_MS, ShalomService } from '../src/modules/shalom/shalom.service';
import { TrackingSubscriptionsService } from '../src/modules/webhooks/tracking-subscriptions.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const RECORD: ApiKeyRecord = { id: 'k', prefix: 'k', name: 'k', monthlyLimit: null, enabled: true, product: 'all', userId: 'u1', plans: {} };

/** Una base que falla si se la toca: el 404 tiene que salir de memoria. */
const noDb = new Proxy({ enabled: true } as Record<string, unknown>, {
  get(target, prop) {
    if (prop in target) return target[prop as string];
    if (prop === 'then' || typeof prop === 'symbol') return undefined;
    throw new Error(`no debía tocar la base (prisma.${String(prop)})`);
  },
}) as unknown as PrismaService;

function shalomWith(guides: ShalomGuideCache): ShalomService {
  return new ShalomService({} as never, {} as never, { shalom: { captcha: { poolSize: 1 } } } as unknown as AppConfig, guides);
}

describe('guías que Shalom acaba de decir que no están', () => {
  it('una suscripción a una guía que Shalom nunca encontró responde 404 sin despertar la base', async () => {
    const guides = new ShalomGuideCache(noDb);
    guides.markMissing(await guideKey('12345678', 'AB12'));
    const subs = new TrackingSubscriptionsService(noDb, shalomWith(guides), {} as never, {} as never);
    await expect(subs.subscribe(RECORD, 'shalom', { orderNumber: '12345678', orderCode: 'ab12' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('si Shalom falla (caído, limitando), la suscripción responde el error sin despertar la base', async () => {
    const down = new UpstreamError('shalom', 'Shalom no está permitiendo rastrear guías en este momento.', { status: 503 });
    const shalom = { knownNotFound: async () => false, trackGuide: async () => Promise.reject(down) } as unknown as ShalomService;
    const subs = new TrackingSubscriptionsService(noDb, shalom, {} as never, {} as never);
    await expect(subs.subscribe(RECORD, 'shalom', { orderNumber: '12345678', orderCode: 'AB12' })).rejects.toBe(down);
  });

  it('knownNotFound: solo lo que se sabe en memoria y mientras dura la marca', async () => {
    const guides = new ShalomGuideCache(noDb);
    const shalom = shalomWith(guides);
    const missing = { orderNumber: '11111111', orderCode: 'AA11' };
    const gone = { orderNumber: '22222222', orderCode: 'BB22' };
    const unknown = { orderNumber: '33333333', orderCode: 'CC33' };
    guides.markMissing(await guideKey(missing.orderNumber, missing.orderCode));
    const goneKey = await guideKey(gone.orderNumber, gone.orderCode);
    await guides.save(goneKey, { oseId: '900', transitTime: null });
    expect(await shalom.knownNotFound(gone)).toBe(false);
    guides.markGone(goneKey);
    const now = Date.now();
    expect(await shalom.knownNotFound(missing, now)).toBe(true);
    expect(await shalom.knownNotFound(gone, now)).toBe(true);
    expect(await shalom.knownNotFound(unknown, now)).toBe(false);
    expect(await shalom.knownNotFound(missing, now + MISSING_TTL_MS + 1000)).toBe(false);
    expect(await shalom.knownNotFound(gone, now + GONE_TTL_MS + 1000)).toBe(false);
  });
});
