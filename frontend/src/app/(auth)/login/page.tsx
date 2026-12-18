import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/current-user';
import { safeNext } from '@/lib/safe-next';
import { AuthForm } from '@/components/auth/auth-form';

export const metadata: Metadata = { title: 'Ingresar' };

// ?next= es la página que se abrió sin sesión (p. ej. /admin/payments desde el correo):
// tras ingresar se vuelve ahí. Solo rutas de este sitio (safeNext).
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const next = safeNext((await searchParams).next);
  if (await getCurrentUser()) redirect(next ?? '/dashboard');
  return <AuthForm mode="login" next={next} />;
}
