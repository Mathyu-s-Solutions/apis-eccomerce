'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';

/**
 * Cuando el tipo de cambio de un mes no está en el historial guardado, no hay copia y el BCRP
 * no responde. La respuesta sigue siendo un error (5xx): Google lo toma como algo pasajero y
 * vuelve más tarde, en vez de indexar una página sin datos. A la persona se le explica qué pasa.
 */
export default function ExchangeMonthError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col items-start gap-5 px-4 py-16">
      <p className="text-sm font-semibold text-[var(--accent)]">Tipo de cambio</p>
      <h1 className="text-3xl font-bold tracking-tight">Este mes no está disponible en este momento</h1>
      <p className="max-w-2xl text-[var(--muted)]">
        El tipo de cambio sale de las series del BCRP, que ahora no está respondiendo. Vuelve a intentarlo en unos minutos. El de los últimos días
        hábiles sí está disponible.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button onClick={reset}>Reintentar</Button>
        <Link href="/tipo-de-cambio" className="inline-flex items-center px-2 font-semibold text-[var(--accent)] hover:underline">
          Ver el tipo de cambio de hoy
        </Link>
      </div>
    </div>
  );
}
