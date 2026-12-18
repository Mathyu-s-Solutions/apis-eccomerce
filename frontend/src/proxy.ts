import { NextResponse, type NextRequest } from 'next/server';
import { PATH_HEADER } from '@/lib/safe-next';

/**
 * Con dominios propios (NEXT_PUBLIC_PANEL_URL), el panel vive en un solo dominio:
 * entrar, registrarse, el panel y el admin desde la landing de una API mandan ahí.
 * Así hay una sola sesión para todas las APIs.
 *
 * En el dominio del panel (o sin la variable) anota la ruta que se abrió en PATH_HEADER:
 * si no hay sesión, el panel manda a /login?next=<esa ruta> y, tras ingresar, se vuelve
 * ahí (p. ej. al enlace "Validar en el admin" del correo) en vez de caer en /dashboard.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const panel = process.env.NEXT_PUBLIC_PANEL_URL;
  if (panel) {
    const target = new URL(panel);
    const host = (request.headers.get('host') ?? '').toLowerCase();
    if (host !== target.host.toLowerCase()) {
      return NextResponse.redirect(new URL(`${pathname}${search}`, target), 307);
    }
  }

  // Sin el parámetro interno de Next al navegar dentro del panel.
  const params = new URLSearchParams(search);
  params.delete('_rsc');
  const query = params.toString();
  const headers = new Headers(request.headers);
  headers.set(PATH_HEADER, query ? `${pathname}?${query}` : pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ['/login', '/register', '/dashboard/:path*', '/admin/:path*'],
};
