import { describe, expect, it } from 'vitest';
import { DeferredWrites, type DeferredWriter, inTickWindow } from '../src/prisma/deferred-writes';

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
  it('la ventana del tick son los primeros 5 minutos de cada media hora', () => {
    expect(['00:00', '00:04', '05:30', '17:34'].map((t) => inTickWindow(at(t)))).toEqual([true, true, true, true]);
    expect(['00:05', '00:29', '17:35', '23:59'].map((t) => inTickWindow(at(t)))).toEqual([false, false, false, false]);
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

  it('tras un request solo escribe en la ventana del tick y a lo más cada 10 min', async () => {
    const d = new DeferredWrites();
    const a = writer('a', 1);
    d.register(a);
    expect(d.maybeFlush(at('10:07'))).toBeNull();
    await d.maybeFlush(at('10:30'));
    expect(a.calls).toEqual(['flush', 'refresh']);
    a.add(1);
    expect(d.maybeFlush(at('10:33'))).toBeNull();
    await d.maybeFlush(at('11:00'));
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
