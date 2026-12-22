/**
 * Volver a la página que se abrió después de ingresar (/login?next=/admin/payments).
 *
 * Sin 'server-only': lo usan proxy.ts, las páginas de login/registro y el formulario.
 */

/** Cabecera con la ruta que se pidió. La pone proxy.ts en el panel y el admin. */
export const PATH_HEADER = 'x-mathyu-path';

const BASE = 'https://panel.invalid';

/**
 * La ruta de `next` si es de este mismo sitio ("/admin/payments?status=pending"), o null.
 * Nada de URLs completas ni de "//otro-sitio" o "\otro-sitio" (también tras normalizar
 * "/..//otro-sitio"), para que el login no sirva para mandar a la gente a otra web.
 * /login y /register tampoco: volver ahí sería un bucle.
 */
export function safeNext(value: unknown): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  // Los navegadores ignoran tabs y saltos de línea dentro de una URL ("/\t/otro-sitio").
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE || url.pathname.startsWith('//')) return null;
  if (url.pathname === '/login' || url.pathname === '/register') return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** /login (o /register) con ?next= cuando hay una ruta válida a la que volver. */
export function authPath(next: unknown, page: '/login' | '/register' = '/login'): string {
  const safe = safeNext(next);
  return safe ? `${page}?next=${encodeURIComponent(safe)}` : page;
}
