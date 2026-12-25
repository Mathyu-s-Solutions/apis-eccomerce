import 'server-only';

/**
 * El panel de admin consulta el padrón RENIEC a través de la API (donde vive el
 * índice), con el mismo secreto compartido que el panel de SUNAT. Rutas
 * /v1/internal/portal/reniec/* protegidas por PortalGuard. El chequeo de admin lo
 * hace la ruta /api/admin/reniec del frontend: estos datos son solo para el admin.
 */
const API_URL = (process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '');

export function reniecAdminConfigured(): boolean {
  return !!API_URL && !!process.env.PORTAL_API_SECRET;
}

export async function reniecAdminFetch(userId: string, path: string, search = ''): Promise<Response> {
  const secret = process.env.PORTAL_API_SECRET;
  if (!API_URL || !secret) {
    return Response.json({ message: 'La consulta de personas no está configurada (PORTAL_API_SECRET).' }, { status: 503 });
  }
  try {
    return await fetch(`${API_URL}/v1/internal/portal/reniec/${path}${search}`, {
      headers: { 'x-portal-secret': secret, 'x-portal-user': userId },
      cache: 'no-store',
      // La búsqueda por nombre recorre todo el padrón: puede tardar bastante.
      signal: AbortSignal.timeout(290_000),
    });
  } catch {
    return Response.json({ message: 'La API no respondió. Inténtalo de nuevo en unos segundos.' }, { status: 502 });
  }
}
