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
  };
  return { prisma: db as unknown as PrismaService, calls };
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
});
