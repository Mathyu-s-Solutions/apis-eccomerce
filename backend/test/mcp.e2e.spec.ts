import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { RequestLogService } from '../src/common/request-log/request-log.service';
import { DeferredWrites } from '../src/prisma/deferred-writes';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * El servidor MCP con la app completa, armada como en main.ts: cada herramienta pasa por el
 * endpoint REST real (guard de la key, validación, cuota, registro). Sin BD (keys en memoria,
 * DEV_API_KEY) y solo con rutas que no salen a internet.
 */
describe('servidor MCP (app completa)', () => {
  const KEY = 'dev-mcp-key';
  const rows: Array<Record<string, unknown>> = [];
  let app: NestFastifyApplication;

  beforeAll(async () => {
    process.env.DEV_API_KEY = KEY;
    process.env.LOG_LEVEL = 'silent';
    delete process.env.DATABASE_URL;
    const prisma = new Proxy(
      {
        enabled: true,
        apiRequest: { createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => ({ count: rows.push(...data) }) },
        $connect: async () => {},
        $disconnect: async () => {},
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop as keyof typeof target];
          if (prop === 'then' || typeof prop === 'symbol' || /^on[A-Z]|^before|^constructor$/.test(prop)) return undefined;
          throw new Error(`El test no esperaba prisma.${String(prop)}`);
        },
      },
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(prisma).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ trustProxy: true }), { logger: false });
    app.get(RequestLogService).attach(app.getHttpAdapter().getInstance());
    app.setGlobalPrefix('v1', { exclude: ['health', 'health/ready'] });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    delete process.env.DEV_API_KEY;
    delete process.env.LOG_LEVEL;
  });

  const post = (url: string, body: unknown, headers: Record<string, string> = { 'x-api-key': KEY }) =>
    app.inject({ method: 'POST', url, payload: body as object, headers: { accept: 'application/json, text/event-stream', ...headers } });
  const call = (url: string, name: string, args: unknown, headers?: Record<string, string>) =>
    post(url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, headers);

  it('initialize y tools/list funcionan sin key (los directorios de MCP pueden listar las herramientas)', async () => {
    const init = await post('/v1/olva/mcp', { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }, {});
    expect(init.statusCode).toBe(200);
    expect(init.json().result.serverInfo.name).toBe('mathyu-olva');
    const list = await post('/v1/olva/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, {});
    expect(list.json().result.tools.map((t: { name: string }) => t.name)).toContain('olva_track_batch');
    const all = await post('/v1/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, {});
    const names = all.json().result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['shalom_track', 'olva_track', 'sunat_ruc']));
  });

  it('una notificación responde 202 sin cuerpo; GET responde 405 con la guía', async () => {
    const n = await post('/v1/shalom/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, {});
    expect(n.statusCode).toBe(202);
    expect(n.body).toBe('');
    const g = await app.inject({ method: 'GET', url: '/v1/shalom/mcp' });
    expect(g.statusCode).toBe(405);
    expect(g.headers.allow).toBe('POST');
    expect(g.json().error.message).toContain('https://shalom.mathyusolutions.com/mcp');
  });

  it('una herramienta llama al endpoint REST con la key y recorta la respuesta', async () => {
    const res = await call('/v1/sunat/mcp', 'sunat_catalogs', { catalogo: 'unidades_de_medida' });
    expect(res.statusCode).toBe(200);
    const result = res.json().result;
    expect(result.isError).toBeUndefined();
    const data = JSON.parse(result.content[0].text);
    expect(Object.keys(data)).toEqual(['unidades_de_medida']);
    expect(data.unidades_de_medida).toEqual(expect.arrayContaining([expect.objectContaining({ codigo: 'NIU' })]));
  });

  it('la key también puede ir en la URL (?key=), para ChatGPT y los conectores de Claude', async () => {
    const res = await call(`/v1/mcp?key=${KEY}`, 'sunat_catalogs', { catalogo: 'medios_de_pago' }, {});
    expect(res.json().result.content[0].text).not.toMatch(/^Error/);
    expect(res.json().result.isError).toBeUndefined();
  });

  it('sin key: error de herramienta con dónde crearla', async () => {
    const res = await call('/v1/sunat/mcp', 'sunat_catalogs', {}, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().result.isError).toBe(true);
    expect(res.json().result.content[0].text).toMatch(/^Error 401: .*\n.*dashboard\/keys/);
  });

  it('la validación del endpoint REST llega al modelo campo por campo (sin gastar cuota ni salir a internet)', async () => {
    const res = await call('/v1/shalom/mcp', 'shalom_track', { orderNumber: 'abc', orderCode: 'AB12' });
    const result = res.json().result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Error 400/);
    expect(result.content[0].text).toMatch(/orderNumber: La guía debe tener entre 6 y 12 dígitos/);
  });

  it('el registro de requests anota la llamada REST de la herramienta, no el POST del protocolo', async () => {
    // Lo que dejaron pendiente los tests anteriores.
    await app.get(DeferredWrites).flush();
    rows.length = 0;
    await post('/v1/sunat/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    await call('/v1/sunat/mcp', 'sunat_catalogs', { catalogo: 'detracciones' });
    for (let i = 0; i < 50 && rows.length < 1; i++) {
      await app.get(DeferredWrites).flush();
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(rows.map((r) => r.route)).toEqual(['/v1/sunat/catalogs']);
    expect(rows[0]).toMatchObject({ method: 'GET', status: 200, product: 'sunat' });
  });
});
