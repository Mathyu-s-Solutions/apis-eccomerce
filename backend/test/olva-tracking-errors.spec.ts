import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildConfig } from '../src/config/configuration';
import { envSchema } from '../src/config/env.validation';
import type { HttpClientService } from '../src/common/http/http-client.service';
import { UpstreamError } from '../src/common/errors/upstream.error';
import { OlvaUpstream } from '../src/modules/olva/olva.upstream';
import type { PadronService } from '../src/modules/sunat/consultas/padron.service';
import type { ExchangeRateService } from '../src/modules/sunat/consultas/exchange-rate.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { ShalomWebClient } from '../src/modules/shalom/shalom-web.client';
import type { ShalomService } from '../src/modules/shalom/shalom.service';
import { runProbe } from '../src/modules/status/probe';
import { StatusService } from '../src/modules/status/status.service';
import type { StatusAlerts } from '../src/modules/status/status-alerts';

/**
 * 18-dic-2026: la base de rastreo de Olva se trabó ("lock timeout" en su tabla de rastreo) y
 * getTrackingInformation respondía tras ~30 s con `{ success: false, code: 0 }` y el SQL en `msg`.
 */
const config = buildConfig(envSchema.parse({}));
const LOCKED = { success: false, msg: 'An exception occurred while executing SELECT ... SQLSTATE[55P03]: Lock not available', code: 0 };

function upstreamWith(status: number, data: unknown) {
  const request = vi.fn(async () => ({ status, headers: new Headers(), data }));
  return { upstream: new OlvaUpstream({ request } as unknown as HttpClientService, config), request };
}

async function caught(p: Promise<unknown>): Promise<UpstreamError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(UpstreamError);
  return err as UpstreamError;
}

describe('rastreo de Olva con su sistema fallando', () => {
  it('success:false con HTTP 200 no pasa como rastreo válido: 503 sin el SQL de Olva', async () => {
    const { upstream } = upstreamWith(200, LOCKED);
    const err = await caught(upstream.getTrackingInformation('3123602', '26'));
    expect(err.getStatus()).toBe(503);
    expect(JSON.stringify(err.getResponse())).not.toContain('SQLSTATE');
  });

  it('un 5xx de Olva es 503 y no reenvía su cuerpo', async () => {
    const { upstream } = upstreamWith(500, LOCKED);
    const err = await caught(upstream.getTrackingInformation('3123602', '26'));
    expect(err.getStatus()).toBe(503);
    expect(JSON.stringify(err.getResponse())).not.toContain('SQLSTATE');
  });

  it('un 4xx sigue siendo 502 (problema de nuestra llamada, p. ej. apikey vencida)', async () => {
    const { upstream } = upstreamWith(403, { success: false, code: 403, msg: 'apikey' });
    const err = await caught(upstream.getTrackingInformation('3123602', '26'));
    expect(err.getStatus()).toBe(502);
  });

  it('guía que no existe: null, como antes', async () => {
    expect(await upstreamWith(404, { success: false, code: 404 }).upstream.getTrackingInformation('1', '26')).toBeNull();
    expect(await upstreamWith(200, { success: false, code: 404 }).upstream.getTrackingInformation('1', '26')).toBeNull();
  });

  it('una respuesta buena pasa igual y se pide con un solo reintento', async () => {
    const body = { success: true, data: { general: {}, details: [] } };
    const { upstream, request } = upstreamWith(200, body);
    expect(await upstream.getTrackingInformation('3123602', '26')).toBe(body);
    expect(request).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ retries: 1 }));
  });
});

describe('chequeo olva-tracking de /status', () => {
  afterEach(() => vi.unstubAllGlobals());

  const status = () =>
    new StatusService(
      config,
      { enabled: true } as unknown as PrismaService,
      {} as ShalomWebClient,
      { trackedRecently: () => false } as unknown as ShalomService,
      {} as PadronService,
      {} as StatusAlerts,
      {} as ExchangeRateService,
    );
  const olvaProbe = () => status().probes().find((p) => p.id === 'olva-tracking')!;
  const respond = (status: number, body: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));

  it('success:false con HTTP 200 es caída, con un motivo público sin el SQL', async () => {
    respond(200, LOCKED);
    const r = await runProbe(olvaProbe(), { retryDelayMs: 0 });
    expect(r.status).toBe('down');
    expect(r.detail).toBe('Olva respondió con un error de su sistema');
  });

  it('404 de una guía que no existe: arriba', async () => {
    respond(404, { success: false, code: 404 });
    expect((await runProbe(olvaProbe(), { retryDelayMs: 0 })).status).toBe('up');
  });
});
