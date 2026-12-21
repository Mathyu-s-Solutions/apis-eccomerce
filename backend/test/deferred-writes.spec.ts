import { describe, expect, it } from 'vitest';
import { DeferredWrites, type DeferredWriter, inTickWindow, isHalfHourTick, noteDbWorkDue } from '../src/prisma/deferred-writes';

const at = (hhmm: string) => Date.parse(`2026-12-01T${hhmm}:00Z`);

function writer(name: string, initial = 0) {
  const calls: string[] = [];
  let pending = initial;
  const w: DeferredWriter & { calls: string[]; add: (n: number) => void } = {
    name,
    calls,
    add: (n) => (pending += n),
    pending: () => pending,
    flush: async () => {
      calls.push('flush');
      pending = 0;
    },
    refresh: async () => {
      calls.push('refresh');
    },
  };
  return w;
}

describe('escrituras diferidas (para no despertar Neon en cada request)', () => {
  it('la ventana del tick va de la :02 a la :07 (antes rastrea sin la base; el de la :30 no la usa)', () => {
    expect(['00:02', '00:06', '05:04', '17:03'].map((t) => inTickWindow(at(t)))).toEqual([true, true, true, true]);
    // En punto (un cliente que reintenta a la :00) todavía no: el tick está rastreando sin la base.
    expect(['00:00', '00:01', '00:07', '00:29', '05:30', '17:34', '23:59'].map((t) => inTickWindow(at(t)))).toEqual([false, false, false, false, false, false, false]);
  });

  it('el turno de la :30 va de la :15 a la :45 (Cloud Scheduler llega unos segundos corrido)', () => {
    expect(['10:29', '10:30', '10:31', '10:15', '10:44'].map((t) => isHalfHourTick(at(t)))).toEqual([true, true, true, true, true]);
    expect(['10:00', '10:01', '09:59', '10:45', '10:14'].map((t) => isHalfHourTick(at(t)))).toEqual([false, false, false, false, false]);
  });

  it('a la :30 hay trabajo con la base solo si el tick de la :00 o una request dijo que vence', () => {
    const d = new DeferredWrites();
    // Instancia nueva, nada anotado: la :30 no usa la base.
    expect(d.dbWorkDue(at('10:30'))).toBe(false);
    d.planDbWork(new Date(at('11:05')));
    expect(d.dbWorkDue(at('10:30'))).toBe(false);
    d.planDbWork(new Date(at('10:30') + 30_000));
    expect(d.dbWorkDue(at('10:30'))).toBe(true);
    d.planDbWork(null);
    expect(d.dbWorkDue(at('10:30'))).toBe(false);
    // Un comprobante que SUNAT dejó pendiente después del tick: se reintenta a la :30.
    noteDbWorkDue(new Date(at('10:20')));
    expect(d.dbWorkDue(at('10:30'))).toBe(true);
    // El siguiente tick completo vuelve a calcular todo.
    d.planDbWork(null);
    expect(d.dbWorkDue(at('10:30'))).toBe(false);
  });

  it('el tick escribe lo pendiente y relee; un writer que falla no frena a los demás', async () => {
    const d = new DeferredWrites();
    const broken: DeferredWriter = { name: 'roto', pending: () => 1, flush: async () => Promise.reject(new Error('x')) };
    const a = writer('a', 2);
    const b = writer('b', 0);
    d.register(broken);
    d.register(a);
    d.register(b);
    await d.flush({ refresh: true });
    expect(a.calls).toEqual(['flush', 'refresh']);
    // Sin nada pendiente no escribe, pero relee igual.
    expect(b.calls).toEqual(['refresh']);
  });

  it('tras un request solo escribe en la ventana del tick (de la :02 a la :07) y a lo más cada 10 min', async () => {
    const d = new DeferredWrites();
    const a = writer('a', 1);
    d.register(a);
    expect(d.maybeFlush(at('10:07'))).toBeNull();
    expect(d.maybeFlush(at('10:30'))).toBeNull();
    // En punto el tick todavía no despertó la base.
    expect(d.maybeFlush(at('11:00'))).toBeNull();
    await d.maybeFlush(at('11:02'));
    expect(a.calls).toEqual(['flush', 'refresh']);
    a.add(1);
    expect(d.maybeFlush(at('11:05'))).toBeNull();
    await d.maybeFlush(at('12:03'));
    expect(a.calls).toEqual(['flush', 'refresh', 'flush', 'refresh']);
  });

  it('al apagarse la instancia escribe lo pendiente sin releer (no despierta la base por nada)', async () => {
    const d = new DeferredWrites();
    const a = writer('a', 3);
    d.register(a);
    await d.beforeApplicationShutdown();
    expect(a.calls).toEqual(['flush']);
    await d.beforeApplicationShutdown();
    expect(a.calls).toEqual(['flush']);
  });

  it('dos escrituras a la vez comparten la misma vuelta', async () => {
    const d = new DeferredWrites();
    let flushes = 0;
    d.register({ name: 'lento', pending: () => 1, flush: () => new Promise<void>((r) => setTimeout(() => (flushes++, r()), 20)) });
    await Promise.all([d.flush(), d.flush()]);
    expect(flushes).toBe(1);
  });
});
