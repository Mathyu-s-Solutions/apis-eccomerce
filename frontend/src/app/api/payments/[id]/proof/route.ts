import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/current-user';
import { fetchProof } from '@/lib/r2';

// Sirve la imagen del comprobante. Solo el dueño del pago o un admin.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response('No autenticado', { status: 401 });

  const { id } = await params;
  const payment = await prisma.payment.findUnique({ where: { id } });
  if (!payment) return new Response('No encontrado', { status: 404 });
  if (payment.userId !== user.id && !user.isAdmin) {
    return new Response('Prohibido', { status: 403 });
  }

  // R2 (nuevo) tiene prioridad sobre el blob en la BD (legado).
  if (payment.proofKey) {
    const data = await fetchProof(payment.proofKey);
    if (!data) return new Response('Comprobante no encontrado', { status: 404 });
    return new Response(new Uint8Array(data), {
      headers: { 'content-type': payment.proofMime, 'cache-control': 'private, no-store' },
    });
  }

  // Pago registrado a mano por el admin, o anterior a la migración a R2.
  if (payment.proofData.length === 0) return new Response('Este pago no tiene comprobante', { status: 404 });

  return new Response(new Uint8Array(payment.proofData), {
    headers: {
      'content-type': payment.proofMime,
      'cache-control': 'private, no-store',
    },
  });
}
