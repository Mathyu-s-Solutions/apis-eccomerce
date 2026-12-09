'use client';

import { useId } from 'react';
import { Area, AreaChart } from 'recharts';
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { formatNumber } from '@/lib/utils';

/**
 * Tendencia chica para una tarjeta de cifras: una sola serie, sin ejes (la cifra grande de la
 * tarjeta es el dato; esto muestra la forma). Línea de 2 px y un velo del 10%; el tooltip da
 * el valor de cada punto.
 */
export function TrendArea({
  points,
  unit,
  color = 'var(--accent)',
  height = 56,
  ariaLabel,
}: {
  points: { key: string; title: string; value: number }[];
  unit?: string;
  color?: string;
  height?: number;
  ariaLabel: string;
}) {
  // Un id por gráfico: el degradado de uno no pisa al de otro en la misma página.
  const fill = `trend-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <figure className="mt-4 -mx-1" aria-label={ariaLabel}>
      <ChartContainer config={{ value: { label: unit ?? '', color } }} style={{ height }}>
        <AreaChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
          <defs>
            <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-value)" stopOpacity={0.18} />
              <stop offset="100%" stopColor="var(--color-value)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <ChartTooltip
            cursor={{ stroke: 'var(--border)' }}
            content={(props) => <ChartTooltipContent {...props} unit={unit} valueFormatter={formatNumber} titleOf={(row) => String(row?.title ?? '')} />}
          />
          <Area
            dataKey="value"
            type="monotone"
            stroke="var(--color-value)"
            strokeWidth={2}
            fill={`url(#${fill})`}
            dot={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }}
            animationDuration={500}
          />
        </AreaChart>
      </ChartContainer>
    </figure>
  );
}
