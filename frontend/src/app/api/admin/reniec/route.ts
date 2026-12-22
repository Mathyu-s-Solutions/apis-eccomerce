import { NextResponse } from 'next/server';
import { getAdmin, forbidden } from '@/lib/admin';
import { reniecAdminFetch } from '@/lib/reniec-admin';

// La búsqueda por nombre recorre todo el padrón RENIEC: deja correr la función.
export const maxDuration = 300;

/**
 * Consulta de personas para el admin: `?dni=########` trae la ficha completa,
 * `?q=texto` busca por nombre o apellido con tolerancia a erratas. Solo admin.
 */
export async function GET(request: Request) {
  const admin = await getAdmin();
  if (!admin) return forbidden();

  const { searchParams } = new URL(request.url);
  const dni = searchParams.get('dni')?.trim();
  const q = searchParams.get('q')?.trim();

  if (dni) {
    const res = await reniecAdminFetch(admin.id, `dni/${encodeURIComponent(dni)}`);
    return new NextResponse(res.body, { status: res.status, headers: { 'content-type': 'application/json' } });
  }
  if (q) {
    const limit = searchParams.get('limit') ?? '';
    const res = await reniecAdminFetch(admin.id, 'search', `?q=${encodeURIComponent(q)}${limit ? `&limit=${encodeURIComponent(limit)}` : ''}`);
    return new NextResponse(res.body, { status: res.status, headers: { 'content-type': 'application/json' } });
  }
  return NextResponse.json({ message: 'Indica un DNI (?dni=) o un texto a buscar (?q=).' }, { status: 400 });
}
