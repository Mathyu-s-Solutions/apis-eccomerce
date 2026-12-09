import type { Metadata } from 'next';
import Link from 'next/link';
import { getUsageDashboard, USAGE_SERIES, type UsageDashboard, type UsageSeries } from '@/lib/admin-usage';
import { REQUEST_LOG_DAYS } from '@/lib/admin';
import { PRODUCTS } from '@/lib/plans';
import { cn, formatNumber } from '@/lib/utils';
import { Badge, Card } from '@/components/ui/primitives';
import { ApiName, Avatar, Empty, PageHeader, StatTile } from '@/components/admin/parts';
import { Endpoint } from '@/components/admin/api-usage';
import { BarChart } from '@/components/charts/bar-chart';
import { apiConfig, dayRows, dayTitle } from '@/components/charts/series';
import { TrendArea } from '@/components/charts/trend-area';
import { ago, FlagBadges, ms, percent, QuotaMeter, Sparkline, Trend } from '@/components/admin/usage-parts';

export const metadata: Metadata = { title: 'Uso' };

const fmt = (opts: Intl.DateTimeFormatOptions, timeZone = 'America/Lima') => {
  const f = new Intl.DateTimeFormat('es-PE', { ...opts, timeZone });
  return (d: Date) => f.format(d).replace(/[\u00a0\u202f]/g, ' ');
};
const hhmm = fmt({ hour: '2-digit', minute: '2-digit', hour12: false });
const monthShort = fmt({ month: 'short' }, 'UTC');
const monthLong = fmt({ month: 'long', year: 'numeric' }, 'UTC');
const periodDate = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(4)) - 1, 15));

const STATUS = {
  paid: { label: 'De pago', tone: 'accent' },
  lapsed: { label: 'Vencido', tone: 'danger' },
  trial: { label: 'Prueba', tone: 'neutral' },
} as const;

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 className="font-semibold">{title}</h2>
      {hint && <p className="text-xs text-[var(--muted)]">{hint}</p>}
    </div>
  );
}

function dailyRows(d: UsageDashboard, series: UsageSeries[]) {
  return dayRows(
    d.days,
    (day) => Object.fromEntries(series.map((s) => [s, day.requests[s]])),
    (day) => (day.failures || day.clientErrors ? `${formatNumber(day.failures)} fallas nuestras · ${formatNumber(day.clientErrors)} 4xx` : undefined),
  );
}

export default async function AdminUsagePage() {
  const d = await getUsageDashboard();
  const now = new Date().getTime();
  const t = d.totals;
  // "Otros" solo si hubo (rutas que no existen): si no, una serie vacía en la leyenda.
  const series = USAGE_SERIES.filter((s) => s !== 'other' || d.days.some((day) => day.requests.other > 0));
  const projection = t.monthElapsed >= 0.1 ? Math.round(t.unitsMonth / t.monthElapsed) : null;
  const errorsTotal = t.failures + t.clientErrors;

  return (
    <div className="space-y-8">
      <PageHeader
        title="Uso de la API"
        description={`Cómo usan la API tus clientes en los últimos ${REQUEST_LOG_DAYS} días: volumen, cuota, errores y quién necesita atención.`}
      />
      <p className="-mt-5 text-xs text-[var(--muted)]">
        Datos hasta el tick de las {hhmm(new Date(d.dataUntil))}; los del siguiente se ven desde las {hhmm(new Date(d.nextUpdate))}. Recargar antes no vuelve a consultar la base.
      </p>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label={`Requests (${REQUEST_LOG_DAYS} días)`}
          value={formatNumber(t.requests)}
          hint={<span className="flex flex-wrap items-center gap-x-1.5"><Trend now={t.last7} before={t.prev7} /> última semana vs. la anterior</span>}
        >
          <TrendArea
            unit="requests"
            ariaLabel={`Requests por día en ${REQUEST_LOG_DAYS} días`}
            points={d.days.map((day, i) => ({ key: day.day, title: dayTitle(day.day, i === d.days.length - 1), value: USAGE_SERIES.reduce((sum, s) => sum + day.requests[s], 0) }))}
          />
        </StatTile>
        <StatTile
          label="Clientes activos (7 días)"
          value={formatNumber(t.active7)}
          hint={`${t.active30} con requests en ${REQUEST_LOG_DAYS} días · ${t.dormant} registrados sin keys ni uso`}
        />
        <StatTile
          label="Cuota cobrada este mes"
          value={formatNumber(t.unitsMonth)}
          hint={`${projection !== null ? `~${formatNumber(projection)} a fin de mes a este ritmo · ` : ''}mes pasado: ${formatNumber(t.unitsPrevMonth)}`}
        />
        <StatTile
          label="Fallas nuestras"
          value={percent(t.failures, t.requests)}
          hint={`${formatNumber(t.failures)} con 5xx, límite por minuto o error del courier/SUNAT · 4xx del cliente: ${percent(t.clientErrors, t.requests)}`}
        />
      </div>

      <section>
        <SectionTitle title="Requests por día" hint={errorsTotal ? `${formatNumber(errorsTotal)} con error en ${REQUEST_LOG_DAYS} días (detalle al pasar el mouse)` : undefined} />
        <Card className="p-5">
          {t.requests === 0 ? (
            <Empty>Ningún request de clientes en los últimos {REQUEST_LOG_DAYS} días.</Empty>
          ) : (
            <BarChart rows={dailyRows(d, series)} config={apiConfig(series)} unit="requests" height={240} ariaLabel={`Requests de clientes por día y API en los últimos ${REQUEST_LOG_DAYS} días`} />
          )}
        </Card>
      </section>

      <div className="grid gap-8 xl:grid-cols-2">
        <section className="min-w-0">
          <SectionTitle title="Cuota cobrada por mes" hint="Exacta: sale de la cuota, no del registro" />
          <Card className="p-5">
            <BarChart
              config={apiConfig([...PRODUCTS])}
              unit="consultas cobradas"
              labelLast
              ariaLabel="Cuota cobrada por mes y API en los últimos 6 meses"
              rows={d.months.map((m, i) => ({
                key: m.period,
                tick: monthShort(periodDate(m.period)),
                title: `${monthLong(periodDate(m.period))}${i === d.months.length - 1 ? ' (en curso)' : ''}`,
                values: { ...m.units },
              }))}
            />
          </Card>
        </section>
        <section className="min-w-0">
          <SectionTitle title="A qué hora llaman" hint={`Requests por hora de Lima, ${REQUEST_LOG_DAYS} días`} />
          <Card className="p-5">
            <BarChart
              config={{ requests: { label: 'Requests', color: 'var(--accent)' } }}
              unit="requests"
              ariaLabel={`Requests por hora del día (Lima) en ${REQUEST_LOG_DAYS} días`}
              rows={d.hours.map((v, h) => ({
                key: String(h),
                tick: h % 3 === 0 ? `${h} h` : null,
                title: `De ${String(h).padStart(2, '0')}:00 a ${String(h).padStart(2, '0')}:59`,
                values: { requests: v },
              }))}
            />
          </Card>
        </section>
      </div>

      <section>
        <SectionTitle title={`Clientes (${d.clients.length})`} hint="Sin admins · de más a menos requests · la semana compara días completos" />
        <Card className="overflow-x-auto">
          {d.clients.length === 0 ? (
            <Empty>Ningún cliente con keys, plan o consumo.</Empty>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--muted)]">
                  <th scope="col" className="px-4 py-2.5 font-medium">Cliente</th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">Requests {REQUEST_LOG_DAYS} días</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Semana</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Cuota del mes</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Errores</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {d.clients.map((c) => (
                  <tr key={c.id} className="align-top">
                    <td className="min-w-48 max-w-72 px-4 py-3">
                      <div className="flex items-start gap-3">
                        <Avatar name={c.name} email={c.email} className="mt-0.5 h-8 w-8" />
                        <div className="min-w-0 space-y-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <Link href={`/admin/clients/${c.id}`} className="truncate font-medium hover:underline">{c.name ?? c.email}</Link>
                            <Badge tone={STATUS[c.status].tone} className="shrink-0 px-2 py-0 text-[11px]">{STATUS[c.status].label}</Badge>
                          </div>
                          <FlagBadges flags={c.flags} />
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-3">
                        <Sparkline values={c.daily} />
                        <span className="w-14 text-right tabular-nums">{formatNumber(c.requests)}</span>
                      </div>
                      {c.lastAt && <p className="mt-0.5 whitespace-nowrap text-right text-xs text-[var(--muted)]">último {ago(c.lastAt, now)}</p>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <Trend now={c.last7} before={c.prev7} />
                      <p className="text-xs tabular-nums text-[var(--muted)]">{formatNumber(c.last7)} vs {formatNumber(c.prev7)}</p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="space-y-1">
                        {c.quota.length ? c.quota.map((q) => <QuotaMeter key={q.product} {...q} />) : <span className="text-xs text-[var(--muted)]">—</span>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right text-xs tabular-nums">
                      {c.requests ? (
                        <>
                          <p className={c.flags.includes('failures') ? 'font-medium text-red-700' : ''}>{percent(c.failures, c.requests)} <span className="text-[var(--muted)]">nuestras</span></p>
                          <p className={c.flags.includes('client-errors') ? 'font-medium text-amber-800' : ''}>{percent(c.clientErrors, c.requests)} <span className="text-[var(--muted)]">4xx</span></p>
                        </>
                      ) : (
                        <span className="text-[var(--muted)]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      <section>
        <SectionTitle title="Endpoints más usados" hint={`Tiempos de los que salieron bien · ${REQUEST_LOG_DAYS} días`} />
        <Card className="overflow-x-auto">
          {d.endpoints.length === 0 ? (
            <Empty>Sin requests en los últimos {REQUEST_LOG_DAYS} días.</Empty>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--muted)]">
                  <th scope="col" className="px-4 py-2.5 font-medium">Endpoint</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Requests</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Clientes</th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">Fallas nuestras</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">4xx</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">p50</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">p95</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">Cobradas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {d.endpoints.map((e) => (
                  <tr key={`${e.method} ${e.route}`}>
                    <td className="max-w-[28rem] px-4 py-2.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                        <Endpoint method={e.method} route={e.route} />
                        {e.product && <ApiName product={e.product} className="text-xs font-normal text-[var(--muted)]" />}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatNumber(e.requests)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatNumber(e.clients)}</td>
                    <td className={cn('whitespace-nowrap px-4 py-2.5 text-right tabular-nums', e.failures ? 'font-medium text-red-700' : 'text-[var(--muted)]')}>
                      {e.failures ? `${formatNumber(e.failures)} (${percent(e.failures, e.requests)})` : '—'}
                    </td>
                    <td className={cn('whitespace-nowrap px-4 py-2.5 text-right tabular-nums', !e.clientErrors && 'text-[var(--muted)]')}>
                      {e.clientErrors ? `${formatNumber(e.clientErrors)} (${percent(e.clientErrors, e.requests)})` : '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{ms(e.p50)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{ms(e.p95)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{e.units ? formatNumber(e.units) : <span className="text-[var(--muted)]">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      <p className="text-xs text-[var(--muted)]">
        El registro de requests guarda {REQUEST_LOG_DAYS} días y tiene topes (60 por minuto y 2.000 por día por key) para no llenar la base: para un
        cliente muy intenso los requests son un mínimo. La cuota cobrada sí es exacta.
      </p>
    </div>
  );
}
