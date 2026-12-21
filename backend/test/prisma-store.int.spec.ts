import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import { PrismaService } from '../src/prisma/prisma.service';
import { PrismaApiKeyStore } from '../src/auth/prisma-api-key.store';
import { hashApiKey } from '../src/auth/api-key.hash';
import { QuotaExceededError } from '../src/auth/quota-exceeded.error';
import { FREE_MONTHLY_LIMIT } from '../src/auth/plan-quota';
import { currentPeriod } from '../src/auth/api-key.store';

/**
 * Store de Postgres contra una BD real con las migraciones aplicadas. Solo corre
 * con TEST_DATABASE_URL (nunca la de producción): p. ej. un Postgres en Docker
 * + `prisma migrate deploy`.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('PrismaApiKeyStore (Postgres)', () => {
  const prisma = new PrismaService({ auth: { databaseUrl: url } } as unknown as AppConfig);
  const store = new PrismaApiKeyStore(prisma);
  const tag = `t${Date.now()}`;
  let userId = '';

  beforeAll(async () => {
    const user = await prisma.user.create({ data: { email: `${tag}@test.local` } });
    userId = user.id;
    await prisma.subscription.create({
      data: { userId, product: 'shalom', plan: 'basico', monthlyLimit: 3, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    await prisma.subscription.create({
      data: { userId, product: 'olva', plan: 'basico', monthlyLimit: 5000, expiresAt: new Date(Date.now() - 86_400_000) },
    });
    for (const [raw, product] of [[`${tag}-a`, 'shalom'], [`${tag}-b`, 'all']]) {
      await prisma.apiKey.create({
        data: { keyHash: hashApiKey(raw), prefix: raw.slice(0, 12), name: raw, product, monthlyLimit: 999, userId },
      });
    }
    await prisma.apiKey.create({
      data: { keyHash: hashApiKey(`${tag}-c`), prefix: 'c', name: 'sin dueño', monthlyLimit: 1 },
    });
  });

  afterAll(async () => {
    await prisma.apiKey.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.apiKey.deleteMany({ where: { keyHash: hashApiKey(`${tag}-c`) } });
    await prisma.user.deleteMany({ where: { email: { startsWith: tag } } });
    await prisma.$disconnect();
  });

  it('trae el producto, el dueño y sus planes', async () => {
    const rec = (await store.findByKey(`${tag}-a`))!;
    expect(rec).toMatchObject({ product: 'shalom', userId });
    expect(rec.plans.shalom).toMatchObject({ plan: 'basico', monthlyLimit: 3 });
  });

  it('las keys del cliente comparten la cuota del plan; la última unidad es atómica', async () => {
    const a = (await store.findByKey(`${tag}-a`))!;
    const b = (await store.findByKey(`${tag}-b`))!;
    // 5 llamadas a la vez contra una cuota de 3: pasan exactamente 3.
    const results = await Promise.allSettled([a, b, a, b, a].map((k) => store.consume(k, 1, 'shalom')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(results.filter((r) => r.status === 'rejected' && r.reason instanceof QuotaExceededError)).toHaveLength(2);
    expect(await store.usage(a, 'shalom')).toMatchObject({ used: 3, limit: 3, remaining: 0, plan: 'basico' });
    // El consumo de cada key queda contado aparte (informativo), en memoria hasta el tick.
    await store.flush();
    const perKey = await prisma.usageCounter.findMany({ where: { apiKey: { userId } } });
    expect(perKey.reduce((s, c) => s + c.used, 0)).toBe(3);
  });

  it('refund devuelve al plan y a la key', async () => {
    const a = (await store.findByKey(`${tag}-a`))!;
    await store.refund(a, 1, 'shalom');
    expect((await store.usage(a, 'shalom')).used).toBe(2);
  });

  it('plan vencido = gratis; key sin dueño = su propio límite', async () => {
    const b = (await store.findByKey(`${tag}-b`))!;
    expect(await store.consume(b, 1, 'olva')).toMatchObject({ plan: 'free', limit: FREE_MONTHLY_LIMIT.olva, used: 1 });
    const c = (await store.findByKey(`${tag}-c`))!;
    await store.consume(c, 1, 'olva');
    await expect(store.consume(c, 1, 'olva')).rejects.toBeInstanceOf(QuotaExceededError);
  });

  describe('sin despertar la base en cada request', () => {
    const usedInDb = async (uid: string, product: string) =>
      (await prisma.planUsage.findUnique({ where: { userId_product_period: { userId: uid, product, period: currentPeriod() } } }))?.used ?? 0;

    async function client(name: string, plan?: { monthlyLimit: number }) {
      const u = await prisma.user.create({ data: { email: `${tag}-${name}@test.local` } });
      if (plan) await prisma.subscription.create({ data: { userId: u.id, product: 'sunat', plan: 'basico', monthlyLimit: plan.monthlyLimit } });
      const raw = `${tag}-${name}-key`;
      await prisma.apiKey.create({ data: { keyHash: hashApiKey(raw), prefix: raw.slice(0, 12), name: `${tag}-${name}`, product: 'all', userId: u.id } });
      return { userId: u.id, raw };
    }

    it('lejos del límite cuenta en memoria y lo escribe en el tick', async () => {
      const { userId: uid, raw } = await client('mem', { monthlyLimit: 1000 });
      const s = new PrismaApiKeyStore(prisma);
      const key = (await s.findByKey(raw))!;
      for (let i = 0; i < 5; i++) await s.consume(key, 1, 'sunat');
      await s.refund(key, 1, 'sunat');
      expect(await s.usage(key, 'sunat')).toMatchObject({ used: 4, limit: 1000 });
      expect(await usedInDb(uid, 'sunat')).toBe(0);
      expect(s.pending()).toBeGreaterThan(0);
      await s.flush();
      expect(s.pending()).toBe(0);
      expect(await usedInDb(uid, 'sunat')).toBe(4);
      const perKey = await prisma.usageCounter.findFirst({ where: { apiKeyId: key.id, period: currentPeriod() } });
      expect(perKey?.used).toBe(4);
    });

    it('una key revocada sigue en memoria hasta que el tick relee las keys', async () => {
      const { raw } = await client('revoked');
      const s = new PrismaApiKeyStore(prisma);
      expect(await s.findByKey(raw)).not.toBeNull();
      await prisma.apiKey.update({ where: { keyHash: hashApiKey(raw) }, data: { enabled: false } });
      expect(await s.findByKey(raw)).not.toBeNull();
      await s.refresh();
      expect(await s.findByKey(raw)).toBeNull();
    });

    it('un plan activado después de guardar la key en memoria se ve antes de responder 429', async () => {
      const { userId: uid, raw } = await client('upgrade');
      const s = new PrismaApiKeyStore(prisma);
      const key = (await s.findByKey(raw))!;
      for (let i = 0; i < FREE_MONTHLY_LIMIT.sunat; i++) await s.consume(key, 1, 'sunat');
      // El admin le activa un plan; la key en memoria sigue diciendo "gratis".
      await prisma.subscription.create({ data: { userId: uid, product: 'sunat', plan: 'basico', monthlyLimit: 1000 } });
      expect(await s.consume(key, 1, 'sunat')).toMatchObject({ plan: 'basico', limit: 1000, used: FREE_MONTHLY_LIMIT.sunat + 1 });
      // Y la key en memoria ya trae el plan nuevo.
      expect((await s.findByKey(raw))!.plans.sunat).toMatchObject({ plan: 'basico' });
    });

    it('sin cuota, los reintentos son 429 sin ir a la base hasta el tick; ahí se ve el plan nuevo', async () => {
      const { userId: uid, raw } = await client('retry');
      const s = new PrismaApiKeyStore(prisma);
      s.now = () => Date.parse('2026-12-01T10:07:00Z');
      const key = (await s.findByKey(raw))!;
      for (let i = 0; i < FREE_MONTHLY_LIMIT.sunat; i++) await s.consume(key, 1, 'sunat');
      await expect(s.consume(key, 1, 'sunat')).rejects.toBeInstanceOf(QuotaExceededError);
      expect(await usedInDb(uid, 'sunat')).toBe(FREE_MONTHLY_LIMIT.sunat);
      // El admin le activa un plan. Fuera del tick sigue el 429 de antes, sin preguntarle a la base.
      await prisma.subscription.create({ data: { userId: uid, product: 'sunat', plan: 'basico', monthlyLimit: 1000 } });
      s.now = () => Date.parse('2026-12-01T10:12:00Z');
      await expect(s.consume(key, 1, 'sunat')).rejects.toBeInstanceOf(QuotaExceededError);
      // A la :05 el tick ya terminó con la base: tampoco se le pregunta.
      s.now = () => Date.parse('2026-12-01T11:05:00Z');
      await expect(s.consume(key, 1, 'sunat')).rejects.toBeInstanceOf(QuotaExceededError);
      // El tick relee las keys con la base despierta: el siguiente request ya trae el plan nuevo.
      await s.refresh();
      expect(await s.consume((await s.findByKey(raw))!, 1, 'sunat')).toMatchObject({ plan: 'basico', limit: 1000, used: FREE_MONTHLY_LIMIT.sunat + 1 });
    });

    it('cerca del límite cobra en la base: dos instancias no pasan del límite', async () => {
      const { raw } = await client('two', { monthlyLimit: 15 });
      const s1 = new PrismaApiKeyStore(prisma);
      const s2 = new PrismaApiKeyStore(prisma);
      const k1 = (await s1.findByKey(raw))!;
      const k2 = (await s2.findByKey(raw))!;
      let ok = 0;
      for (let i = 0; i < 20; i++) {
        const [s, k] = i % 2 ? [s1, k1] : [s2, k2];
        await s.consume(k, 1, 'sunat').then(
          () => ok++,
          (e) => expect(e).toBeInstanceOf(QuotaExceededError),
        );
      }
      await Promise.all([s1.flush(), s2.flush()]);
      expect(ok).toBe(15);
    });
  });
});
