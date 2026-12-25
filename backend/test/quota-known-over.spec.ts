import { describe, expect, it } from 'vitest';
import { hashApiKey } from '../src/auth/api-key.hash';
import { OVER_MAX_AGE_MS, PrismaApiKeyStore } from '../src/auth/prisma-api-key.store';
import { QuotaExceededError } from '../src/auth/quota-exceeded.error';
import { FREE_MONTHLY_LIMIT } from '../src/auth/plan-quota';
import type { PrismaService } from '../src/prisma/prisma.service';

const RAW = 'sk_live_cliente_sin_cuota';
const at = (hhmm: string) => Date.parse(`2026-12-20T${hhmm}:00Z`);
const PAST = new Date(Date.parse('2026-12-20T05:40:50Z'));
const FUTURE = new Date(Date.parse('2027-01-20T05:40:50Z'));

type Plan = { product: string; plan: string; monthlyLimit: number | null; expiresAt: Date | null };

/**
 * Una base de mentira que anota cada consulta: plan_usage de un cliente (`used`) y su key, con
 * los planes que se le pongan. El cobro exacto hace lo mismo que la sentencia atómica real.
 */
function fakeDb(start: { used: number; plans: Plan[] }) {
  const calls: string[] = [];
  let used = start.used;
  let plans = start.plans;
  const row = () => ({
    id: 'k1',
    keyHash: hashApiKey(RAW),
    prefix: RAW.slice(0, 12),
    name: 'producción',
    monthlyLimit: null,
    enabled: true,
    product: 'all',
    userId: 'u1',
    user: { subscriptions: plans },
  });
  const db = {
    enabled: true,
    apiKey: {
      findUnique: async () => (calls.push('apiKey.findUnique'), row()),
      findMany: async () => (calls.push('apiKey.findMany'), [row()]),
    },
    planUsage: {
      findUnique: async () => (calls.push('planUsage.findUnique'), { used }),
      findMany: async () => (calls.push('planUsage.findMany'), [{ userId: 'u1', product: 'shalom', used }]),
    },
    usageCounter: {
      findMany: async () => (calls.push('usageCounter.findMany'), []),
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push('$queryRaw');
      // Cobro exacto: (user_id, product, period, units) WHERE units <= limit … RETURNING used.
      if (strings.join('?').includes('EXCLUDED')) {
        const units = Number(values[3]);
        const limit = values[4] as number | null;
        if (limit !== null && used + units > limit) return [];
        used += units;
        return [{ used }];
      }
      // Lo pendiente de esta instancia: GREATEST(used + delta, 0).
      used = Math.max(used + Number(values[3]), 0);
      return [{ used }];
    },
    $executeRaw: async () => (calls.push('$executeRaw'), 1),
  };
  return {
    prisma: db as unknown as PrismaService,
    calls,
    setPlans: (p: Plan[]) => (plans = p),
    used: () => used,
  };
}

/** El 429 que recibe el cliente: lo que tiene que seguir viendo igual. */
async function rejection(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(QuotaExceededError);
  return (err as QuotaExceededError).getResponse();
}

describe('cuota agotada: los reintentos no despiertan la base', () => {
  // Como Diego el 20-dic: su plan sin límite venció y ya gastó mucho más que la cuota gratis.
  const expired: Plan[] = [{ product: 'shalom', plan: 'plataforma', monthlyLimit: null, expiresAt: PAST }];

  it('después del 429 de la base, los reintentos fuera del tick son el mismo 429 sin consultarla', async () => {
    const db = fakeDb({ used: 9031, plans: expired });
    const s = new PrismaApiKeyStore(db.prisma);
    s.now = () => at('10:07');
    const key = (await s.findByKey(RAW))!;

    const first = await rejection(s.consume(key, 1, 'shalom'));
    expect(first).toMatchObject({ statusCode: 429, message: `Cuota mensual agotada (${FREE_MONTHLY_LIMIT.shalom}).` });
    expect(db.calls).toContain('$queryRaw');

    db.calls.length = 0;
    for (const t of ['10:12', '10:17', '10:22', '10:27', '10:32', '10:57', '11:00', '11:01', '11:02', '11:05', '11:07']) {
      s.now = () => at(t);
      expect(await rejection(s.consume(key, 1, 'shalom'))).toEqual(first);
    }
    // Ni en punto (el tick rastrea sin la base) ni a la :05 (el tick ya terminó con ella): un
    // cliente que reintenta cada 5 min en punto caía a la :05 y la tenía despierta 3 min más.
    expect(db.calls).toEqual([]);
    // Nada se cobró.
    expect(db.used()).toBe(9031);
  });

  it('el tick relee el contador y renueva el "sin cuota": pasadas 2 h los reintentos siguen sin despertar la base', async () => {
    const db = fakeDb({ used: 9031, plans: expired });
    const s = new PrismaApiKeyStore(db.prisma);
    s.now = () => at('10:07');
    const key = (await s.findByKey(RAW))!;
    const first = await rejection(s.consume(key, 1, 'shalom'));

    // Ticks de las 11 y las 12, con la base despierta.
    for (const t of ['11:01', '12:01']) {
      s.now = () => at(t);
      await s.refresh();
    }
    expect(db.calls).toContain('planUsage.findMany');

    db.calls.length = 0;
    for (const t of ['12:05', '12:10', '12:35', '13:05']) {
      s.now = () => at(t);
      expect(await rejection(s.consume((await s.findByKey(RAW))!, 1, 'shalom'))).toEqual(first);
    }
    expect(db.calls).toEqual([]);
  });

  it('un plan renovado se ve cuando el tick relee las keys', async () => {
    const db = fakeDb({ used: 9031, plans: expired });
    const s = new PrismaApiKeyStore(db.prisma);
    s.now = () => at('10:07');
    await rejection(s.consume((await s.findByKey(RAW))!, 1, 'shalom'));

    db.setPlans([{ product: 'shalom', plan: 'plataforma', monthlyLimit: null, expiresAt: FUTURE }]);
    await s.refresh();
    s.now = () => at('10:37');
    expect(await s.consume((await s.findByKey(RAW))!, 1, 'shalom')).toMatchObject({ plan: 'plataforma', limit: null });
  });

  it('un cobro más chico que todavía cabe sí va a la base', async () => {
    const db = fakeDb({ used: FREE_MONTHLY_LIMIT.shalom - 1, plans: [] });
    const s = new PrismaApiKeyStore(db.prisma);
    s.now = () => at('10:07');
    const key = (await s.findByKey(RAW))!;
    await rejection(s.consume(key, 2, 'shalom'));
    expect(await s.consume(key, 1, 'shalom')).toMatchObject({ used: FREE_MONTHLY_LIMIT.shalom, remaining: 0 });
    await rejection(s.consume(key, 1, 'shalom'));
    db.calls.length = 0;
    await rejection(s.consume(key, 1, 'shalom'));
    expect(db.calls).toEqual([]);
  });

  it('pasado OVER_MAX_AGE_MS se pregunta de nuevo aunque sea fuera del tick', async () => {
    const db = fakeDb({ used: 9031, plans: expired });
    const s = new PrismaApiKeyStore(db.prisma);
    s.now = () => at('10:07');
    const key = (await s.findByKey(RAW))!;
    await rejection(s.consume(key, 1, 'shalom'));
    db.calls.length = 0;
    s.now = () => at('10:07') + OVER_MAX_AGE_MS + 60_000;
    await rejection(s.consume(key, 1, 'shalom'));
    expect(db.calls).toContain('$queryRaw');
  });
});
