'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2 } from 'lucide-react';
import { EXIT_REASONS, exitReasonLabel, type ExitReason } from '@/lib/exit-reasons';
import { cn } from '@/lib/utils';
import { Alert, Card, Label, Textarea } from '@/components/ui/primitives';
import { Button } from '@/components/ui/button';

type State = 'idle' | 'saving' | 'saved' | 'done';

/**
 * Formulario de la encuesta de salida (/encuesta). El motivo del botón del correo se
 * guarda al abrir la página; aquí puede cambiarlo y dejar un comentario. Se guarda
 * desde el navegador y no al pedir la página: los revisores de enlaces de algunos
 * correos abren los links sin ejecutar JavaScript, y así no cuentan como respuesta.
 */
export function ExitSurveyForm({ token, plans, initialReason }: { token: string; plans: string; initialReason: ExitReason | null }) {
  const [reason, setReason] = useState<ExitReason | null>(initialReason);
  const [comment, setComment] = useState('');
  const [state, setState] = useState<State>(initialReason ? 'saving' : 'idle');
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!initialReason || started.current) return;
    started.current = true;
    void save(token, { reason: initialReason }).then((message) => {
      setError(message);
      setState(message ? 'idle' : 'saved');
    });
  }, [initialReason, token]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!reason) return;
    setState('saving');
    const message = await save(token, { reason, comment });
    setError(message);
    setState(message ? 'idle' : 'done');
  }

  if (state === 'done') {
    return (
      <Card className="w-full max-w-md p-7 text-center">
        <CheckCircle2 className="mx-auto text-green-600" size={36} />
        <h1 className="mt-3 text-lg font-semibold">¡Gracias por contarnos!</h1>
        <p className="mt-2 text-sm text-[var(--muted)]">Leemos cada respuesta y nos ayuda a decidir qué mejorar.</p>
        <p className="mt-4 text-sm">
          Si cambias de opinión, puedes{' '}
          <Link href="/dashboard/billing" className="font-medium text-[var(--accent)] hover:underline">renovar desde tu panel</Link>{' '}
          cuando quieras.
        </p>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md p-7">
      <h1 className="text-lg font-semibold">¿Por qué no renovaste?</h1>
      <p className="mt-1 text-sm text-[var(--muted)]">{plans}</p>

      {state === 'saved' && initialReason && (
        <div className="mt-4">
          <Alert tone="success">Gracias, anotamos tu respuesta: «{exitReasonLabel(initialReason)}». Si quieres, cuéntanos algo más.</Alert>
        </div>
      )}
      {error && (
        <div className="mt-4">
          <Alert tone="error">{error}</Alert>
        </div>
      )}

      <form onSubmit={submit} className="mt-5 space-y-5">
        <fieldset className="space-y-2">
          <legend className="sr-only">Motivo</legend>
          {EXIT_REASONS.map((r) => (
            <label
              key={r.id}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm transition-colors',
                reason === r.id ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium' : 'border-[var(--border)] hover:bg-[var(--surface)]',
              )}
            >
              <input type="radio" name="reason" value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} className="accent-[var(--accent)]" />
              {r.label}
            </label>
          ))}
        </fieldset>
        <div>
          <Label htmlFor="exit-comment">¿Qué tendríamos que mejorar para que vuelvas? (opcional)</Label>
          <Textarea id="exit-comment" rows={4} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </div>
        <Button type="submit" className="w-full" disabled={!reason || state === 'saving'}>
          {state === 'saving' ? 'Guardando…' : 'Enviar'}
        </Button>
      </form>
    </Card>
  );
}

/** Guarda la respuesta. Devuelve el mensaje de error, o null si se guardó. */
async function save(token: string, body: { reason: ExitReason; comment?: string }): Promise<string | null> {
  const res = await fetch('/api/encuesta', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ t: token, ...body }),
  }).catch(() => null);
  if (res?.ok) return null;
  const data = res ? ((await res.json().catch(() => null)) as { message?: string } | null) : null;
  return data?.message ?? 'No pudimos guardar tu respuesta. Inténtalo de nuevo en un momento.';
}
