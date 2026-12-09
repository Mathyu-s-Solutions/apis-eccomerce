import type { ChartConfig } from '@/components/ui/chart';
import type { BarRow } from './bar-chart';
import { PRODUCT_NAME, type Product } from '@/lib/plans';

/**
 * Colores y filas comunes de los gráficos (sirve en el servidor y en el cliente).
 * Paletas validadas con el validador de dataviz sobre blanco: tres hues bien separados también
 * para daltonismo. El amarillo de Olva baja un paso (#F9B52F no se distingue del fondo); su
 * contraste sigue bajo 3:1, por eso cada gráfico lleva leyenda, tooltip y una tabla con los valores.
 */

/** Cada API con el color de su marca (la identidad sigue a la API en todos los gráficos). */
export const API_COLOR: Record<Product | 'other', string> = {
  shalom: '#EE2A2F',
  olva: '#E0A21F',
  sunat: '#0056AC',
  other: '#9AA3AF',
};

export const API_LABEL: Record<Product | 'other', string> = { ...PRODUCT_NAME, other: 'Otros' };

export function apiConfig(series: (Product | 'other')[]): ChartConfig {
  return Object.fromEntries(series.map((s) => [s, { label: API_LABEL[s], color: API_COLOR[s] }]));
}

/** Cómo terminó cada request: estos colores sí significan estado (bien, error del cliente, falla nuestra). */
export const OUTCOME_CONFIG: ChartConfig = {
  ok: { label: 'Bien', color: 'var(--accent)' },
  clientErrors: { label: 'Error del cliente (4xx)', color: '#F59E0B' },
  failures: { label: 'Falla nuestra', color: '#DC2626' },
};

const fmt = (opts: Intl.DateTimeFormatOptions) => {
  // Los días ya vienen en hora de Lima (YYYY-MM-DD): se formatean en UTC a mediodía.
  const f = new Intl.DateTimeFormat('es-PE', { ...opts, timeZone: 'UTC' });
  return (day: string) => f.format(new Date(`${day}T12:00:00Z`)).replace(/[\u00a0\u202f]/g, ' ');
};
export const dayShort = fmt({ day: 'numeric', month: 'short' });
const dayLong = fmt({ weekday: 'short', day: 'numeric', month: 'short' });

/** "lun., 7 dic." o "Hoy, 8 dic. (hasta el último tick)". */
export function dayTitle(day: string, isToday: boolean): string {
  return isToday ? `Hoy, ${dayShort(day)} (hasta el último tick)` : dayLong(day);
}

/** Una columna por día (el último es hoy), con una marca en el eje por semana contando desde hoy. */
export function dayRows<T extends { day: string }>(days: T[], values: (d: T) => Record<string, number>, note?: (d: T) => string | undefined): BarRow[] {
  const last = days.length - 1;
  return days.map((d, i) => ({
    key: d.day,
    tick: (last - i) % 7 === 0 ? (i === last ? 'Hoy' : dayShort(d.day)) : null,
    title: dayTitle(d.day, i === last),
    values: values(d),
    note: note?.(d),
  }));
}
