'use client';

import * as React from 'react';
import { ResponsiveContainer, Tooltip, type TooltipContentProps } from 'recharts';
import { cn, formatNumber } from '@/lib/utils';

/**
 * Gráficos al estilo de shadcn/ui charts: Recharts con un `config` que nombra y colorea cada
 * serie. Los colores llegan como variables CSS (`--color-<clave>`), así que las marcas usan
 * `fill="var(--color-shalom)"` y el tooltip y la leyenda los leen del mismo config.
 *
 * Reglas de la casa (todas las páginas): una sola escala, barras finas con el extremo
 * redondeado y la base recta, grilla de líneas finas, texto en los colores de texto (nunca en
 * el de la serie), leyenda desde 2 series, y el tooltip muestra primero el valor.
 */

export type ChartConfig = Record<string, { label: string; color?: string }>;

const ChartContext = React.createContext<ChartConfig | null>(null);

function useChartConfig(): ChartConfig {
  const config = React.useContext(ChartContext);
  if (!config) throw new Error('useChartConfig va dentro de <ChartContainer>');
  return config;
}

export function ChartContainer({
  config,
  className,
  style,
  children,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & { config: ChartConfig; children: React.ReactElement }) {
  const vars = Object.fromEntries(Object.entries(config).flatMap(([key, c]) => (c.color ? [[`--color-${key}`, c.color]] : [])));
  return (
    <ChartContext.Provider value={config}>
      <div
        data-slot="chart"
        style={{ ...vars, ...style } as React.CSSProperties}
        className={cn(
          'relative w-full text-xs',
          '[&_.recharts-cartesian-axis-tick_text]:fill-[var(--muted)] [&_.recharts-cartesian-grid_line]:stroke-[var(--border)]',
          '[&_.recharts-rectangle.recharts-tooltip-cursor]:fill-[var(--surface)] [&_.recharts-curve.recharts-tooltip-cursor]:stroke-[var(--border)]',
          '[&_.recharts-layer]:outline-none [&_.recharts-sector]:outline-none [&_.recharts-surface]:outline-none',
          className,
        )}
        {...props}
      >
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 1 }}>
          {children}
        </ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
}

/** Leyenda (HTML, arriba del gráfico): un cuadrito del color de la serie y su nombre en color de texto. */
export function ChartLegend({ keys, className }: { keys?: string[]; className?: string }) {
  const config = useChartConfig();
  return <ChartLegendItems config={config} keys={keys} className={className} />;
}

/** La misma leyenda fuera del contenedor (p. ej. en el encabezado de la tarjeta). */
export function ChartLegendItems({ config, keys, className }: { config: ChartConfig; keys?: string[]; className?: string }) {
  return (
    <ul className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]', className)}>
      {(keys ?? Object.keys(config)).map((key) => (
        <li key={key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: config[key]?.color }} />
          {config[key]?.label ?? key}
        </li>
      ))}
    </ul>
  );
}

export const ChartTooltip = Tooltip;

/**
 * Contenido del tooltip: el título (fecha, mes), el total si hay varias series y una fila por
 * serie con su raya de color, el valor primero. `footer` agrega una línea (p. ej. errores).
 */
export function ChartTooltipContent({
  active,
  payload,
  label,
  titleOf,
  valueFormatter = formatNumber,
  unit,
  total = true,
  hideZero = false,
  footer,
}: Partial<TooltipContentProps> & {
  /** El título del tooltip a partir de la fila de datos (por defecto, la etiqueta del eje). */
  titleOf?: (row: Record<string, unknown> | undefined) => React.ReactNode;
  valueFormatter?: (value: number) => string;
  /** "requests", "consultas": va junto al total. */
  unit?: string;
  /** Mostrar la suma de las series (solo con más de una). */
  total?: boolean;
  hideZero?: boolean;
  footer?: (row: Record<string, unknown>) => React.ReactNode;
}) {
  const config = useChartConfig();
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload as Record<string, unknown> | undefined;
  const items = payload.filter((p) => !hideZero || Number(p.value) !== 0);
  const sum = payload.reduce((s, p) => s + (Number(p.value) || 0), 0);
  const many = payload.length > 1;
  return (
    <div className="min-w-40 rounded-xl border border-[var(--border)] bg-white px-3 py-2.5 text-xs shadow-lg shadow-black/5">
      <p className="font-medium text-[var(--foreground)]">{titleOf ? titleOf(row) : label}</p>
      {many && total && (
        <p className="mt-1 text-sm font-semibold tabular-nums">
          {valueFormatter(sum)} {unit && <span className="text-xs font-normal text-[var(--muted)]">{unit}</span>}
        </p>
      )}
      <ul className={cn('space-y-1', many && total ? 'mt-1.5 border-t border-[var(--border)] pt-1.5' : 'mt-1')}>
        {[...items].reverse().map((p) => {
          const key = String(p.dataKey ?? p.name);
          return (
            <li key={key} className="flex items-center gap-2">
              <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: config[key]?.color ?? p.color }} />
              <span className="font-semibold tabular-nums text-[var(--foreground)]">{valueFormatter(Number(p.value) || 0)}</span>
              <span className="text-[var(--muted)]">{many ? (config[key]?.label ?? key) : unit}</span>
            </li>
          );
        })}
      </ul>
      {footer && row && <div className="mt-1.5 text-[var(--muted)]">{footer(row)}</div>}
    </div>
  );
}

/** Tope redondo del eje: 1, 2 o 5 × 10^k (las marcas del eje caen en números limpios). */
export function niceMax(value: number): number {
  if (value <= 0) return 10;
  const pow = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((m) => m * pow).find((n) => n >= value)!;
}

/** Números del eje: completos hasta 9.999, compactos desde 10.000 ("12 mil"). */
export function axisNumber(n: number): string {
  if (Math.abs(n) < 10_000) return formatNumber(n);
  // Sin los espacios Unicode de "10 mil": el servidor y el navegador no ponen el mismo (hidratación).
  return new Intl.NumberFormat('es-PE', { notation: 'compact', maximumFractionDigits: 1 }).format(n).replace(/[\u00a0\u202f]/g, ' ');
}
