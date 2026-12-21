import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Piezas de la encuesta de salida (lib/exit-survey.ts) que no dependen de Next ni de
 * la base: cuándo toca el correo y el enlace firmado. Se prueban con `node --test`
 * (test/exit-survey.test.mjs), por eso solo importan módulos de Node.
 */

const DAY_MS = 86_400_000;
/** Días después del vencimiento: antes, quien solo se atrasó con el Yape todavía renueva. */
export const SURVEY_AFTER_DAYS = 7;
/** Margen del cron diario: si un día falla Resend, se reintenta al siguiente (como los avisos de vencimiento). */
export const SURVEY_RETRY_DAYS = 3;
/** Cuánto sirve el enlace de la encuesta. */
export const TOKEN_TTL_DAYS = 60;

/**
 * Vencimientos a los que toca pedir la encuesta: entre 10 y 7 días atrás. Con el cron
 * a las 8:00 de Lima sale el día 7; los vencimientos más viejos no la reciben (así, al
 * publicarla, no les llega de golpe a quienes se fueron hace meses).
 */
export function surveyWindow(now: Date): { gt: Date; lte: Date } {
  const lte = new Date(now.getTime() - SURVEY_AFTER_DAYS * DAY_MS);
  return { gt: new Date(lte.getTime() - SURVEY_RETRY_DAYS * DAY_MS), lte };
}

export interface SurveyTokenData {
  userId: string;
  /** El vencimiento que originó la encuesta (el último de los planes del correo). */
  expiredAt: Date;
  /** Los planes del correo, como se le mostraron ("Shalom Plataforma"). */
  plans: string;
}

// La clave sale de SESSION_SECRET pero no es la misma: un enlace de la encuesta nunca sirve como sesión.
function key(secret: string): Buffer {
  return createHash('sha256').update(`exit-survey:${secret}`).digest();
}

function mac(body: string, secret: string): string {
  return createHmac('sha256', key(secret)).update(body).digest('base64url');
}

/** Enlace firmado para responder sin iniciar sesión: `<datos>.<firma>`, ambos en base64url. */
export function signSurveyToken(data: SurveyTokenData, secret: string, now = new Date()): string {
  const body = Buffer.from(
    JSON.stringify({ u: data.userId, e: data.expiredAt.getTime(), p: data.plans, x: now.getTime() + TOKEN_TTL_DAYS * DAY_MS }),
  ).toString('base64url');
  return `${body}.${mac(body, secret)}`;
}

/** Los datos del enlace, o null si no es nuestro, lo cambiaron o ya venció. */
export function verifySurveyToken(token: string, secret: string, now = new Date()): SurveyTokenData | null {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, got] = parts;
  const expected = Buffer.from(mac(body, secret));
  const given = Buffer.from(got);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof data.u !== 'string' || typeof data.e !== 'number' || typeof data.p !== 'string' || typeof data.x !== 'number') return null;
    if (data.x <= now.getTime()) return null;
    return { userId: data.u, expiredAt: new Date(data.e), plans: data.p };
  } catch {
    return null;
  }
}
