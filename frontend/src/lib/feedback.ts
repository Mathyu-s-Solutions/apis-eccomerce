import 'server-only';
import { prisma } from './db';
import { isAdminEmail } from './current-user';
import { contactEmail } from './legal';
import { sendEmail } from './email';
import { feedbackEmail, trialFeedbackEmail, type EmailContent } from './email-templates';
import { groupByBundle, isProduct, type Product } from './plans';
import { paymentLabel } from './subscriptions';

/**
 * Correos pidiendo feedback, uno por cliente y tipo; los corre el cron diario (junto
 * con los avisos de vencimiento) y quedan en `sent_emails` para no repetirlos. Las
 * respuestas llegan a CONTACT_EMAIL.
 *  - paid: 7 días después de su primer pago aprobado, si sigue con un plan de pago vigente.
 *  - trial: 3 días después de registrarse, si nunca pagó ni tiene un plan de pago
 *    (p. ej. de cortesía): cómo le fue con la prueba y los precios, para que compre.
 * Quien pasa de prueba a pago recibe los dos (claves distintas). A admins, ninguno.
 */
const DAY_MS = 86_400_000;
const PAID_AFTER_DAYS = 7;
const TRIAL_AFTER_DAYS = 3;
/** Por tipo y corrida: la primera vez hay varios pendientes y el resto sale al día siguiente (y no se pasa del maxDuration del cron). */
const MAX_PER_RUN = 20;
/** Pausa entre envíos: Resend limita las peticiones por segundo. */
const PAUSE_MS = 600;

type Kind = 'paid' | 'trial';
const feedbackKey = (kind: Kind, userId: string) => (kind === 'paid' ? `feedback:${userId}` : `feedback-trial:${userId}`);

export interface FeedbackResult {
  due: number;
  sent: number;
  failed: number;
}

export async function notifyFeedback(now = new Date()): Promise<Record<Kind, FeedbackResult>> {
  return { paid: await notifyPaid(now), trial: await notifyTrial(now) };
}

async function notifyPaid(now: Date): Promise<FeedbackResult> {
  const cutoff = new Date(now.getTime() - PAID_AFTER_DAYS * DAY_MS);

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
  const pending = await notYetSent('paid', [...firstPaid].filter(([, at]) => at <= cutoff).map(([userId]) => userId));
  if (pending.length === 0) return { due: 0, sent: 0, failed: 0 };

  // Solo a quien sigue con un plan de pago vigente: a quien ya no paga no le preguntamos "cómo te va".
  const users = await prisma.user.findMany({
    where: { id: { in: pending }, role: { not: 'admin' } },
    select: {
      id: true,
      email: true,
      name: true,
      subscriptions: { where: activePaidPlan(now), select: { product: true, plan: true } },
    },
  });
  const due = users.filter((u) => u.subscriptions.length > 0 && !isAdminEmail(u.email));
  return send('paid', due, (u) =>
    feedbackEmail({
      name: u.name,
      email: u.email,
      plans: groupByBundle(u.subscriptions).map(({ bundle, subs: [first] }) => bundle?.name ?? paymentLabel(first)),
    }),
  );
}

async function notifyTrial(now: Date): Promise<FeedbackResult> {
  const users = await prisma.user.findMany({
    where: {
      createdAt: { lte: new Date(now.getTime() - TRIAL_AFTER_DAYS * DAY_MS) },
      role: { not: 'admin' },
      payments: { none: { status: 'approved', amountPen: { gt: 0 } } },
      subscriptions: { none: activePaidPlan(now) },
    },
    select: {
      id: true,
      email: true,
      name: true,
      _count: { select: { apiKeys: true } },
      planUsage: { where: { used: { gt: 0 } }, select: { product: true, used: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  const pending = new Set(await notYetSent('trial', users.map((u) => u.id)));
  const due = users.filter((u) => pending.has(u.id) && !isAdminEmail(u.email));
  return send('trial', due, (u) => {
    // Consultas de prueba de todos los meses, por API.
    const usage = new Map<Product, number>();
    for (const p of u.planUsage) if (isProduct(p.product)) usage.set(p.product, (usage.get(p.product) ?? 0) + p.used);
    return trialFeedbackEmail({ name: u.name, keys: u._count.apiKeys, usage: [...usage].map(([product, used]) => ({ product, used })) });
  });
}

/** Plan de pago vigente (para `subscriptions`). */
function activePaidPlan(now: Date) {
  return { plan: { not: 'free' }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

/** De esos clientes, los que todavía no recibieron este correo. */
async function notYetSent(kind: Kind, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const sent = await prisma.sentEmail.findMany({ where: { key: { in: userIds.map((id) => feedbackKey(kind, id)) } }, select: { key: true } });
  const done = new Set(sent.map((s) => s.key));
  return userIds.filter((id) => !done.has(feedbackKey(kind, id)));
}

/** Envía a los primeros MAX_PER_RUN, de a uno y una sola vez por cliente. */
async function send<U extends { id: string; email: string }>(kind: Kind, due: U[], content: (user: U) => EmailContent): Promise<FeedbackResult> {
  let sent = 0;
  let failed = 0;
  for (const user of due.slice(0, MAX_PER_RUN)) {
    const key = feedbackKey(kind, user.id);
    // Se reclama antes de enviar: si el cron corre dos veces a la vez, solo uno manda.
    const { count } = await prisma.sentEmail.createMany({ data: [{ key }], skipDuplicates: true });
    if (count === 0) continue;

    await new Promise((r) => setTimeout(r, PAUSE_MS)); // también antes del primero: el cron acaba de mandar otros
    if (await sendEmail({ to: user.email, replyTo: contactEmail(), ...content(user) })) {
      sent++;
    } else {
      failed++;
      await prisma.sentEmail.deleteMany({ where: { key } }); // mañana se reintenta
    }
  }
  return { due: due.length, sent, failed };
}
