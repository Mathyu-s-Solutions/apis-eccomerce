import { describe, expect, it } from 'vitest';
import { ShalomGuideCache } from '../src/modules/shalom/shalom-guide-cache';
import type { PrismaService } from '../src/prisma/prisma.service';

const HOUR = 3_600_000;

type Row = { keyHash: string; oseId: string; transitTime: string | null; goneAt: Date | null };

/** Una base de mentira con guías conocidas, que anota las consultas. */
function fakeDb(rows: Row[] = [{ keyHash: 'k1', oseId: '900', transitTime: null, goneAt: null }]) {
  const calls: string[] = [];
  const marks: Array<{ keyHash: string; checkedAt: Date }> = [];
  const prisma = {
    enabled: true,
    shalomGuide: {
      findUnique: async ({ where }: { where: { keyHash: string } }) => (calls.push('guide.findUnique'), rows.find((r) => r.keyHash === where.keyHash) ?? null),
      findMany: async (args: { where?: { keyHash: { in: string[] } }; take?: number }) => {
        if (args.where) {
          calls.push(`guide.findMany ${args.where.keyHash.in.join(',')}`);
          return rows.filter((r) => args.where!.keyHash.in.includes(r.keyHash));
        }
        calls.push('guide.findMany todas');
        return rows.slice(0, args.take);
      },
    },
    shalomMissingGuide: {
      findUnique: async ({ where }: { where: { keyHash: string } }) => (calls.push('missing.findUnique'), marks.find((m) => m.keyHash === where.keyHash) ?? null),
      findMany: async () => (calls.push('missing.findMany'), marks),
      deleteMany: async () => (calls.push('missing.deleteMany'), { count: 0 }),
    },
  } as unknown as PrismaService;
  return { prisma, calls, rows, marks };
}

describe('caché de guías de Shalom: el tick la carga entera', () => {
  it('relee en el tick las guías en uso (con lo que cambió otra instancia) y olvida las que nadie consulta', async () => {
    const db = fakeDb();
    const cache = new ShalomGuideCache(db.prisma);
    expect((await cache.find('k1'))?.oseId).toBe('900');
    expect(db.calls).toEqual(['guide.findUnique', 'missing.findUnique']);

    // Otra instancia vio que ya no aparece; el tick lo trae sin que una consulta despierte la base.
    db.rows[0].goneAt = new Date();
    db.calls.length = 0;
    await cache.refresh();
    expect(db.calls).toEqual(['missing.deleteMany', 'guide.findMany todas', 'missing.findMany']);
    db.calls.length = 0;
    expect(cache.peek('k1')?.guide?.goneAt).toBeInstanceOf(Date);
    expect((await cache.find('k1'))?.goneAt).toBeInstanceOf(Date);
    expect(db.calls).toEqual([]);

    // 7 h sin consultarla: el tick la saca de las que estaban en uso, pero la vuelve a cargar de la base.
    db.calls.length = 0;
    await cache.refresh(Date.now() + 7 * HOUR);
    expect(db.calls).toEqual(['missing.deleteMany', 'guide.findMany todas', 'missing.findMany']);
    expect(cache.peek('k1')?.guide?.oseId).toBe('900');
  });

  it('tras el tick, una guía que no estaba en la base no la consulta: va directo a Shalom', async () => {
    const db = fakeDb();
    db.marks.push({ keyHash: 'k2', checkedAt: new Date() });
    const cache = new ShalomGuideCache(db.prisma);
    await cache.refresh();
    db.calls.length = 0;

    expect((await cache.find('k1'))?.oseId).toBe('900'); // cargada por el tick
    expect(await cache.missingSince('k2')).toBeInstanceOf(Date); // su marca también
    expect(await cache.find('nueva')).toBeNull(); // no está en la base
    expect(db.calls).toEqual([]);
  });

  it('sin tick reciente (instancia recién levantada) sigue preguntando a la base', async () => {
    const db = fakeDb();
    const cache = new ShalomGuideCache(db.prisma);
    expect(await cache.find('nueva')).toBeNull();
    expect(db.calls).toEqual(['guide.findUnique', 'missing.findUnique']);
  });

  it('la carga del tick vale ~1 h: pasado eso, una guía nueva vuelve a la base', async () => {
    const db = fakeDb();
    const cache = new ShalomGuideCache(db.prisma);
    await cache.refresh(Date.now() - 2 * HOUR);
    db.calls.length = 0;
    expect(await cache.find('nueva')).toBeNull();
    expect(db.calls).toEqual(['guide.findUnique', 'missing.findUnique']);
  });

  it('si la base tiene más guías que el tope, no da por completa la carga', async () => {
    const many: Row[] = Array.from({ length: 10_000 }, (_, i) => ({ keyHash: `g${i}`, oseId: String(i), transitTime: null, goneAt: null }));
    const db = fakeDb(many);
    const cache = new ShalomGuideCache(db.prisma);
    await cache.refresh();
    db.calls.length = 0;
    expect((await cache.find('g5'))?.oseId).toBe('5');
    expect(await cache.find('fuera-del-tope')).toBeNull();
    expect(db.calls).toEqual(['guide.findUnique', 'missing.findUnique']);
  });

  it('lo cambiado en memoria y aún sin escribir no lo pisa la carga', async () => {
    const db = fakeDb();
    const cache = new ShalomGuideCache(db.prisma);
    await cache.save('k1', { oseId: '901', transitTime: '2 días' });
    await cache.refresh();
    expect(cache.peek('k1')?.guide?.oseId).toBe('901');
  });
});
