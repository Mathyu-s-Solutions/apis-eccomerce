import type { Metadata } from 'next';
import Link from 'next/link';
import { listExitSurveys } from '@/lib/admin';
import { EXIT_REASONS, exitReasonLabel } from '@/lib/exit-reasons';
import { formatDate, formatDateTime } from '@/lib/utils';
import { Badge, Card } from '@/components/ui/primitives';
import { Avatar, Empty, PageHeader } from '@/components/admin/parts';

export const metadata: Metadata = { title: 'Encuestas' };

export default async function AdminExitSurveysPage() {
  const surveys = await listExitSurveys();
  const counts = EXIT_REASONS.map((r) => ({ ...r, count: surveys.filter((s) => s.reason === r.id).length }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Encuestas de salida"
        description="Por qué no renovaron. El correo sale 7 días después de que vence un plan de pago sin renovar, y te llega un aviso con cada respuesta."
      />

      {surveys.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {counts.map((c) => (
            <Badge key={c.id} tone={c.count > 0 ? 'accent' : 'neutral'}>
              {c.label}: {c.count}
            </Badge>
          ))}
        </div>
      )}

      <Card className="divide-y divide-[var(--border)] overflow-hidden">
        {surveys.length === 0 ? (
          <Empty>Todavía no hay respuestas.</Empty>
        ) : (
          surveys.map((s) => (
            <div key={s.id} className="flex gap-3 p-4">
              <Avatar name={s.name} email={s.email} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link href={`/admin/clients/${s.userId}`} className="truncate font-medium hover:underline">
                    {s.name ?? s.email}
                  </Link>
                  <Badge tone="warning">{exitReasonLabel(s.reason)}</Badge>
                </div>
                <p className="text-sm text-[var(--muted)]">
                  {s.plans} · venció el {formatDate(s.expiredAt)} · respondió el {formatDateTime(s.createdAt)}
                </p>
                {s.comment && <p className="mt-2 whitespace-pre-line text-sm">{s.comment}</p>}
              </div>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}
