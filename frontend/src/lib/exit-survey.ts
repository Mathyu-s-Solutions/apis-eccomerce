import 'server-only';
import { prisma } from './db';
import { isAdminEmail } from './current-user';
import { contactEmail } from './legal';
import { panelUrl, sendEmail } from './email';
import { exitSurveyAnswerEmail, exitSurveyEmail, expiredPlans, type EmailContent } from './email-templates';
import type { ExitReason } from './exit-reasons';
import { signSurveyToken, surveyWindow, verifySurveyToken, type SurveyTokenData } from './exit-survey-token';

/**
 * Encuesta de salida. Siete días después de que vence un plan de pago, si el cliente
 * no lo renovó ni tiene un pago por validar, le escribimos que lamentamos que se vaya
 * y le pedimos el motivo con un clic (lib/exit-reasons.ts). Corre en el cron diario
 * junto con los avisos de vencimiento, así que no despierta la base otra vez; cada
 * correo queda en `sent_emails` para no repetirlo.
 *
 * Solo a quien pagó alguna vez: a quien se le vence un plan de cortesía no le
 * preguntamos por qué no renovó. A admins, ninguno.
 *
 * Las respuestas llegan por /encuesta (enlace firmado, sin iniciar sesión) a
 * `exit_surveys`, se ven en /admin/encuestas y avisan al dueño (OWNER_EMAIL).
 */
const MAX_PER_RUN = 20;
/** Pausa entre envíos: Resend limita las peticiones por segundo. */
const PAUSE_MS = 600;

const surveyKey = (sub: { id: string; expiresAt: Date }) => `exit-survey:${sub.id}:${sub.expiresAt.toISOString()}`;

/** La misma variable que firma las sesiones (lib/session.ts); el enlace usa una clave derivada. */
const secret = () => process.env.SESSION_SECRET ?? 'dev-insecure-secret-change-me';

export interface ExitSurveyResult {
  due: number;
  sent: number;
  failed: number;
}

export async function notifyExitSurvey(now = new Date()): Promise<ExitSurveyResult> {
  const rows = await prisma.subscription.findMany({
    where: {
      plan: { not: 'free' },
      expiresAt: surveyWindow(now),
      user: {
        role: { not: 'admin' },
        payments: { some: { status: 'approved', amountPen: { gt: 0 } }, none: { status: 'pending' } },
      },
    },
    select: { id: true, userId: true, product: true, plan: true, expiresAt: true, annual: true, user: { select: { email: true, name: true } } },
  });
  const subs = rows.flatMap((s) => (s.expiresAt && !isAdminEmail(s.user.email) ? [{ ...s, expiresAt: s.expiresAt }] : []));
  if (subs.length === 0) return { due: 0, sent: 0, failed: 0 };

  const notified = await prisma.sentEmail.findMany({ where: { key: { in: subs.map(surveyKey) } }, select: { key: true } });
  const done = new Set(notified.map((n) => n.key));
  const byUser = new Map<string, typeof subs>();
  for (const sub of subs) {
    if (done.has(surveyKey(sub))) continue;
    byUser.set(sub.userId, [...(byUser.get(sub.userId) ?? []), sub]);
  }

  let sent = 0;
  let failed = 0;
  for (const [userId, userSubs] of [...byUser].slice(0, MAX_PER_RUN)) {
    // Se reclama antes de enviar: si el cron corre dos veces a la vez, solo uno manda.
    const keys = await claim(userSubs.map(surveyKey));
    const mine = userSubs.filter((s) => keys.includes(surveyKey(s)));
    if (mine.length === 0) continue;

    const { label, expiredAt } = expiredPlans(mine);
    const token = signSurveyToken({ userId, expiredAt, plans: label }, secret(), now);
    const { user } = mine[0];
    const email = exitSurveyEmail({
      name: user.name,
      subs: mine,
      reasonUrl: (reason) => panelUrl(`/encuesta?t=${token}&motivo=${reason}`),
    });

    await new Promise((r) => setTimeout(r, PAUSE_MS)); // también antes del primero: el cron acaba de mandar otros
    if (await sendEmail({ to: user.email, replyTo: contactEmail(), ...email })) {
      sent++;
    } else {
      failed++;
      await prisma.sentEmail.deleteMany({ where: { key: { in: keys } } }); // mañana se reintenta
    }
  }
  return { due: byUser.size, sent, failed };
}

/** Anota las claves que nadie anotó antes (ON CONFLICT DO NOTHING) y devuelve esas. */
async function claim(keys: string[]): Promise<string[]> {
  const claimed: string[] = [];
  for (const key of keys) {
    const { count } = await prisma.sentEmail.createMany({ data: [{ key }], skipDuplicates: true });
    if (count === 1) claimed.push(key);
  }
  return claimed;
}

/** Los datos del enlace de la encuesta, o null si no sirve. No lee la base. */
export function checkSurveyToken(token: string): SurveyTokenData | null {
  return verifySurveyToken(token, secret());
}

export type AnswerResult =
  | { ok: true; notice: EmailContent | null }
  | { ok: false; status: number; message: string };

/**
 * Guarda la respuesta (una por cliente y vencimiento: si vuelve a responder, se
 * actualiza). Devuelve el aviso para el dueño: con la primera respuesta y cuando
 * llega un comentario nuevo; cambiar de motivo no avisa otra vez.
 */
export async function recordExitSurvey(token: string, reason: ExitReason, comment?: string | null): Promise<AnswerResult> {
  const data = checkSurveyToken(token);
  if (!data) return { ok: false, status: 400, message: 'Este enlace ya no es válido.' };
  const user = await prisma.user.findUnique({ where: { id: data.userId }, select: { email: true, name: true } });
  if (!user) return { ok: false, status: 404, message: 'No encontramos tu cuenta.' };

  const text = comment?.trim() || null;
  const where = { userId_expiredAt: { userId: data.userId, expiredAt: data.expiredAt } };
  const before = await prisma.exitSurvey.findUnique({ where, select: { comment: true } });
  const update = { reason, ...(text ? { comment: text } : {}) };
  try {
    await prisma.exitSurvey.upsert({
      where,
      create: { userId: data.userId, expiredAt: data.expiredAt, plans: data.plans, reason, comment: text },
      update,
    });
  } catch (err) {
    // Dos respuestas a la vez (al abrir la página y al enviar): la segunda actualiza.
    if ((err as { code?: string }).code !== 'P2002') throw err;
    await prisma.exitSurvey.update({ where, data: update });
  }

  const isNew = !before;
  const newComment = text !== null && text !== before?.comment;
  return {
    ok: true,
    notice: isNew || newComment ? exitSurveyAnswerEmail({ user, plans: data.plans, reason, comment: text ?? before?.comment ?? null }) : null,
  };
}
