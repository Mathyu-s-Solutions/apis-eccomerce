import { describe, expect, it } from 'vitest';
import { hashApiKey } from '../src/auth/api-key.hash';
import { PrismaApiKeyStore } from '../src/auth/prisma-api-key.store';
import type { PrismaService } from '../src/prisma/prisma.service';

const row = (raw: string, id: string) => ({
  id,
  keyHash: hashApiKey(raw),
  prefix: raw.slice(0, 12),
  name: id,
  monthlyLimit: null,
  enabled: true,
  product: 'all',
  userId: `u-${id}`,
  user: { subscriptions: [] },
});

/** Una base de mentira con dos keys activas, que anota cada consulta. */
function fakeDb() {
  const calls: string[] = [];
  const rows = [row('sk_live_cliente_uno', 'k1'), row('sk_live_cliente_dos', 'k2')];
  const usage: Array<{ userId: string; product: string; used: number }> = [];
  const db = {
    enabled: true,
    apiKey: {
      findUnique: async ({ where }: any) => (calls.push('findUnique'), rows.find((r) => r.keyHash === where.keyHash) ?? null),
      findMany: async ({ where }: any) => {
        calls.push('findMany');
        if (where.keyHash?.in) return rows.filter((r) => where.keyHash.in.includes(r.keyHash));
        return rows.filter((r) => r.enabled && !(where.keyHash?.notIn ?? []).includes(r.keyHash));
      },
    },
    // Lo consumido este mes: el cliente dos ya usó 7 de su plan.
    planUsage: {
      findUnique: async () => (calls.push('planUsage.findUnique'), null),
      findMany: async () => (calls.push('planUsage.findMany'), usage),
    },
    usageCounter: {
      findUnique: async () => (calls.push('usageCounter.findUnique'), null),
      findMany: async () => (calls.push('usageCounter.findMany'), []),
    },
  };
  return { prisma: db as unknown as PrismaService, calls, usage };
}

describe('keys activas en memoria desde el tick', () => {
  it('tras el refresh del tick, el primer request de cada cliente no lee su key de la base', async () => {
    const db = fakeDb();
    const s = new PrismaApiKeyStore(db.prisma);
    // Esta instancia solo había visto la del cliente uno.
    expect(await s.findByKey('sk_live_cliente_uno')).toMatchObject({ id: 'k1' });
    await s.refresh();

    db.calls.length = 0;
    expect(await s.findByKey('sk_live_cliente_dos')).toMatchObject({ id: 'k2' });
    expect(await s.findByKey('sk_live_cliente_uno')).toMatchObject({ id: 'k1' });
    expect(db.calls).toEqual([]);
  });

  it('una key que no existe sigue preguntándole a la base', async () => {
    const db = fakeDb();
    const s = new PrismaApiKeyStore(db.prisma);
    await s.refresh();
    db.calls.length = 0;
    expect(await s.findByKey('sk_live_no_existe')).toBeNull();
    expect(db.calls).toEqual(['findUnique']);
  });

  it('tras el tick, el primer request de un cliente tampoco lee cuánto consumió: lo trae la carga del tick', async () => {
    const db = fakeDb();
    db.usage.push({ userId: 'u-k2', product: 'shalom', used: 7 });
    const s = new PrismaApiKeyStore(db.prisma);
    await s.refresh();
    db.calls.length = 0;
    const key = (await s.findByKey('sk_live_cliente_dos'))!;
    expect((await s.usage(key, 'shalom')).used).toBe(7);
    expect((await s.usage(key, 'olva')).used).toBe(0); // sin fila este mes: no consumió nada
    expect(db.calls).toEqual([]);
  });

  it('sin carga reciente del tick, el consumo se lee de la base como antes', async () => {
    const db = fakeDb();
    const s = new PrismaApiKeyStore(db.prisma);
    const key = (await s.findByKey('sk_live_cliente_dos'))!;
    db.calls.length = 0;
    await s.usage(key, 'shalom');
    expect(db.calls.some((c) => c.endsWith('findUnique'))).toBe(true);
  });
});
