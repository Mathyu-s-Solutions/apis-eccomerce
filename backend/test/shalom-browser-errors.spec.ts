import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import { UpstreamError } from '../src/common/errors/upstream.error';
import type { ShalomProxyPool } from '../src/modules/shalom/proxy-pool';
import { ShalomBrowserTracker } from '../src/modules/shalom/shalom-browser-tracker';

/** Tracker con el proxy sano y la búsqueda reemplazada por `lookupOnce`. */
function tracker(lookupOnce: () => Promise<unknown>) {
  const proxies = { failedWith: async () => false, current: () => null } as unknown as ShalomProxyPool;
  const t = new ShalomBrowserTracker({ shalom: {} } as unknown as AppConfig, proxies);
  const internals = t as unknown as { lookupOnce: typeof lookupOnce; close: () => Promise<void> };
  internals.lookupOnce = lookupOnce;
  const close = vi.fn(async () => {});
  internals.close = close;
  return { t, close };
}

describe('rastreo por navegador: errores de Chromium', () => {
  it('un timeout de carga es 502 de Shalom (no un 500) y cierra el navegador', async () => {
    const { t, close } = tracker(async () => {
      throw new Error('page.goto: Timeout 45000ms exceeded.\nCall log: navigating to "https://shalom.com.pe/rastrea/login"');
    });
    const err = await t.lookup({ orderNumber: '1', orderCode: '1' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).getStatus()).toBe(502);
    expect((err as UpstreamError).message).toBe('El rastreo por navegador no obtuvo respuesta de Shalom.');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('los errores que ya son HTTP pasan tal cual, sin cerrar', async () => {
    const original = new UpstreamError('shalom', 'El login de rastreo por navegador no pasó (403).', { status: 502 });
    const { t, close } = tracker(async () => {
      throw original;
    });
    await expect(t.lookup({ orderNumber: '1', orderCode: '1' })).rejects.toBe(original);
    expect(close).not.toHaveBeenCalled();
  });

  it('tras un fallo, la siguiente búsqueda corre igual', async () => {
    let calls = 0;
    const { t } = tracker(async () => {
      if (++calls === 1) throw new Error('page.goto: net::ERR_TUNNEL_CONNECTION_FAILED');
      return null;
    });
    await expect(t.lookup({ orderNumber: '1', orderCode: '1' })).rejects.toBeInstanceOf(UpstreamError);
    await expect(t.lookup({ orderNumber: '1', orderCode: '1' })).resolves.toBeNull();
  });
});
