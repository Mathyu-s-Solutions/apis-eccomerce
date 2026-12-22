import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/current-user';
import { safeNext } from '@/lib/safe-next';
import { AuthForm } from '@/components/auth/auth-form';

export const metadata: Metadata = { title: 'Crear cuenta' };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const next = safeNext((await searchParams).next);
  if (await getCurrentUser()) redirect(next ?? '/dashboard');
  return <AuthForm mode="register" next={next} />;
}
