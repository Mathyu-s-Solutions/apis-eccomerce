import { describe, expect, it } from 'vitest';
import { DEFAULT_STICKY_FORMAT, stickyProxy } from '../src/modules/shalom/sticky-proxy';

describe('stickyProxy', () => {
  it('por defecto arma la sesión de DataImpulse (IP de Perú + sid)', () => {
    const p = stickyProxy('http://abc123:secret@gw.dataimpulse.com:823');
    expect(p.server).toBe('http://gw.dataimpulse.com:823');
    expect(p.username).toMatch(/^abc123__cr\.pe__sid\.[0-9a-f]{16}$/);
    expect(p.password).toBe('secret');
    expect(p.url).toBe(`http://${p.username}:secret@gw.dataimpulse.com:823/`);
    expect(DEFAULT_STICKY_FORMAT).toBe('{user}__cr.pe__sid.{sid}');
  });

  it('con la plantilla de Geonode pone país, duración y sesión en el usuario', () => {
    const p = stickyProxy(
      'http://geonode_X:ed3e0cfa-b2d9@us.proxy.geonode.io:10000',
      '{user}-country-pe-lifetime-30-session-{sid}',
    );
    expect(p.server).toBe('http://us.proxy.geonode.io:10000');
    expect(p.username).toMatch(/^geonode_X-country-pe-lifetime-30-session-[0-9a-f]{16}$/);
    expect(p.password).toBe('ed3e0cfa-b2d9');
  });

  it('cada llamada es una sesión nueva (otra IP)', () => {
    const a = stickyProxy('http://u:p@h:1');
    const b = stickyProxy('http://u:p@h:1');
    expect(a.username).not.toBe(b.username);
  });

  it('decodifica usuario y clave con caracteres escapados', () => {
    const p = stickyProxy('http://us%40er:p%3Ass@h:1', '{user}-s-{sid}');
    expect(p.username).toMatch(/^us@er-s-[0-9a-f]{16}$/);
    expect(p.password).toBe('p:ss');
    expect(p.url).toContain('us%40er-s-');
  });
});
