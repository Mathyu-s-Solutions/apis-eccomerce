import 'server-only';
import { unstable_cache } from 'next/cache';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { isProduct, PRODUCTS, type Product } from './plans';
import { limaDay } from './renewal';

/**
 * Uso por día sacado del registro de requests (`api_requests`, lo escribe el backend).
 *
 * Neon gratis cobra el tiempo que la base está despierta. Los requests solo llegan a la base
 * en el tick (cada 30 min, a la :00 y :30: ver DeferredWrites en el backend), así que entre un
 * tick y el siguiente estos números no cambian: se calculan una vez por "turno" y quedan en la
 * caché de datos de Next hasta el siguiente. Recargar la página no vuelve a consultar.
 */

/** Días que guarda el backend (src/common/request-log). */
export const REQUEST_LOG_DAYS = 30;

const DAY_MS = 86_400_000;
export const TICK_MS = 30 * 60_000;
/** Minutos tras cada tick en que la otra instancia de Cloud Run todavía escribe lo suyo. */
export const FLUSH_MS = 5 * 60_000;

/** Turno de caché: empieza 5 min después de cada tick, cuando las dos instancias ya escribieron. */
export function usageSlot(now: number): number {
  return Math.floor((now - FLUSH_MS) / TICK_MS) * TICK_MS + FLUSH_MS;
}

/** Los últimos `days` días de Lima (YYYY-MM-DD), con hoy al final, y la medianoche de Lima del primero. */
export function limaDayKeys(now: Date, days = REQUEST_LOG_DAYS): { keys: string[]; since: Date } {
  const today = limaDay(now);
  const keys = Array.from({ length: days }, (_, i) => limaDay(new Date(Date.parse(`${today}T12:00:00Z`) - (days - 1 - i) * DAY_MS)));
  return { keys, since: new Date(Date.parse(`${keys[0]}T05:00:00Z`)) };
}

/** 5xx, el límite por minuto y los errores de un courier o SUNAT: problemas nuestros, no del cliente. */
export const FAILURE = Prisma.sql`(status >= 500 OR status = 429 OR (status >= 400 AND upstream IS NOT NULL))`;

/** Serie por API, o "otros" (rutas que no existen, sin API). */
export type UsageSeries = Product | 'other';
export const USAGE_SERIES: UsageSeries[] = [...PRODUCTS, 'other'];

export interface DailyUsage {
  /** YYYY-MM-DD en Lima. */
  day: string;
  requests: Record<UsageSeries, number>;
  /** Salieron bien (menos de 400). */
  ok: number;
  /** 4xx del cliente (una guía que no existe, un dato mal escrito). */
  clientErrors: number;
  /** Fallas nuestras (ver FAILURE). */
  failures: number;
}

export const emptySeries = (): Record<UsageSeries, number> => ({ shalom: 0, olva: 0, sunat: 0, other: 0 });

async function loadClientDaily(userId: string): Promise<DailyUsage[]> {
  const { keys, since } = limaDayKeys(new Date());
  const rows = await prisma.$queryRaw<{ day: string; product: string | null; ok: number; clientErrors: number; failures: number }[]>`
    SELECT to_char(created_at - interval '5 hours', 'YYYY-MM-DD') AS day, product,
           (count(*) FILTER (WHERE status < 400))::int AS ok,
           (count(*) FILTER (WHERE status >= 400 AND NOT ${FAILURE}))::int AS "clientErrors",
           (count(*) FILTER (WHERE ${FAILURE}))::int AS failures
    FROM api_requests
    WHERE user_id = ${userId} AND created_at >= ${since}
    GROUP BY 1, 2`;
  const byDay = new Map(keys.map((day) => [day, { day, requests: emptySeries(), ok: 0, clientErrors: 0, failures: 0 } as DailyUsage]));
  for (const r of rows) {
    const d = byDay.get(r.day);
    if (!d) continue;
    d.requests[r.product && isProduct(r.product) ? r.product : 'other'] += r.ok + r.clientErrors + r.failures;
    d.ok += r.ok;
    d.clientErrors += r.clientErrors;
    d.failures += r.failures;
  }
  return [...byDay.values()];
}

// El turno va en los argumentos (es parte de la clave): uno por cliente cada media hora, como mucho.
// `revalidate` es mayor que un turno para que nunca se recalcule por detrás. Los errores no se guardan.
const cachedClientDaily = unstable_cache(
  (userId: string, slot: number) => {
    void slot; // solo entra en la clave de la caché
    return loadClientDaily(userId);
  },
  ['client-daily-v1'],
  { revalidate: (2 * TICK_MS) / 1000 },
);

/** Requests por día de un cliente en los últimos 30 días. Quien llama ya verificó quién es. */
export function getClientDaily(userId: string, now = Date.now()): Promise<DailyUsage[]> {
  return cachedClientDaily(userId, usageSlot(now));
}
