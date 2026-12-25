/**
 * Lo que no depende de Next ni de la base para el tipo de cambio de reserva (exchange-rate.ts):
 * elegir entre la copia del BCRP y lo que guardó la API, y recortar la ventana reciente.
 * Sin imports de Next para poder probarlo con node --test.
 */

export interface DayRate {
  /** AAAA-MM-DD */
  date: string;
  usdBuy: number | null;
  usdSell: number | null;
  eurBuy: number | null;
  eurSell: number | null;
}

/** Una fila de sunat_exchange_rates: la cotización de `quotedDate` que la API guardó. */
export interface StoredRow {
  quotedDate: string;
  currency: string;
  purchase: number | null;
  sale: number | null;
}

export const shift = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Primero el BCRP (o su copia guardada); si falla, lo que guardó la API. Si la reserva tampoco
 * tiene nada (o falla), se lanza el error del BCRP, como antes.
 */
export async function withFallback(primary: () => Promise<DayRate[]>, fallback: () => Promise<DayRate[]>): Promise<{ rates: DayRate[]; stored: boolean }> {
  try {
    return { rates: await primary(), stored: false };
  } catch (e) {
    const rates = await fallback().catch(() => [] as DayRate[]);
    if (rates.length) return { rates, stored: true };
    throw e;
  }
}

/** Filas de la API (una por moneda y día de cotización) → días, del más antiguo al más reciente. */
export function pivotStored(rows: StoredRow[]): DayRate[] {
  const days = new Map<string, DayRate>();
  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.quotedDate) || (r.purchase === null && r.sale === null)) continue;
    const day = days.get(r.quotedDate) ?? { date: r.quotedDate, usdBuy: null, usdSell: null, eurBuy: null, eurSell: null };
    if (r.currency === 'USD') Object.assign(day, { usdBuy: r.purchase, usdSell: r.sale });
    else if (r.currency === 'EUR') Object.assign(day, { eurBuy: r.purchase, eurSell: r.sale });
    else continue;
    days.set(r.quotedDate, day);
  }
  return [...days.values()].filter((d) => d.usdBuy !== null || d.usdSell !== null).sort((a, b) => a.date.localeCompare(b.date));
}

/** Los días entre `from` y `to` (ambos incluidos). */
export function inRange(rates: DayRate[], from: string, to: string): DayRate[] {
  return rates.filter((d) => d.date >= from && d.date <= to);
}

/**
 * Los últimos ~30 días hábiles hasta `today`. Si la copia es vieja (el BCRP lleva días sin
 * responder), igual se muestran sus últimos días en vez de nada.
 */
export function latestOf(rates: DayRate[], today: string): DayRate[] {
  const recent = inRange(rates, shift(today, -45), today);
  return recent.length ? recent : rates.slice(-30);
}
