import { afterAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import { PrismaService } from '../src/prisma/prisma.service';
import { guideKey, ShalomGuideCache } from '../src/modules/shalom/shalom-guide-cache';

/**
 * Las marcas de guías de Shalom contra un Postgres real (TEST_DATABASE_URL, nunca la de
 * producción). Se juntan en memoria y se escriben en el tick (flush): aquí se ve que llegan,
 * leyéndolas con otra instancia (que no tiene nada en memoria).
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('caché de guías de Shalom (Postgres)', () => {
  const prisma = new PrismaService({ auth: { databaseUrl: url } } as unknown as AppConfig);
  const cache = new ShalomGuideCache(prisma);
  const other = () => new ShalomGuideCache(prisma);
  const tag = String(Date.now()).slice(-6);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('una guía encontrada que deja de aparecer se marca gone_at; al reaparecer se desmarca', async () => {
    const key = await guideKey(`77${tag}`, 'AB12');
    await cache.save(key, { oseId: `9${tag}`, transitTime: null });
    cache.markGone(key);
    expect((await cache.find(key))?.goneAt).toBeInstanceOf(Date);
    // Todavía solo en memoria.
    expect(await other().find(key)).toBeNull();
    await cache.flush();
    expect((await other().find(key))?.goneAt).toBeInstanceOf(Date);
    cache.touch(key);
    await cache.flush();
    expect((await other().find(key))?.goneAt).toBeNull();
  });

  it('una guía que nunca apareció se marca aparte; al encontrarla se borra la marca', async () => {
    const key = await guideKey(`78${tag}`, 'CD34');
    expect(await cache.missingSince(key)).toBeNull();
    cache.markMissing(key);
    expect(await cache.missingSince(key)).toBeInstanceOf(Date);
    await cache.flush();
    expect(await other().missingSince(key)).toBeInstanceOf(Date);
    await cache.save(key, { oseId: `8${tag}`, transitTime: '24 horas' });
    await cache.flush();
    const fresh = other();
    expect(await fresh.missingSince(key)).toBeNull();
    expect(await fresh.find(key)).toMatchObject({ oseId: `8${tag}`, goneAt: null });
  });

  it('lo que sabe en memoria se consulta sin ir a la base (peek); lo que no, no', async () => {
    const key = await guideKey(`81${tag}`, 'IJ90');
    const fresh = other();
    expect(fresh.peek(key)).toBeUndefined();
    fresh.markMissing(key);
    expect(fresh.peek(key)?.missingAt).toBeInstanceOf(Date);
  });

  it('las marcas de más de un día se borran al releer en el tick', async () => {
    const key = await guideKey(`79${tag}`, 'EF56');
    await prisma.shalomMissingGuide.create({ data: { keyHash: key, checkedAt: new Date(Date.now() - 25 * 3_600_000) } });
    await other().refresh();
    expect(await other().missingSince(key)).toBeNull();
  });
});
