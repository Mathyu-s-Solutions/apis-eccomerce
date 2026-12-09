import { BarChart } from '@/components/charts/bar-chart';
import { formatSoles } from '@/lib/utils';

/** "nov." en hora de Lima (el mes empieza a medianoche de Lima). */
const monthShort = (iso: string) => new Intl.DateTimeFormat('es-PE', { month: 'short', timeZone: 'America/Lima' }).format(new Date(iso));
const monthLong = (iso: string) => new Intl.DateTimeFormat('es-PE', { month: 'long', year: 'numeric', timeZone: 'America/Lima' }).format(new Date(iso));

/**
 * Ingresos aprobados por mes (una serie: sin leyenda, el título de la tarjeta la nombra).
 * El mes en curso lleva su monto encima; el resto, en el tooltip.
 */
export function RevenueChart({ series }: { series: { month: string; total: number }[] }) {
  const last = series.length - 1;
  return (
    <BarChart
      className="mt-6"
      height={170}
      money
      labelLast
      ariaLabel={`Ingresos por mes: ${series.map((s) => `${monthLong(s.month)} ${formatSoles(s.total)}`).join(', ')}`}
      config={{ total: { label: 'Ingresos', color: 'var(--accent)' } }}
      rows={series.map((s, i) => ({
        key: s.month,
        tick: monthShort(s.month),
        title: `${monthLong(s.month)}${i === last ? ' (en curso)' : ''}`,
        values: { total: s.total },
      }))}
    />
  );
}
