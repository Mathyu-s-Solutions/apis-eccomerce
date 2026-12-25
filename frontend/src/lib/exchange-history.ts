/**
 * Historial del tipo de cambio SBS de los meses cerrados, guardado en el repo
 * (src/data/exchange-history.json, lo genera scripts/exchange-history.mjs desde el BCRP).
 * Un mes cerrado ya no cambia: así sus páginas no dependen de que el BCRP responda ni de una
 * copia en caché, que se pierde cuando cambia el código. Sin imports de Next para probarlo
 * con node --test.
 */
import type { DayRate } from './exchange-rate-fallback';

/** [fecha AAAA-MM-DD, dólar compra, dólar venta, euro compra, euro venta] */
export type HistoryRow = [string, number | null, number | null, number | null, number | null];

export interface ExchangeHistory {
  /** Primer mes incluido, AAAA-MM. */
  from: string;
  /** Último mes incluido (completo), AAAA-MM. */
  until: string;
  days: HistoryRow[];
}

const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

/** Los días del mes si el historial lo cubre; `null` si no (se pide al BCRP como antes). */
export function historyMonth(history: ExchangeHistory, year: number, month: number): DayRate[] | null {
  const key = monthKey(year, month);
  if (!history.days.length || key < history.from || key > history.until) return null;
  return history.days
    .filter(([date]) => date.startsWith(`${key}-`))
    .map(([date, usdBuy, usdSell, eurBuy, eurSell]) => ({ date, usdBuy, usdSell, eurBuy, eurSell }));
}
