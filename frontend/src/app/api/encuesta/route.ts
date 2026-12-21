import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import { notifyOwner } from '@/lib/email';
import { isExitReason } from '@/lib/exit-reasons';
import { recordExitSurvey } from '@/lib/exit-survey';

/**
 * Respuesta a la encuesta de salida (/encuesta). Sin sesión: la identifica el enlace
 * firmado del correo (lib/exit-survey.ts). El aviso al dueño sale después de responder.
 */
const Body = z.object({
  t: z.string().min(1).max(2000),
  reason: z.string(),
  comment: z.string().max(1000).optional(),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: 'Respuesta inválida' }, { status: 400 });
  const { t, reason, comment } = parsed.data;
  if (!isExitReason(reason)) return NextResponse.json({ message: 'Elige un motivo' }, { status: 400 });

  const result = await recordExitSurvey(t, reason, comment);
  if (!result.ok) return NextResponse.json({ message: result.message }, { status: result.status });

  const { notice } = result;
  if (notice) after(() => notifyOwner(notice.subject, notice.html));
  return NextResponse.json({ ok: true });
}
