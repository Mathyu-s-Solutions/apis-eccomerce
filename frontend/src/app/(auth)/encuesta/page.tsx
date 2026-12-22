import type { Metadata } from 'next';
import { isExitReason } from '@/lib/exit-reasons';
import { checkSurveyToken } from '@/lib/exit-survey';
import { NO_INDEX } from '@/lib/seo';
import { formatPhone, SUPPORT_WHATSAPP, supportWhatsappHref } from '@/lib/whatsapp';
import { Card } from '@/components/ui/primitives';
import { ExitSurveyForm } from '@/components/exit-survey-form';

export const metadata: Metadata = { title: 'Encuesta', robots: NO_INDEX };

/**
 * Encuesta de salida: llega desde los botones del correo (lib/exit-survey.ts) con el
 * enlace firmado (?t=) y el motivo elegido (?motivo=). Abrir la página no lee la base;
 * la respuesta la guarda el formulario (/api/encuesta).
 */
export default async function ExitSurveyPage({ searchParams }: { searchParams: Promise<{ t?: string | string[]; motivo?: string | string[] }> }) {
  const params = await searchParams;
  const token = typeof params.t === 'string' ? params.t : '';
  const reason = typeof params.motivo === 'string' && isExitReason(params.motivo) ? params.motivo : null;
  const survey = token ? checkSurveyToken(token) : null;

  if (!survey) {
    return (
      <Card className="w-full max-w-md p-7 text-center">
        <h1 className="text-lg font-semibold">Este enlace ya no es válido</h1>
        <p className="mt-2 text-sm text-[var(--muted)]">
          Si quieres contarnos algo, escríbenos por WhatsApp al{' '}
          <a href={supportWhatsappHref()} className="font-medium text-[var(--accent)] hover:underline">{formatPhone(SUPPORT_WHATSAPP)}</a>.
        </p>
      </Card>
    );
  }
  return <ExitSurveyForm token={token} plans={survey.plans} initialReason={reason} />;
}
