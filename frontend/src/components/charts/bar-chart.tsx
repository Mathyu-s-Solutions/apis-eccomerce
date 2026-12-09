'use client';

import { Bar, BarChart as RechartsBarChart, BarStack, CartesianGrid, LabelList, XAxis, YAxis } from 'recharts';
import { axisNumber, ChartContainer, ChartLegendItems, ChartTooltip, ChartTooltipContent, niceMax, type ChartConfig } from '@/components/ui/chart';
import { cn, formatNumber, formatSoles } from '@/lib/utils';

/**
 * Columnas (apiladas si hay varias series) con Recharts. Todo llega ya calculado y en texto
 * desde el servidor (etiquetas del eje, título y nota del tooltip): a un componente de cliente
 * no se le pueden pasar funciones.
 */

export interface BarRow {
  /** Único por columna (el día, el mes). */
  key: string;
  /** Etiqueta del eje; null = sin etiqueta en esa columna. */
  tick: string | null;
  /** Título del tooltip y de la columna para lectores de pantalla. */
  title: string;
  /** Una línea más en el tooltip (p. ej. los errores de ese día). */
  note?: string;
  values: Record<string, number>;
}

export function BarChart({
  rows,
  config,
  unit,
  money = false,
  height = 220,
  labelLast = false,
  legend = true,
  className,
  ariaLabel,
}: {
  rows: BarRow[];
  /** Series de abajo hacia arriba en la pila, con su nombre y color. */
  config: ChartConfig;
  unit?: string;
  /** Valores en soles. */
  money?: boolean;
  height?: number;
  /** Escribe el valor de la última columna sobre ella (el periodo en curso). */
  labelLast?: boolean;
  /** Leyenda arriba (solo con más de una serie). */
  legend?: boolean;
  className?: string;
  /** Qué muestra el gráfico, para lectores de pantalla (los valores van en el tooltip y en tablas). */
  ariaLabel: string;
}) {
  const keys = Object.keys(config);
  const data = rows.map((r) => ({ ...r.values, key: r.key, tick: r.tick, title: r.title, note: r.note, total: keys.reduce((s, k) => s + (r.values[k] ?? 0), 0) }));
  const top = niceMax(Math.max(0, ...data.map((d) => d.total)));
  const ticks = new Map(rows.map((r) => [r.key, r.tick ?? '']));
  const format = money ? formatSoles : formatNumber;
  const dense = rows.length > 14;
  const last = rows.length - 1;

  return (
    <figure className={cn('min-w-0', className)} aria-label={ariaLabel}>
      {legend && keys.length > 1 && <ChartLegendItems config={config} className="mb-3" />}
      <ChartContainer config={config} style={{ height }}>
        <RechartsBarChart data={data} margin={{ top: labelLast ? 22 : 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={dense ? '18%' : '30%'}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="key"
            tickLine={false}
            axisLine={false}
            interval={0}
            tickMargin={8}
            tickFormatter={(k: string) => ticks.get(k) ?? ''}
          />
          <YAxis
            width={money ? 58 : 44}
            tickLine={false}
            axisLine={false}
            domain={[0, top]}
            ticks={[0, top / 2, top]}
            tickFormatter={(v: number) => (money ? formatSoles(v) : axisNumber(v))}
          />
          <ChartTooltip
            cursor={{ fill: 'var(--surface)' }}
            content={(props) => (
              <ChartTooltipContent
                {...props}
                unit={unit}
                valueFormatter={format}
                titleOf={(row) => String(row?.title ?? '')}
                footer={(row) => (row.note ? String(row.note) : null)}
              />
            )}
          />
          <BarStack radius={[4, 4, 0, 0]}>
            {keys.map((k, i) => (
              // El borde del color de la tarjeta deja 2 px de aire entre los segmentos de una pila.
              <Bar key={k} dataKey={k} fill={`var(--color-${k})`} maxBarSize={24} stroke="#fff" strokeWidth={keys.length > 1 ? 1 : 0} animationDuration={500}>
                {labelLast && i === keys.length - 1 && (
                  <LabelList
                    dataKey="total"
                    content={(p) =>
                      p.index === last && Number(p.value) > 0 ? (
                        <text x={Number(p.x) + Number(p.width) / 2} y={Number(p.y) - 8} textAnchor="middle" className="fill-[var(--foreground)] text-[11px] font-semibold tabular-nums">
                          {format(Number(p.value))}
                        </text>
                      ) : null
                    }
                  />
                )}
              </Bar>
            ))}
          </BarStack>
        </RechartsBarChart>
      </ChartContainer>
    </figure>
  );
}
