import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { notifyFeedback } from '@/lib/feedback';
import { notifyExitSurvey } from '@/lib/exit-survey';
import { notifyPlanExpiry } from '@/lib/plan-expiry';

export const maxDuration = 60;

/**
 * Cron diario de Vercel (vercel.json): avisa por correo a quien se le vence un
 * plan en 3 días y a quien ya se le venció, y pide feedback a los clientes de pago
 * (una semana después de su primer pago) y a los de prueba (3 días después de
 * registrarse, con los precios para que compren; lib/feedback.ts). A quien no renovó,
 * 7 días después del vencimiento, le pide el motivo (lib/exit-survey.ts). Vercel manda
 * `Authorization: Bearer $CRON_SECRET`; sin la variable, la ruta no existe.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ message: 'No encontrado' }, { status: 404 });

  const got = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${secret}`);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    return NextResponse.json({ message: 'No autorizado' }, { status: 401 });
  }

  const result = { ...(await notifyPlanExpiry()), feedback: await notifyFeedback(), exitSurvey: await notifyExitSurvey() };
  console.log(`[cron] plan-expiry ${JSON.stringify(result)}`);
  return NextResponse.json(result);
}
