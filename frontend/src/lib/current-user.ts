import 'server-only';
import { cache } from 'react';
import { prisma } from './db';
import { getSession } from './session';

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
