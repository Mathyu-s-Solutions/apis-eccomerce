import crypto from 'node:crypto';

/** DataImpulse: IP residencial de Perú (`__cr.pe`) y sesión fija por ID (`__sid.`). */
export const DEFAULT_STICKY_FORMAT = '{user}__cr.pe__sid.{sid}';

export interface StickyProxy {
  /** protocolo://host:puerto, sin credenciales (para Chromium). */
  server: string;
  username: string;
  password: string;
  /** La URL completa con el usuario de la sesión (para undici). */
  url: string;
}

/**
 * El proxy (SHALOM_WEB_PROXY_URL) con una sesión fija nueva: todo lo que la use sale por la misma IP
 * residencial peruana (openSession + login + buscar, o un navegador entero). Cada proveedor arma la
 * sesión en el usuario a su manera; `format` (SHALOM_WEB_PROXY_STICKY) lo describe con {user} (el
 * usuario de la URL) y {sid} (16 hex al azar). Ej.:
 *   DataImpulse: '{user}__cr.pe__sid.{sid}' (por defecto)
 *   Geonode:     '{user}-country-pe-lifetime-30-session-{sid}' (puertos 10000-10900)
 */
export function stickyProxy(proxyUrl: string, format: string = DEFAULT_STICKY_FORMAT): StickyProxy {
  const u = new URL(proxyUrl);
  const username = format.replaceAll('{user}', decodeURIComponent(u.username)).replaceAll('{sid}', crypto.randomBytes(8).toString('hex'));
  u.username = encodeURIComponent(username);
  return { server: `${u.protocol}//${u.host}`, username, password: decodeURIComponent(u.password), url: u.toString() };
}
