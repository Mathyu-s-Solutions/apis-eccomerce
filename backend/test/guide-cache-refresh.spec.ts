import { describe, expect, it } from 'vitest';
import { ShalomGuideCache } from '../src/modules/shalom/shalom-guide-cache';
import type { PrismaService } from '../src/prisma/prisma.service';

const HOUR = 3_600_000;

/** Una base de mentira con una guía conocida, que anota las consultas. */
function fakeDb() {
  const calls: string[] = [];
  const guide = { keyHash: 'k1', oseId: '900', transitTime: null, goneAt: null as Date | null };
  const prisma = {
    enabled: true,
    shalomGuide: {
      findUnique: async () => (calls.push('guide.findUnique'), guide),
      findMany: async ({ where }: { where: { keyHash: { in: string[] } } }) => (calls.push(`guide.findMany ${where.keyHash.in.join(',')}`), where.keyHash.in.includes('k1') ? [guide] : []),
    },
    shalomMissingGuide: {
      findUnique: async () => (calls.push('missing.findUnique'), null),
      findMany: async () => (calls.push('missing.findMany'), []),
      deleteMany: async () => (calls.push('missing.deleteMany'), { count: 0 }),
    },
  } as unknown as PrismaService;
  return { prisma, calls, guide };
}

describe('caché de guías de Shalom: el tick relee lo que se sigue consultando', () => {
  it('relee en el tick las guías en uso (con lo que cambió otra instancia) y olvida las que nadie consulta', async () => {
    const db = fakeDb();
    const cache = new ShalomGuideCache(db.prisma);
    expect((await cache.find('k1'))?.oseId).toBe('900');
    expect(db.calls).toEqual(['guide.findUnique', 'missing.findUnique']);

    // Otra instancia vio que ya no aparece; el tick lo trae sin que una consulta despierte la base.
    db.guide.goneAt = new Date();
    db.calls.length = 0;
    await cache.refresh();
    expect(db.calls).toEqual(['missing.deleteMany', 'guide.findMany k1', 'missing.findMany']);
    db.calls.length = 0;
    expect(cache.peek('k1')?.guide?.goneAt).toBeInstanceOf(Date);
    expect((await cache.find('k1'))?.goneAt).toBeInstanceOf(Date);
    expect(db.calls).toEqual([]);

    // 7 h sin consultarla: el tick la olvida en vez de releerla.
    await cache.refresh(Date.now() + 7 * HOUR);
    expect(cache.peek('k1')).toBeUndefined();
  });
});
