import { TrendingDown, TrendingUp } from 'lucide-react';
import type { UsageFlag } from '@/lib/admin-usage';
import type { Product } from '@/lib/plans';
import { cn, formatNumber } from '@/lib/utils';
import { Badge } from '@/components/ui/primitives';
import { ApiName } from './parts';

/** Piezas del dashboard de uso (sin estado: van en la página del servidor). */

export const percent = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)}%` : '—');

/** Cambio de la última semana contra la anterior, con flecha (el color no va solo). */
export function Trend({ now, before, className }: { now: number; before: number; className?: string }) {
  if (!now && !before) return <span className={cn('text-[var(--muted)]', className)}>—</span>;
  if (!before) return <span className={cn('font-medium text-green-700', className)}>nuevo</span>;
  const change = Math.round(((now - before) / before) * 100);
  if (change === 0) return <span className={cn('text-[var(--muted)]', className)}>igual</span>;
  const up = change > 0;
  return (
    <span className={cn('inline-flex items-center gap-0.5 font-medium tabular-nums', up ? 'text-green-700' : 'text-red-700', className)}>
      {up ? <TrendingUp size={13} aria-hidden /> : <TrendingDown size={13} aria-hidden />}
      {up ? '+' : '−'}{Math.abs(change)}%
    </span>
  );
}

/**
 * Requests por día en 30 días, en gris; la última semana y hoy en el color de acento (lo que
 * mira la tendencia). Decorativa: la fila ya dice los números.
 */
export function Sparkline({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const bar = 2;
  const gap = 1;
  const h = 20;
  return (
    <svg aria-hidden width={values.length * (bar + gap) - gap} height={h} className="shrink-0">
      {values.map((v, i) => {
        const height = v > 0 ? Math.max(2, (v / max) * h) : 0;
        return <rect key={i} x={i * (bar + gap)} y={h - height} width={bar} height={height} rx={0.5} fill={i >= values.length - 8 ?'var(--accent)' : '#C7CCD4'} />;
      })}
    </svg>
  );
}

/** Cuota del mes de una API: barra (acento; ámbar desde 80%, rojo al tope) y cifras. */
export function QuotaMeter({ product, used, limit }: { product: Product; used: number; limit: number | null }) {
  const ratio = limit ? used / limit : 0;
  const fill = ratio >= 1 ? 'bg-red-500' : ratio >= 0.8 ? 'bg-amber-500' : 'bg-[var(--accent)]';
  return (
    <div className="flex items-center gap-2 text-xs">
      <ApiName product={product} className="w-14 shrink-0 font-normal" />
      {limit ? (
        <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--accent-soft)]" aria-hidden>
          <span className={cn('block h-full rounded-full', fill)} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
        </span>
      ) : (
        <span className="w-16 shrink-0" aria-hidden />
      )}
      <span className="whitespace-nowrap tabular-nums text-[var(--muted)]">
        {formatNumber(used)}/{limit === null ? '∞' : formatNumber(limit)}
      </span>
    </div>
  );
}

const FLAGS: Record<UsageFlag, { label: string; tone: 'neutral' | 'warning' | 'danger'; title: string }> = {
  'no-quota': { label: 'Sin cuota', tone: 'danger', title: 'Ya gastó toda la cuota del mes en alguna API' },
  'near-limit': { label: 'Cerca del límite', tone: 'warning', title: 'Gastó 80% o más de la cuota del mes en alguna API' },
  failures: { label: 'Le fallamos', tone: 'danger', title: '10% o más de sus requests terminaron en 5xx, límite por minuto o error del courier/SUNAT' },
  'client-errors': { label: 'Muchos 4xx', tone: 'warning', title: '30% o más de sus requests son errores de su lado (guía que no existe, dato mal escrito): quizás necesita ayuda con la integración' },
  idle: { label: 'Sin uso esta semana', tone: 'warning', title: 'Usó la API en los últimos 30 días, pero nada en la última semana ni hoy' },
  'unused-keys': { label: 'Keys sin usar', tone: 'neutral', title: 'Creó keys pero no hizo ningún request en 30 días' },
};

export function FlagBadges({ flags }: { flags: UsageFlag[] }) {
  if (!flags.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <Badge key={f} tone={FLAGS[f].tone} className="px-2 py-0 text-[11px]">
          <span title={FLAGS[f].title}>{FLAGS[f].label}</span>
        </Badge>
      ))}
    </span>
  );
}

/** "hace 3 h", "hace 2 d". */
export function ago(iso: string | null, now: number): string {
  if (!iso) return '—';
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} d`;
}

export function ms(n: number | null): string {
  if (n === null) return '—';
  return n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`;
}
