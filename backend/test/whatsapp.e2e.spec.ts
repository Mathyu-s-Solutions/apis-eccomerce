import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { WhatsappAccounts } from '../src/modules/whatsapp/accounts.store';
import { GraphClient } from '../src/modules/whatsapp/graph.client';
import { AnthropicProvider } from '../src/modules/whatsapp/llm/anthropic.provider';
import { emptyUsage, type ReplyRequest } from '../src/modules/whatsapp/llm/llm.types';
import { signMetaBody } from '../src/modules/whatsapp/signature';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * El webhook con la app completa (como en main.ts, con rawBody). Meta y la IA son simuladas:
 * ninguna ruta de aquí sale a internet.
 */
describe('webhook de WhatsApp (app completa)', () => {
  const SECRET = 'app-secret-de-prueba-0123456789';
  const VERIFY = 'verify-token-de-prueba-0123';
  const PHONE_ID = '1550803461450215';
  let app: NestFastifyApplication;
  const sent: Array<{ to: string; text: string }> = [];
  const requests: ReplyRequest[] = [];

  beforeAll(async () => {
    process.env.LOG_LEVEL = 'silent';
    process.env.WHATSAPP_APP_SECRET = SECRET;
    process.env.WHATSAPP_VERIFY_TOKEN = VERIFY;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-prueba';
    delete process.env.DATABASE_URL;
    const account = {
      id: 'acc1',
      userId: 'u1',
      phoneNumberId: PHONE_ID,
      wabaId: '29863232376694447',
      displayPhone: null,
      businessName: 'TWENTY',
      accessToken: 'EAAtoken',
      connectorUrl: null,
      connectorKey: null,
      aiProvider: 'anthropic',
      aiModel: null,
      aiEffort: null,
      aiApiKey: null,
      instructions: null,
      botEnabled: true,
    };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ enabled: false, $connect: async () => {}, $disconnect: async () => {} })
      .overrideProvider(WhatsappAccounts)
      .useValue({ byPhoneNumberId: async (id: string) => (id === PHONE_ID ? account : null) })
      .overrideProvider(GraphClient)
      .useValue({
        sendText: vi.fn(async (_auth: unknown, to: string, text: string) => {
          sent.push({ to, text });
          return [`wamid.out${sent.length}`];
        }),
        markReadTyping: vi.fn(async () => undefined),
      })
      .overrideProvider(AnthropicProvider)
      .useValue({
        name: 'anthropic',
        defaultModel: 'claude-opus-5-5',
        reply: async (req: ReplyRequest) => {
          requests.push(req);
          return { text: '¡Hola! ¿Qué prenda buscas?', refused: false, timedOut: false, toolCalls: 0, model: req.model, usage: emptyUsage() };
        },
      })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ trustProxy: true }), { logger: false, rawBody: true });
    app.setGlobalPrefix('v1', { exclude: ['health', 'health/ready'] });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    for (const k of ['LOG_LEVEL', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'ANTHROPIC_API_KEY']) delete process.env[k];
  });

  it('verificación de Meta: devuelve el challenge solo con el token correcto', async () => {
    const ok = await app.inject({ method: 'GET', url: `/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=12345` });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('12345');
    expect(ok.headers['content-type']).toContain('text/plain');
    const bad = await app.inject({ method: 'GET', url: '/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=12345' });
    expect(bad.statusCode).toBe(403);
  });

  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '29863232376694447',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15556322838', phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: 'Ana' }, wa_id: '51999888777' }],
              messages: [{ from: '51999888777', id: 'wamid.e2e1', timestamp: String(Math.floor(Date.now() / 1000)), text: { body: 'Hola' }, type: 'text' }],
            },
          },
        ],
      },
    ],
  });

  it('sin firma válida no se procesa', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/whatsapp/webhook', payload: body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaBody(body, 'otra-clave-0123456789') } });
    expect(res.statusCode).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it('con la firma de Meta responde al cliente con la IA (sin x-api-key)', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/whatsapp/webhook', payload: body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaBody(body, SECRET) } });
    expect(res.statusCode).toBe(200);
    expect(sent).toEqual([{ to: '51999888777', text: '¡Hola! ¿Qué prenda buscas?' }]);
    expect(requests[0]).toMatchObject({ apiKey: 'sk-ant-prueba', history: [{ role: 'user', text: 'Hola' }], context: 'Chat con Ana (WhatsApp +51999888777).' });
  });

  it('el portal sin su secreto no ve los números', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/internal/portal/whatsapp/accounts' });
    expect([401, 404]).toContain(res.statusCode);
  });
});
