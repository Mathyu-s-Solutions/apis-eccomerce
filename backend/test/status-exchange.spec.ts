import { ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildConfig } from '../src/config/configuration';
import { envSchema } from '../src/config/env.validation';
import type { PrismaService } from '../src/prisma/prisma.service';
import { ExchangeRateService, type ExchangeRate } from '../src/modules/sunat/consultas/exchange-rate.service';
import type { PadronService } from '../src/modules/sunat/consultas/padron.service';
import type { ShalomWebClient } from '../src/modules/shalom/shalom-web.client';
import type { ShalomService } from '../src/modules/shalom/shalom.service';
import { ProbeError } from '../src/modules/status/probe';
import { StatusService } from '../src/modules/status/status.service';
import type { StatusAlerts } from '../src/modules/status/status-alerts';

/**
 * El tipo de cambio cuando el BCRP no responde: su firewall rechaza a ratos con 403 las IP de
 * Google Cloud. El cliente recibe lo último guardado, y /status no se pone en rojo por eso.
 */
const config = buildConfig(envSchema.parse({}));

interface Row { date: string; currency: string; quotedDate: string; purchase: number | null; sale: number | null; updatedAt: Date }

function fakePrisma(rows: Row[]) {
  const upsert = vi.fn();
  const prisma = {
    enabled: true,
    sunatExchangeRate: {
      findMany: vi.fn(async ({ where }: { where: { date: string } }) => rows.filter((r) => r.date === where.date)),
      findFirst: vi.fn(async ({ where }: { where: { date: { lt: string; gte: string } } }) => {
        const dates = rows.map((r) => r.date).filter((d) => d < where.date.lt && d >= where.date.gte).sort();
        return dates.length ? { date: dates.at(-1)! } : null;
      }),
      upsert,
    },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
  } as unknown as PrismaService;
  return { prisma, upsert };
}

const usd = (date: string, quotedDate: string, sale: number): Row => ({ date, currency: 'USD', quotedDate, purchase: sale - 0.01, sale, updatedAt: new Date(`${date}T23:30:00Z`) });

describe('tipo de cambio con el BCRP rechazando (403)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-11-29T05:10:00Z')); // 00:10 en Lima: aún no hay fila de hoy
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Request unsuccessful', { status: 403 })));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** rates() espera entre reintentos al BCRP: se adelantan los timers. */
  async function settle<T>(promise: Promise<T>): Promise<T> {
    const result = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await vi.runAllTimersAsync();
    const r = await result;
    if ('error' in r) throw r.error;
    return r.value;
  }

  it('para hoy, sin fila de hoy, devuelve la del último día guardado y no la guarda como de hoy', async () => {
    const { prisma, upsert } = fakePrisma([usd('2026-11-25', '2026-11-25', 3.39), usd('2026-11-28', '2026-11-27', 3.408)]);
    const service = new ExchangeRateService(config, prisma);
    const rates = await settle(service.rates());
    expect(rates.USD).toMatchObject({ date: '2026-11-27', sale: '3.4080' });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(upsert).not.toHaveBeenCalled();
    // Unos minutos no vuelve a esperar al BCRP.
    await settle(service.rates());
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('no usa una guardada de más de 3 días atrás: 503 con la causa', async () => {
    const { prisma } = fakePrisma([usd('2026-11-20', '2026-11-20', 3.39)]);
    const service = new ExchangeRateService(config, prisma);
    const err = await settle(service.rates()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(String((err as Error).cause)).toContain('HTTP 403');
  });

  it('una fecha pasada sin guardar no se rellena con otra', async () => {
    const { prisma } = fakePrisma([usd('2026-11-28', '2026-11-27', 3.408)]);
    const service = new ExchangeRateService(config, prisma);
    await expect(settle(service.rates('2026-11-29'))).resolves.toHaveProperty('USD');
    await expect(settle(service.rates('2026-11-10'))).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('chequeo sunat-exchange de /status', () => {
  afterEach(() => vi.useRealTimers());

  function check(rates: () => Promise<Record<string, ExchangeRate>>) {
    const exchange = { rates: vi.fn(rates) } as unknown as ExchangeRateService;
    const service = new StatusService(config, {} as PrismaService, {} as ShalomWebClient, {} as ShalomService, {} as PadronService, {} as StatusAlerts, exchange);
    const probe = service.probes().find((p) => p.id === 'sunat-exchange')!;
    return () => probe.run(new AbortController().signal);
  }

  const rate = (date: string): Record<string, ExchangeRate> => ({
    USD: { currency_description: 'Dólar de N.A.', date, purchase: '3.3980', sale: '3.4080', source: 'SBS', last_update: `${date} 18:00:00` },
  });

  it('con una cotización reciente (aunque sea la guardada) está operativo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T17:00:00Z'));
    await expect(check(async () => rate('2026-11-27'))()).resolves.toBeUndefined();
  });

  it('con una cotización de hace más de 5 días, con demoras', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T17:00:00Z'));
    await expect(check(async () => rate('2026-11-20'))()).resolves.toEqual({ degraded: 'Cotización al 2026-11-20' });
  });

  it('sin ninguna cotización cae, con un motivo público y la causa para el admin', async () => {
    const run = check(async () => {
      throw new ServiceUnavailableException('El tipo de cambio no está disponible', { cause: new Error('HTTP 403') });
    });
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProbeError);
    expect((err as ProbeError).detail).toBe('No se pudo leer la cotización del BCRP');
    expect(String((err as Error).cause)).toContain('HTTP 403');
  });
});
