import 'server-only';
import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { prisma } from './db';
import { getSession } from './session';
import { PATH_HEADER, authPath } from './safe-next';

export interface CurrentUser {
  id: string;
  email: string;
  name: string | null;
  role: string;
  isAdmin: boolean;
}

function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string): boolean {
  return adminEmails().includes(email.toLowerCase());
}

/**
 * Usuario autenticado (o null). El rol admin sale del DB o de ADMIN_EMAILS. Una sola
 * consulta por request aunque lo pidan el layout, el header y la página.
 *
 * Si la base no responde (p. ej. Neon suspendida por agotar las horas del mes), se trata
 * como sin sesión: así la web pública y la página de estado cargan igual, en vez de un 500
 * en todas las páginas por el header.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await getSession();
  if (!session?.userId) return null;
  let user;
  try {
    user = await prisma.user.findUnique({ where: { id: session.userId } });
  } catch (err) {
    console.error('No se pudo leer el usuario de la sesión (¿la base no responde?):', err);
    return null;
  }
  if (!user) return null;
  const isAdmin = user.role === 'admin' || isAdminEmail(user.email);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: isAdmin ? 'admin' : user.role,
    isAdmin,
  };
});

/**
 * El usuario de la sesión, o redirige a /login. Para las páginas del panel: el layout ya
 * redirige, pero Next renderiza la página en paralelo con el layout (y sola al navegar
 * dentro del panel, sin volver a pasar por el layout), así que la página no puede dar por
 * hecho que hay usuario. Sin esto, una sesión vencida o la base sin responder tumbaban
 * /dashboard y /dashboard/billing con "Cannot read properties of null (reading 'id')".
 */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) return redirectToLogin();
  return user;
}

/**
 * Manda a /login con ?next= la ruta que se abrió (la anota proxy.ts), para que tras
 * ingresar vuelva ahí: p. ej. "Validar en el admin" del correo de pago abre
 * /admin/payments, y antes el login terminaba en /dashboard.
 */
export async function redirectToLogin(): Promise<never> {
  const path = (await headers()).get(PATH_HEADER);
  redirect(authPath(path));
}
