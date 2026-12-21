import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import type { Probe } from '../src/modules/status/probe';
import { StatusService } from '../src/modules/status/status.service';
import type { PrismaService } from '../src/prisma/prisma.service';

/** Chequeos de mentira (sin red) y una base que anota lo que se guarda. */
function service(state: Record<string, 'up' | 'degraded'>) {
  const written: Array<{ component: string; status: string; checkedAt: Date }> = [];
  const ran: string[] = [];
  let alerts = 0;
  const prisma = {
    enabled: true,
    statusCheck: {
      createMany: async ({ data }: { data: typeof written }) => (written.push(...data), { count: data.length }),
      deleteMany: async () => ({ count: 0 }),
    },
  } as unknown as PrismaService;
  const s = new StatusService({} as AppConfig, prisma, {} as never, {} as never, {} as never, { notify: async () => (alerts++, { down: [], recovered: [] }) } as never, {} as never);
  const probe = (id: string): Probe => ({
    id,
    run: async () => {
      ran.push(id);
      return state[id] === 'degraded' ? { degraded: 'Con demoras' } : undefined;
    },
  });
  vi.spyOn(s, 'probes').mockImplementation(() => ['api', 'shalom-web', 'olva-web', 'sunat-exchange'].map(probe));
  return { s, written, ran, alerts: () => alerts };
}

describe('chequeos de estado en el turno liviano (:30)', () => {
  it('sin cambios no guarda nada ni corre los chequeos que usan la base; la :00 guarda todo con su hora', async () => {
    const state: Record<string, 'up' | 'degraded'> = {};
    const t = service(state);
    expect(await t.s.runChecks({ light: true })).toMatchObject({ checked: 2, deferred: 2 });
    expect(t.ran.sort()).toEqual(['olva-web', 'shalom-web']);
    expect(t.written).toEqual([]);
    expect(t.alerts()).toBe(0);

    await t.s.runChecks();
    // Los 2 de la :30 (con su hora) y los 4 de la :00.
    expect(t.written).toHaveLength(6);
    expect(new Set(t.written.map((w) => w.checkedAt.getTime())).size).toBe(2);
    expect(t.alerts()).toBe(1);
  });

  it('si algo cambió, lo guarda y avisa al toque aunque sea la :30', async () => {
    const state: Record<string, 'up' | 'degraded'> = {};
    const t = service(state);
    await t.s.runChecks();
    t.written.length = 0;
    state['shalom-web'] = 'degraded';
    expect(await t.s.runChecks({ light: true })).toMatchObject({ degraded: ['shalom-web'] });
    expect(t.written.map((w) => w.component).sort()).toEqual(['olva-web', 'shalom-web']);
    expect(t.alerts()).toBe(2);
    // Sigue igual de lento: ya se sabe, espera a la :00.
    t.written.length = 0;
    await t.s.runChecks({ light: true });
    expect(t.written).toEqual([]);
  });
});
