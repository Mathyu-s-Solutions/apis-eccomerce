import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import { checkProxy, FALLBACK_TRIES, PRECHECK_MS, type ProxyCheck, RECHECK_MS, ShalomProxyPool } from '../src/modules/shalom/proxy-pool';

const DI = 'http://di_user:di_pass@gw.dataimpulse.test:823';
const GEO = 'http://geo_user:geo_pass@us.proxy.geonode.test:10000';
const GEO_STICKY = '{user}-country-pe-lifetime-30-session-{sid}';

function pool(shalom: Partial<AppConfig['shalom']>, results: ProxyCheck[] = [], opts: { retiredRow?: boolean } = {}) {
  const config = { shalom, email: { adminEmails: ['admin@test.pe'] } } as unknown as AppConfig;
  const keys = new Set<string>(opts.retiredRow ? ['*retired*'] : []);
  const prisma = {
    enabled: true,
    sentEmail: {
      findUnique: vi.fn(async ({ where: { key } }: { where: { key: string } }) =>
        keys.has(key) || (key.startsWith('shalom-proxy-retired:') && keys.has('*retired*')) ? { key, createdAt: new Date('2026-12-06T12:00:00Z') } : null,
      ),
      createMany: vi.fn(async ({ data }: { data: { key: string }[] }) => {
        const fresh = !keys.has(data[0].key);
        keys.add(data[0].key);
        return { count: fresh ? 1 : 0 };
      }),
    },
  };
  const mailer = { enabled: true, send: vi.fn(async () => undefined) };
  const p = new ShalomProxyPool(config, mailer as never, prisma as never);
  const check = vi.fn(async (_url: string, _sticky: string) => results.shift() ?? ({ ok: true, status: 200 } as ProxyCheck));
  p.check = check;
  return { p, check, prisma, mailer, keys };
}

const exhausted: ProxyCheck = { ok: false, status: 407, reason: '407 TRAFFIC_EXHAUSTED' };
const blip: ProxyCheck = { ok: false, reason: 'sin respuesta en 8 s' };
const BOTH = { webProxyUrl: DI, webProxyFallbackUrl: GEO, webProxyFallbackSticky: GEO_STICKY };

describe('ShalomProxyPool', () => {
  afterEach(() => vi.useRealTimers());

  it('sin proxy: nada (directo)', async () => {
    const { p } = pool({});
    expect(p.current()).toBeUndefined();
    expect(await p.pick()).toBeUndefined();
  });

  it('usa el principal mientras da servicio', async () => {
    const { p } = pool(BOTH);
    expect(p.current()?.role).toBe('primary');
    expect((await p.pick())?.username).toMatch(/^di_user__cr\.pe__sid\./);
    expect(await p.failedWith('primary')).toBe(false); // el CONNECT respondió 200: el fallo no fue del proxy
    expect(p.current()?.role).toBe('primary');
  });

  it('principal sin saldo (407 TRAFFIC_EXHAUSTED) → respaldo, con su formato de sesión', async () => {
    const { p } = pool(BOTH, [exhausted]);
    expect(await p.failedWith('primary')).toBe(true);
    const s = (await p.pick())!;
    expect(s.role).toBe('fallback');
    expect(s.server).toBe('http://us.proxy.geonode.test:10000');
    expect(s.username).toMatch(/^geo_user-country-pe-lifetime-30-session-[0-9a-f]{16}$/);
  });

  it('sin saldo = retirado para siempre: no se vuelve a probar el principal', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-06T12:00:00Z') });
    const { p, check } = pool(BOTH, [exhausted]);
    await p.failedWith('primary');
    expect(p.primaryRetired).toBe(true);
    vi.setSystemTime(Date.now() + 24 * 3600_000);
    expect(p.current()?.role).toBe('fallback');
    expect((await p.pick())?.role).toBe('fallback');
    expect(await p.failedWith('primary')).toBe(true);
    expect(await p.checkPrimary()).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('el retiro queda en la BD y avisa al admin una sola vez (aunque otra instancia también lo vea)', async () => {
    const a = pool(BOTH, [exhausted]);
    await a.p.failedWith('primary');
    expect(a.mailer.send).toHaveBeenCalledTimes(1);
    expect(a.mailer.send.mock.calls[0]).toEqual([expect.objectContaining({ subject: expect.stringMatching(/sin saldo/) })]);
    const key = [...a.keys][0];
    expect(key).toMatch(/^shalom-proxy-retired:[0-9a-f]{16}$/);
    expect(key).not.toContain('di_pass');
    // Otra instancia que ya estaba arriba lo descubre por su cuenta: no repite el correo.
    const b = pool(BOTH, [exhausted]);
    for (const k of a.keys) b.keys.add(k);
    await b.p.failedWith('primary');
    expect(b.mailer.send).not.toHaveBeenCalled();
  });

  it('una instancia nueva lee el retiro de la BD y sale directo por el respaldo, sin probar el principal', async () => {
    const { p, check } = pool(BOTH, [], { retiredRow: true });
    expect((await p.pick())?.role).toBe('fallback');
    expect(check).not.toHaveBeenCalled();
    expect(await p.tick()).toEqual({ primary: false, retired: true, fallback: true });
    expect(check).toHaveBeenCalledTimes(1); // solo el respaldo
    expect(check.mock.calls[0][0]).toBe(GEO);
  });

  it('otra URL del principal (otra cuenta) no hereda el retiro', async () => {
    const a = pool(BOTH, [exhausted]);
    await a.p.failedWith('primary');
    const b = pool({ ...BOTH, webProxyUrl: 'http://otra:clave@gw.dataimpulse.test:823' });
    for (const k of a.keys) b.keys.add(k);
    expect((await b.p.pick())?.role).toBe('primary');
  });

  it('pick() prueba el principal antes de abrir (como mucho cada PRECHECK_MS): no se lanza un navegador por un proxy sin saldo', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-06T12:00:00Z') });
    const { p, check } = pool(BOTH, [{ ok: true, status: 200 }, exhausted]);
    expect((await p.pick())?.role).toBe('primary');
    expect((await p.pick())?.role).toBe('primary');
    expect(check).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + PRECHECK_MS + 1);
    expect((await p.pick())?.role).toBe('fallback'); // se agotó entre medio: ya sale por el respaldo
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('un fallo por el respaldo no cambia nada (no hay a dónde ir)', async () => {
    const { p, check } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO }, [exhausted]);
    await p.failedWith('primary');
    expect(await p.failedWith('fallback')).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('sin respaldo configurado nunca cambia ni prueba', async () => {
    const { p, check, prisma } = pool({ webProxyUrl: DI }, [exhausted]);
    expect(await p.failedWith('primary')).toBe(false);
    expect(await p.tick()).toBeNull();
    expect((await p.pick())?.role).toBe('primary');
    expect(check).not.toHaveBeenCalled();
    expect(prisma.sentEmail.findUnique).not.toHaveBeenCalled();
  });

  it('caída pasajera (sin respuesta): respaldo un rato, cada RECHECK_MS reprueba y vuelve al principal', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-04T12:00:00Z') });
    const { p, check, mailer } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO }, [blip, { ok: true, status: 200 }]);
    expect(await p.failedWith('primary')).toBe(true);
    expect(p.primaryRetired).toBe(false);
    expect(p.current()?.role).toBe('fallback');
    expect(check).toHaveBeenCalledTimes(1); // antes de RECHECK_MS no reprueba
    vi.setSystemTime(Date.now() + RECHECK_MS + 1);
    expect(p.current()?.role).toBe('fallback'); // mientras se reprueba, sigue el respaldo
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(p.current()?.role).toBe('primary'));
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('tick: principal sin saldo → lo retira y prueba el respaldo; el siguiente tick ya no toca el principal', async () => {
    const { p, check, mailer } = pool({ webProxyUrl: DI, webProxyFallbackUrl: GEO }, [exhausted, { ok: false, status: 407, reason: '407 NO_USER' }, { ok: true, status: 200 }]);
    expect(await p.tick()).toEqual({ primary: false, retired: true, fallback: false });
    expect(check).toHaveBeenCalledTimes(2);
    expect(mailer.send).toHaveBeenCalledTimes(2); // retiro + ninguno da servicio
    expect(await p.tick()).toEqual({ primary: false, retired: true, fallback: true });
    expect(check).toHaveBeenCalledTimes(3);
    expect(check.mock.calls[2][0]).toBe(GEO);
  });

  it('tick: una salida mala del respaldo (470 Target Not Resolved) no avisa si otra sesión responde', async () => {
    const notResolved: ProxyCheck = { ok: false, status: 470, reason: '470 Target Not Resolved' };
    const { p, check, mailer } = pool(BOTH, [notResolved, { ok: true, status: 200 }], { retiredRow: true });
    expect(await p.tick()).toEqual({ primary: false, retired: true, fallback: true });
    expect(check).toHaveBeenCalledTimes(2);
    expect(check.mock.calls.every(([url]) => url === GEO)).toBe(true);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it(`tick: avisa solo si fallan ${FALLBACK_TRIES} sesiones seguidas del respaldo`, async () => {
    const notResolved: ProxyCheck = { ok: false, status: 470, reason: '470 Target Not Resolved' };
    const { p, check, mailer } = pool(BOTH, Array.from({ length: FALLBACK_TRIES }, () => notResolved), { retiredRow: true });
    expect(await p.tick()).toEqual({ primary: false, retired: true, fallback: false });
    expect(check).toHaveBeenCalledTimes(FALLBACK_TRIES);
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(mailer.send.mock.calls[0]).toEqual([expect.objectContaining({ subject: expect.stringMatching(/ningún proxy/) })]);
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
