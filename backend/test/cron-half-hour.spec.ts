import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import { CronController } from '../src/modules/webhooks/cron.controller';
import { DeferredWrites } from '../src/prisma/deferred-writes';
import type { PrismaService } from '../src/prisma/prisma.service';

const at = (iso: string) => new Date(`2026-12-21T${iso}:00Z`);

/** El worker con todo de mentira: anota qué se llamó. `changed`: guías que cambian a la :30. */
function worker(nextDue: Date | null = null, changed = 0) {
  const calls: string[] = [];
  const log = (name: string, value: unknown = {}) => async (...args: unknown[]) => {
    calls.push(name);
    if (name === 'subs.pollDue') polled.push(args);
    return value;
  };
  const polled: unknown[][] = [];
  const deferred = new DeferredWrites();
  vi.spyOn(deferred, 'flush').mockImplementation(async () => void calls.push('deferred.flush'));
  const aggregate = (field: string) => async () => (calls.push('prisma.aggregate'), { _min: { [field]: nextDue } });
  const prisma = {
    enabled: true,
    webhookDelivery: { aggregate: aggregate('nextAttemptAt') },
    sunatDocument: { aggregate: aggregate('nextCheckAt') },
  } as unknown as PrismaService;
  const subs = {
    pollDue: log('subs.pollDue'),
    planHalfHour: async () => (calls.push('subs.planHalfHour'), nextDue),
    checkHalfHour: async () => (calls.push('subs.checkHalfHour'), { checked: 15, changed, errors: 0 }),
  };
  const statusModes: unknown[] = [];
  const cron = new CronController(
    { cron: { secret: 'secreto' } } as unknown as AppConfig,
    subs as never,
    { dispatchDue: log('webhooks.dispatchDue') } as never,
    { pollDue: log('sunat.pollDue') } as never,
    { runDue: log('notifications.runDue') } as never,
    { runChecks: async (opts?: unknown) => (statusModes.push(opts ?? {}), calls.push('status.runChecks'), {}) } as never,
    { prune: log('requestLog.prune', 0) } as never,
    deferred,
    { check: log('neon.check', null) } as never,
    { keepAliveSessions: log('pro.keepAliveSessions'), keepAliveCached: log('pro.keepAliveCached') } as never,
    { checkProxies: log('shalom.checkProxies', null), warmupTracking: log('shalom.warmupTracking') } as never,
    prisma,
  );
  return { cron, calls, polled, statusModes, deferred };
}

describe('tick: solo el de la :00 usa la base', () => {
  afterEach(() => vi.useRealTimers());

  it('a la :30, sin nada que venza, rastrea desde la memoria y no toca la base', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:30'));
    const w = worker();
    const r = await w.cron.tick('secreto');
    expect(r).toMatchObject({ halfHour: true, usedDb: false, tracking: { checked: 15, changed: 0 } });
    expect(w.calls.filter((c) => c.startsWith('subs.') || c.startsWith('webhooks.') || c.startsWith('sunat.') || c.startsWith('prisma.') || c.startsWith('deferred.'))).toEqual(['subs.checkHalfHour']);
    expect(w.calls).toEqual(expect.arrayContaining(['shalom.checkProxies', 'shalom.warmupTracking', 'pro.keepAliveCached', 'status.runChecks']));
    expect(w.calls).not.toContain('pro.keepAliveSessions');
    expect(w.statusModes).toEqual([{ light: true }]);
  });

  it('a la :00 hace todo, adelanta las guías que vencerían antes de la :30 y anota lo próximo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('11:00'));
    const w = worker(at('11:30'));
    await w.cron.tick('secreto');
    expect(w.calls).toEqual(expect.arrayContaining(['deferred.flush', 'subs.pollDue', 'webhooks.dispatchDue', 'sunat.pollDue', 'notifications.runDue', 'pro.keepAliveSessions', 'subs.planHalfHour', 'prisma.aggregate']));
    const [, , now, dueBy] = w.polled[0] as [number, number, Date, Date];
    expect(dueBy.getTime() - now.getTime()).toBe(31 * 60_000);
    // Vence algo que no está en memoria (p. ej. un webhook por reintentar): ese turno usa la base.
    vi.setSystemTime(at('11:30'));
    w.calls.length = 0;
    expect(await w.cron.tick('secreto')).toMatchObject({ halfHour: true, usedDb: true });
    expect(w.calls).toEqual(expect.arrayContaining(['deferred.flush', 'subs.pollDue', 'webhooks.dispatchDue', 'sunat.pollDue']));
    expect(w.statusModes.at(-1)).toEqual({ light: false });
  });

  it('a la :30 no trabaja con la base si lo próximo vence después', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('11:00'));
    const w = worker(at('12:00'));
    await w.cron.tick('secreto');
    vi.setSystemTime(at('11:30'));
    w.calls.length = 0;
    expect(await w.cron.tick('secreto')).toMatchObject({ usedDb: false });
    expect(w.calls).not.toContain('subs.pollDue');
  });

  it('si una guía cambió a la :30, manda los avisos al toque', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('10:30'));
    const w = worker(null, 1);
    await w.cron.tick('secreto');
    expect(w.calls).toEqual(expect.arrayContaining(['subs.checkHalfHour', 'webhooks.dispatchDue']));
    expect(w.calls).not.toContain('subs.pollDue');
  });
});
