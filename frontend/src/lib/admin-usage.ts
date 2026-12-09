import 'server-only';
import { unstable_cache } from 'next/cache';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { assertAdmin, loadClients, type ClientStatus } from './admin';
import { emptySeries, FAILURE, FLUSH_MS, limaDayKeys, TICK_MS, usageSlot, USAGE_SERIES, type UsageSeries } from './daily-usage';
import { currentPeriod } from './period';
import { freePlan, isProduct, PRODUCTS, type Product } from './plans';

/**
 * Dashboard de uso de la API (admin → Uso): cuánto llaman los clientes, a qué, con qué
 * errores y cuánta cuota gastan.
 *
 * Pensado para Neon gratis (100 CU-h al mes, se cobra el tiempo despierta):
 *  - Los requests se escriben en la base solo en el tick (a la :00 y :30, ver backend
 *    DeferredWrites), así que entre un tick y el siguiente los números no cambian. Todo se
 *    calcula de una vez (unas pocas agregaciones en paralelo, nada fila por fila) y queda en
 *    la caché de datos de Next/Vercel hasta el siguiente tick: recargar o volver a la página
 *    no consulta la base.
 *  - El resultado son agregados chicos (por día, cliente y API), no filas del registro.
 *  - Nada se refresca solo: ni polling ni revalidación en segundo plano (cada lectura con la
 *    base dormida la tiene encendida 5 min).
 */

/** Meses del gráfico de consumo (plan_usage guarda todo el historial). */
const MONTHS = 6;
const TOP_ENDPOINTS = 15;

export { USAGE_SERIES, type UsageSeries };

export interface UsageDay {
  /** YYYY-MM-DD en Lima. */
  day: string;
  requests: Record<UsageSeries, number>;
  failures: number;
  clientErrors: number;
}

export type UsageFlag = 'idle' | 'unused-keys' | 'near-limit' | 'no-quota' | 'client-errors' | 'failures';

export interface UsageClient {
  id: string;
  name: string | null;
  email: string;
  status: ClientStatus;
  /** Requests en los 30 días. */
  requests: number;
  /** Los 7 días completos hasta ayer y los 7 anteriores (la tendencia, sin el día a medias). */
  last7: number;
  prev7: number;
  failures: number;
  clientErrors: number;
  /** Requests por día, del más antiguo a hoy (30). */
  daily: number[];
  lastAt: string | null;
  activeKeys: number;
  /** Cuota del mes por API (exacta: plan_usage), de las APIs que tiene, usa o le llegan sus keys. */
  quota: { product: Product; used: number; limit: number | null }[];
  flags: UsageFlag[];
}

export interface UsageEndpoint {
  method: string;
  route: string;
  product: string | null;
  requests: number;
  clients: number;
  failures: number;
  clientErrors: number;
  units: number;
  /** Tiempo de respuesta de los que salieron bien (null: ninguno). */
  p50: number | null;
  p95: number | null;
}

export interface UsageDashboard {
  /** Cuándo se calculó. */
  generatedAt: string;
  /** Hasta dónde llegan los datos: el último tick (los requests de después siguen en memoria del backend). */
  dataUntil: string;
  /** Cuándo cambian: el siguiente turno. */
  nextUpdate: string;
  totals: {
    requests: number;
    failures: number;
    clientErrors: number;
    last7: number;
    prev7: number;
    /** Clientes con al menos un request en la última semana (o hoy) y en los 30 días. */
    active7: number;
    active30: number;
    /** Registrados que nunca hicieron nada visible: sin keys, sin plan, sin consumo. */
    dormant: number;
    /** Cuota cobrada este mes (periodo UTC, como la cuota) y fracción del mes ya pasada. */
    unitsMonth: number;
    unitsPrevMonth: number;
    monthElapsed: number;
  };
  days: UsageDay[];
  months: { period: string; units: Record<Product, number> }[];
  /** Requests por hora del día (Lima), 0-23, en los 30 días. */
  hours: number[];
  clients: UsageClient[];
  endpoints: UsageEndpoint[];
}

/** Inicio (UTC) del periodo de cuota YYYYMM desplazado `offset` meses. */
function periodStart(now: Date, offset = 0): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
}

async function loadUsage(slot: number): Promise<UsageDashboard> {
  const now = new Date();
  // 30 días de Lima completos, con hoy: el más antiguo empieza después del corte del registro.
  const { keys: dayKeys, since } = limaDayKeys(now);
  const periods = Array.from({ length: MONTHS }, (_, i) => currentPeriod(periodStart(now, i - MONTHS + 1)));

  const clients = await loadClients(now);
  const adminIds = clients.filter((c) => c.isAdmin).map((c) => c.id);
  const notAdmin = Prisma.sql`user_id IS NOT NULL AND user_id <> ALL(${adminIds}::text[])`;

  const [daily, endpoints, hourly, usage] = await Promise.all([
    prisma.$queryRaw<{ day: string; userId: string; product: string | null; requests: number; failures: number; clientErrors: number; lastAt: Date }[]>`
      SELECT to_char(created_at - interval '5 hours', 'YYYY-MM-DD') AS day, user_id AS "userId", product,
             count(*)::int AS requests,
             (count(*) FILTER (WHERE ${FAILURE}))::int AS failures,
             (count(*) FILTER (WHERE status >= 400 AND NOT ${FAILURE}))::int AS "clientErrors",
             max(created_at) AS "lastAt"
      FROM api_requests
      WHERE created_at >= ${since} AND ${notAdmin}
      GROUP BY 1, 2, 3`,
    prisma.$queryRaw<UsageEndpoint[]>`
      SELECT method, route, max(product) AS product,
             count(*)::int AS requests,
             count(DISTINCT user_id)::int AS clients,
             (count(*) FILTER (WHERE ${FAILURE}))::int AS failures,
             (count(*) FILTER (WHERE status >= 400 AND NOT ${FAILURE}))::int AS "clientErrors",
             coalesce(sum(units), 0)::int AS units,
             round(percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status < 400))::int AS p50,
             round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status < 400))::int AS p95
      FROM api_requests
      WHERE created_at >= ${since} AND ${notAdmin}
      GROUP BY method, route
      ORDER BY count(*) DESC
      LIMIT ${TOP_ENDPOINTS}`,
    prisma.$queryRaw<{ hour: number; requests: number }[]>`
      SELECT extract(hour FROM created_at - interval '5 hours')::int AS hour, count(*)::int AS requests
      FROM api_requests
      WHERE created_at >= ${since} AND ${notAdmin}
      GROUP BY 1`,
    prisma.planUsage.findMany({ where: { period: { in: periods } }, select: { userId: true, product: true, period: true, used: true } }),
  ]);

  const dayIndex = new Map(dayKeys.map((d, i) => [d, i]));
  const days: UsageDay[] = dayKeys.map((day) => ({ day, requests: emptySeries(), failures: 0, clientErrors: 0 }));
  const perClient = new Map<string, { daily: number[]; failures: number; clientErrors: number; lastAt: number }>();
  for (const r of daily) {
    const i = dayIndex.get(r.day);
    if (i === undefined) continue;
    const series: UsageSeries = r.product && isProduct(r.product) ? r.product : 'other';
    days[i].requests[series] += r.requests;
    days[i].failures += r.failures;
    days[i].clientErrors += r.clientErrors;
    let c = perClient.get(r.userId);
    if (!c) perClient.set(r.userId, (c = { daily: new Array<number>(dayKeys.length).fill(0), failures: 0, clientErrors: 0, lastAt: 0 }));
    c.daily[i] += r.requests;
    c.failures += r.failures;
    c.clientErrors += r.clientErrors;
    c.lastAt = Math.max(c.lastAt, new Date(r.lastAt).getTime());
  }

  // Semana: los 7 días completos hasta ayer contra los 7 de antes (hoy va a medias). Activo:
  // algo en esa semana o hoy (así "sin uso" nunca contradice la tendencia).
  const n = dayKeys.length;
  const sum = (xs: number[], from: number, to: number) => xs.slice(from, to).reduce((a, b) => a + b, 0);
  const lastWeek = (xs: number[]) => sum(xs, n - 8, n - 1);
  const prevWeek = (xs: number[]) => sum(xs, n - 15, n - 8);
  const recent = (xs: number[]) => sum(xs, n - 8, n) > 0;

  const usageClients: UsageClient[] = [];
  let dormant = 0;
  for (const client of clients) {
    if (client.isAdmin) continue;
    const c = perClient.get(client.id);
    const requests = c ? sum(c.daily, 0, n) : 0;
    const quota = PRODUCTS.flatMap((product) => {
      const sub = client.subs.find((s) => s.product === product && s.active);
      const used = client.used[product] ?? 0;
      // Las APIs de su plan, las que gastó y a las que llegan sus keys.
      if (!sub && !used && !client.keyProducts.includes(product)) return [];
      return [{ product, used, limit: sub ? sub.monthlyLimit : freePlan(product).monthlyLimit }];
    });
    const usedMonth = quota.reduce((s, q) => s + q.used, 0);
    if (!requests && !usedMonth && !client.activeKeys && client.status === 'trial') {
      dormant++;
      continue;
    }
    const flags: UsageFlag[] = [];
    if (c && !recent(c.daily)) flags.push('idle');
    if (!requests && !usedMonth && client.activeKeys) flags.push('unused-keys');
    if (quota.some((q) => q.limit !== null && q.limit > 0 && q.used >= q.limit)) flags.push('no-quota');
    else if (quota.some((q) => q.limit !== null && q.limit > 0 && q.used / q.limit >= 0.8)) flags.push('near-limit');
    if (c && requests >= 20 && c.clientErrors / requests >= 0.3) flags.push('client-errors');
    if (c && c.failures >= 5 && c.failures / requests >= 0.1) flags.push('failures');
    usageClients.push({
      id: client.id,
      name: client.name,
      email: client.email,
      status: client.status,
      requests,
      last7: c ? lastWeek(c.daily) : 0,
      prev7: c ? prevWeek(c.daily) : 0,
      failures: c?.failures ?? 0,
      clientErrors: c?.clientErrors ?? 0,
      daily: c?.daily ?? new Array<number>(n).fill(0),
      lastAt: c?.lastAt ? new Date(c.lastAt).toISOString() : null,
      activeKeys: client.activeKeys,
      quota,
      flags,
    });
  }
  usageClients.sort(
    (a, b) => b.requests - a.requests || b.quota.reduce((s, q) => s + q.used, 0) - a.quota.reduce((s, q) => s + q.used, 0) || (a.name ?? a.email).localeCompare(b.name ?? b.email),
  );

  const customers = new Set(clients.filter((c) => !c.isAdmin).map((c) => c.id));
  const months = periods.map((period) => {
    const units = { shalom: 0, olva: 0, sunat: 0 } as Record<Product, number>;
    for (const u of usage) if (u.period === period && customers.has(u.userId) && isProduct(u.product)) units[u.product] += u.used;
    return { period, units };
  });
  const monthUnits = (m: { units: Record<Product, number> }) => PRODUCTS.reduce((s, p) => s + m.units[p], 0);
  const monthStart = periodStart(now).getTime();
  const total = (pick: (d: UsageDay) => number) => days.reduce((s, d) => s + pick(d), 0);
  const allDaily = days.map((d) => USAGE_SERIES.reduce((s, k) => s + d.requests[k], 0));
  const hours = new Array<number>(24).fill(0);
  for (const h of hourly) if (h.hour >= 0 && h.hour < 24) hours[h.hour] = h.requests;

  return {
    generatedAt: now.toISOString(),
    dataUntil: new Date(slot - FLUSH_MS).toISOString(),
    nextUpdate: new Date(slot + TICK_MS).toISOString(),
    totals: {
      requests: sum(allDaily, 0, n),
      failures: total((d) => d.failures),
      clientErrors: total((d) => d.clientErrors),
      last7: lastWeek(allDaily),
      prev7: prevWeek(allDaily),
      active7: usageClients.filter((c) => recent(c.daily)).length,
      active30: usageClients.filter((c) => c.requests > 0).length,
      dormant,
      unitsMonth: monthUnits(months[months.length - 1]),
      unitsPrevMonth: monthUnits(months[months.length - 2]),
      monthElapsed: (now.getTime() - monthStart) / (periodStart(now, 1).getTime() - monthStart),
    },
    days,
    months,
    hours,
    clients: usageClients,
    endpoints: endpoints.map((e) => ({ ...e, p50: e.p50 ?? null, p95: e.p95 ?? null })),
  };
}

// La clave lleva el turno: el primero que abre la página en cada media hora calcula, el resto
// lee de la caché. `revalidate` es mayor que un turno para que nunca se recalcule por detrás.
// unstable_cache no guarda los errores (con la base caída se reintenta en la siguiente visita).
const cachedUsage = unstable_cache(loadUsage, ['admin-usage-v1'], { revalidate: 2 * TICK_MS / 1000 });

export async function getUsageDashboard(now = Date.now()): Promise<UsageDashboard> {
  await assertAdmin();
  return cachedUsage(usageSlot(now));
}
