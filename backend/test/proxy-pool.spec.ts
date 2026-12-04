import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import { checkProxy, type ProxyCheck, RECHECK_MS, ShalomProxyPool } from '../src/modules/shalom/proxy-pool';

const DI = 'http://di_user:di_pass@gw.dataimpulse.test:823';
const GEO = 'http://geo_user:geo_pass@us.proxy.geonode.test:10000';
const GEO_STICKY = '{user}-country-pe-lifetime-30-session-{sid}';

function pool(shalom: Partial<AppConfig['shalom']>, results: ProxyCheck[] = []) {
  const config = { shalom, email: { adminEmails: [] } } as unknown as AppConfig;
  const p = new ShalomProxyPool(config);
  const check = vi.fn(async () => results.shift() ?? ({ ok: true, status: 200 } as ProxyCheck));
  p.check = check;
  return { p, check };
}

const exhausted: ProxyCheck = { ok: false, status: 407, reason: '407 TRAFFIC_EXHAUSTED' };

describe('ShalomProxyPool', () => {
  afterEach(() => vi.useRealTimers());

  it('sin proxy: nada (directo)', () => {
    const { p } = pool({});
    expect(p.current()).toBeUndefined();
    expect(p.sticky()).toBeUndefined();
  });

  it('usa el principal mientras da servicio', async () => {
    const { p } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO, webProxyFallbackSticky: GEO_STICKY });
    expect(p.current()?.role).toBe('primary');
    expect(p.sticky()?.username).toMatch(/^di_user__cr\.pe__sid\./);
    expect(await p.failedWith('primary')).toBe(false); // el CONNECT respondió 200: el fallo no fue del proxy
    expect(p.current()?.role).toBe('primary');
  });

  it('principal sin saldo (407 TRAFFIC_EXHAUSTED) → respaldo, con su formato de sesión', async () => {
    const { p } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO, webProxyFallbackSticky: GEO_STICKY }, [exhausted]);
    expect(await p.failedWith('primary')).toBe(true);
    const s = p.sticky()!;
    expect(s.role).toBe('fallback');
    expect(s.server).toBe('http://us.proxy.geonode.test:10000');
    expect(s.username).toMatch(/^geo_user-country-pe-lifetime-30-session-[0-9a-f]{16}$/);
  });

  it('un fallo por el respaldo no cambia nada (no hay a dónde ir)', async () => {
    const { p, check } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO }, [exhausted]);
    await p.failedWith('primary');
    expect(await p.failedWith('fallback')).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('sin respaldo configurado nunca cambia ni prueba', async () => {
    const { p, check } = pool({ webProxyUrl: DI }, [exhausted]);
    expect(await p.failedWith('primary')).toBe(false);
    expect(await p.tick()).toBeNull();
    expect(check).not.toHaveBeenCalled();
    expect(p.current()?.role).toBe('primary');
  });

  it('cada RECHECK_MS reprueba el principal en segundo plano y vuelve a él si dio servicio', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-04T12:00:00Z') });
    const { p, check } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO }, [exhausted, { ok: true, status: 200 }]);
    await p.failedWith('primary');
    expect(p.current()?.role).toBe('fallback');
    expect(check).toHaveBeenCalledTimes(1); // antes de RECHECK_MS no reprueba
    vi.setSystemTime(Date.now() + RECHECK_MS + 1);
    expect(p.current()?.role).toBe('fallback'); // mientras se reprueba, sigue el respaldo
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(p.current()?.role).toBe('primary'));
  });

  it('tick: con el principal caído prueba también el respaldo', async () => {
    const { p, check } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO }, [exhausted, { ok: false, status: 407, reason: '407 NO_USER' }]);
    expect(await p.tick()).toEqual({ primary: false, fallback: false });
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('chequeos simultáneos se juntan en uno', async () => {
    const { p, check } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO }, [exhausted]);
    const [a, b] = await Promise.all([p.failedWith('primary'), p.failedWith('primary')]);
    expect([a, b]).toEqual([true, true]);
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe('checkProxy (CONNECT contra un proxy falso)', () => {
  async function fakeProxy(statusLine: string): Promise<{ url: string; close: () => void; seen: () => string }> {
    let seen = '';
    const server = net.createServer((sock) => {
      sock.on('data', (d) => {
        seen += d.toString();
        if (seen.includes('\r\n\r\n')) sock.write(`${statusLine}\r\nContent-Length: 0\r\n\r\n`);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as net.AddressInfo;
    return { url: `http://u:p@127.0.0.1:${port}`, close: () => server.close(), seen: () => seen };
  }

  it('200 → da servicio; manda CONNECT con la sesión fija', async () => {
    const fp = await fakeProxy('HTTP/1.1 200 Connection established');
    try {
      expect(await checkProxy(fp.url, '{user}__cr.pe__sid.{sid}')).toEqual({ ok: true, status: 200 });
      expect(fp.seen()).toMatch(/^CONNECT shalom\.com\.pe:443 HTTP\/1\.1/);
      const auth = /Proxy-Authorization: Basic (\S+)/.exec(fp.seen())![1];
      expect(Buffer.from(auth, 'base64').toString()).toMatch(/^u__cr\.pe__sid\.[0-9a-f]{16}:p$/);
    } finally {
      fp.close();
    }
  });

  it('407 TRAFFIC_EXHAUSTED → sin servicio, con el motivo', async () => {
    const fp = await fakeProxy('HTTP/1.1 407 TRAFFIC_EXHAUSTED');
    try {
      expect(await checkProxy(fp.url, '{user}')).toEqual({ ok: false, status: 407, reason: '407 TRAFFIC_EXHAUSTED' });
    } finally {
      fp.close();
    }
  });

  it('no conecta → sin servicio', async () => {
    const r = await checkProxy('http://u:p@127.0.0.1:1', '{user}', 2000);
    expect(r.ok).toBe(false);
  });
});
