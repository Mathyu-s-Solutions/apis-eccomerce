import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import type { Mailer } from '../src/modules/notifications/mailer';
import { levelsFor, NeonUsageMonitor, usageFrom } from '../src/modules/status/neon-usage';
import type { PrismaService } from '../src/prisma/prisma.service';

const PERIOD = { consumption_period_start: '2026-11-01T00:00:00Z', consumption_period_end: '2026-12-01T00:00:00Z' };
const hours = (h: number) => ({ ...PERIOD, compute_time_seconds: h * 3600 });

describe('consumo de Neon', () => {
  it('proyecta el mes al ritmo actual y dice cuándo se agotaría', () => {
    // Lo que pasó en noviembre: 90,1 CU-h el 25 a las 17:00.
    const now = new Date('2026-11-25T17:00:00Z');
    const u = usageFrom(hours(90.1), 100, now)!;
    expect(Math.round(u.projectedHours)).toBe(109);
    expect(u.runsOutAt!.toISOString().slice(0, 10)).toBe('2026-11-28');
    expect(levelsFor(u, now)).toEqual(['p90', 'pace']);
  });

  it('si alcanza no avisa; al 70% avisa aunque alcance', () => {
    const now = new Date('2026-11-25T17:00:00Z');
    expect(levelsFor(usageFrom(hours(50), 100, now)!, now)).toEqual([]);
    expect(levelsFor(usageFrom(hours(75), 100, now)!, now)).toEqual(['p70']);
  });

  it('un periodo que ya terminó (Neon lo sigue mostrando un rato) no avisa', () => {
    expect(usageFrom(hours(110), 100, new Date('2026-12-01T00:20:00Z'))).toBeNull();
  });

  it('los primeros 3 días no avisa por ritmo (un deploy o un día de pruebas)', () => {
    const now = new Date('2026-11-02T12:00:00Z');
    const u = usageFrom(hours(8), 100, now)!;
    expect(u.runsOutAt).not.toBeNull();
    expect(levelsFor(u, now)).toEqual([]);
  });

  describe('aviso al admin', () => {
    afterEach(() => vi.unstubAllGlobals());

    function setup(usedHours: number) {
      const claimed = new Set<string>();
      const sent: Array<{ subject: string }> = [];
      const prisma = {
        enabled: true,
        sentEmail: {
          createMany: async ({ data }: { data: Array<{ key: string }> }) => {
            const fresh = !claimed.has(data[0].key);
            claimed.add(data[0].key);
            return { count: fresh ? 1 : 0 };
          },
          deleteMany: async () => ({ count: 0 }),
        },
      } as unknown as PrismaService;
      const mailer = { enabled: true, send: async (e: { subject: string }) => (sent.push(e), true) } as unknown as Mailer;
      const config = {
        neon: { apiKey: 'napi_test', projectId: 'polished-wave-1', computeQuotaHours: 100 },
        email: { adminEmails: ['admin@test.local'] },
      } as unknown as AppConfig;
      const fetch = vi.fn(async () => new Response(JSON.stringify({ project: hours(usedHours) }), { status: 200 }));
      vi.stubGlobal('fetch', fetch);
      return { monitor: new NeonUsageMonitor(config, prisma, mailer), sent, fetch };
    }

    it('manda un correo por aviso y por periodo', async () => {
      const { monitor, sent, fetch } = setup(72);
      const now = new Date('2026-11-20T12:00:00Z');
      expect(await monitor.check(now)).toMatchObject({ usedHours: 72, alerted: ['p70', 'pace'] });
      expect(sent).toHaveLength(1);
      expect(sent[0].subject).toContain('72 de 100 CU-h');
      expect(fetch).toHaveBeenCalledWith('https://console.neon.tech/api/v2/projects/polished-wave-1', expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer napi_test' }) }));
      expect(await monitor.check(now)).toMatchObject({ alerted: [] });
      expect(sent).toHaveLength(1);
    });

    it('si Neon no responde no lanza', async () => {
      const { monitor } = setup(10);
      vi.stubGlobal('fetch', async () => new Response('no', { status: 500 }));
      expect(await monitor.check()).toBeNull();
    });
  });
});
