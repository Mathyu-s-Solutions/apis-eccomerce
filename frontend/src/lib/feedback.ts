import 'server-only';
import { prisma } from './db';
import { isAdminEmail } from './current-user';
import { contactEmail } from './legal';
import { sendEmail } from './email';
import { feedbackEmail } from './email-templates';
import { groupByBundle } from './plans';
import { paymentLabel } from './subscriptions';

/**
 * Correo pidiendo feedback a los clientes de pago: uno por cliente, cuando pasaron
 * 7 días desde su primer pago aprobado y sigue con un plan de pago vigente. Lo
 * corre el cron diario (junto con los avisos de vencimiento); queda en `sent_emails`
 * para no repetirlo. Las respuestas llegan a CONTACT_EMAIL.
 */
const DAY_MS = 86_400_000;
const AFTER_DAYS = 7;
/** La primera vez hay varios pendientes: el resto sale al día siguiente (y no se pasa del maxDuration del cron). */
const MAX_PER_RUN = 20;
/** Pausa entre envíos: Resend limita las peticiones por segundo. */
const PAUSE_MS = 600;

const feedbackKey = (userId: string) => `feedback:${userId}`;

export interface FeedbackResult {
  due: number;
  sent: number;
  failed: number;
}

export async function notifyFeedback(now = new Date()): Promise<FeedbackResult> {
  const cutoff = new Date(now.getTime() - AFTER_DAYS * DAY_MS);

  // Primer pago aprobado de cada cliente (los pagos son pocos: se traen todos los aprobados).
  const payments = await prisma.payment.findMany({
    where: { status: 'approved', amountPen: { gt: 0 } },
    select: { userId: true, reviewedAt: true, createdAt: true },
  });
  const firstPaid = new Map<string, Date>();
  for (const p of payments) {
    const at = p.reviewedAt ?? p.createdAt;
    const prev = firstPaid.get(p.userId);
    if (!prev || at < prev) firstPaid.set(p.userId, at);
  }
  const candidates = [...firstPaid].filter(([, at]) => at <= cutoff).map(([userId]) => userId);
  if (candidates.length === 0) return { due: 0, sent: 0, failed: 0 };

  const notified = await prisma.sentEmail.findMany({ where: { key: { in: candidates.map(feedbackKey) } }, select: { key: true } });
  const done = new Set(notified.map((n) => n.key));
  const pending = candidates.filter((id) => !done.has(feedbackKey(id)));
  if (pending.length === 0) return { due: 0, sent: 0, failed: 0 };

  // Solo a quien sigue con un plan de pago vigente: a quien ya no paga no le preguntamos "cómo te va".
  const users = await prisma.user.findMany({
    where: { id: { in: pending } },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      subscriptions: {
        where: { plan: { not: 'free' }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { product: true, plan: true },
      },
    },
  });
  const due = users.filter((u) => u.subscriptions.length > 0 && u.role !== 'admin' && !isAdminEmail(u.email));

  let sent = 0;
  let failed = 0;
  for (const user of due.slice(0, MAX_PER_RUN)) {
    // Se reclama antes de enviar: si el cron corre dos veces a la vez, solo uno manda.
    const { count } = await prisma.sentEmail.createMany({ data: [{ key: feedbackKey(user.id) }], skipDuplicates: true });
    if (count === 0) continue;

    const plans = groupByBundle(user.subscriptions).map(({ bundle, subs: [first] }) => bundle?.name ?? paymentLabel(first));
    if (sent + failed > 0) await new Promise((r) => setTimeout(r, PAUSE_MS));
    const email = feedbackEmail({ name: user.name, email: user.email, plans });
    if (await sendEmail({ to: user.email, replyTo: contactEmail(), ...email })) {
      sent++;
    } else {
      failed++;
      await prisma.sentEmail.deleteMany({ where: { key: feedbackKey(user.id) } }); // mañana se reintenta
    }
  }
  return { due: due.length, sent, failed };
}
