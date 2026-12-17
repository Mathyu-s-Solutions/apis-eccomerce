import type Anthropic from '@anthropic-ai/sdk';
import type OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/configuration';
import type { BotAccount } from '../src/modules/whatsapp/accounts.store';
import { FALLBACK_TEXT, type ReplyActions, urlsIn, WhatsappAssistant } from '../src/modules/whatsapp/assistant.service';
import type { ConnectorClient } from '../src/modules/whatsapp/connector.client';
import { type Conversation, MAX_MESSAGES, WhatsappConversations } from '../src/modules/whatsapp/conversations.store';
import { type GraphClient, splitText } from '../src/modules/whatsapp/graph.client';
import { AnthropicProvider, toMessages } from '../src/modules/whatsapp/llm/anthropic.provider';
import type { LlmRegistry } from '../src/modules/whatsapp/llm/llm.registry';
import { emptyUsage, type LlmProvider, type ReplyRequest, type ReplyResult } from '../src/modules/whatsapp/llm/llm.types';
import { OpenAiProvider, supportsReasoning, toInput } from '../src/modules/whatsapp/llm/openai.provider';
import { chatContext, HANDOFF_TOOL, LOOK_PHOTOS_TOOL, SEND_PHOTOS_TOOL, systemPrompt } from '../src/modules/whatsapp/prompt';
import { signMetaBody, verifyMetaSignature } from '../src/modules/whatsapp/signature';
import { inboundMedia, inboundText, type InboundMessage, mediaRef } from '../src/modules/whatsapp/webhook.types';
import { MAX_REPLY_AGE_MS, WhatsappService } from '../src/modules/whatsapp/whatsapp.service';
import type { DeferredWrites } from '../src/prisma/deferred-writes';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { HttpClientService } from '../src/common/http/http-client.service';

const config = { whatsapp: { handoffMinutes: 360, graphVersion: 'v27.0' } } as AppConfig;

const account = (over: Partial<BotAccount> = {}): BotAccount => ({
  id: 'acc1',
  userId: 'u1',
  phoneNumberId: '1550803461450215',
  wabaId: '29863232376694447',
  displayPhone: '+1 555 632 2838',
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
  ...over,
});

const conversations = () =>
  new WhatsappConversations({ enabled: false } as PrismaService, { register: () => undefined } as unknown as DeferredWrites);

describe('firma de Meta', () => {
  const secret = 'app-secret-de-prueba-123';
  const body = Buffer.from('{"object":"whatsapp_business_account"}');

  it('acepta la firma del cuerpo tal como llegó', () => {
    expect(verifyMetaSignature(body, signMetaBody(body, secret), secret)).toBe(true);
  });

  it('rechaza otro cuerpo, otra clave, sin cabecera o con formato raro', () => {
    const sig = signMetaBody(body, secret);
    expect(verifyMetaSignature(Buffer.from('{"object":"x"}'), sig, secret)).toBe(false);
    expect(verifyMetaSignature(body, sig, 'otra-clave-secreta-456')).toBe(false);
    expect(verifyMetaSignature(body, undefined, secret)).toBe(false);
    expect(verifyMetaSignature(undefined, sig, secret)).toBe(false);
    expect(verifyMetaSignature(body, 'sha1=abc', secret)).toBe(false);
  });
});

describe('mensaje del cliente a texto', () => {
  const msg = (over: Partial<InboundMessage>): InboundMessage => ({ id: 'wamid.1', from: '51999', type: 'text', ...over }) as InboundMessage;

  it('texto, botones e imágenes con su descripción', () => {
    expect(inboundText(msg({ text: { body: '  hola ' } }))).toBe('hola');
    expect(inboundText(msg({ type: 'interactive', interactive: { button_reply: { title: 'Sí' } } }))).toBe('Sí');
    expect(inboundText(msg({ type: 'image', image: { caption: 'este en negro?' } }))).toBe('[El cliente envió una imagen: este en negro?]');
  });

  it('audio y ubicación se describen; una reacción no se responde', () => {
    expect(inboundText(msg({ type: 'audio', audio: {} }))).toContain('no puedes escucharlo');
    expect(inboundText(msg({ type: 'location', location: { latitude: -12.1, longitude: -77.03, name: 'Casa' } }))).toBe(
      '[El cliente compartió su ubicación: Casa (-12.1, -77.03)]',
    );
    expect(inboundText(msg({ type: 'reaction', reaction: { emoji: '👍' } }))).toBeNull();
    expect(inboundText(msg({ type: 'order' }))).toContain('tipo order');
  });

  it('una imagen lleva su referencia para la IA; los stickers y los PDF no', () => {
    const photo = msg({ id: 'wamid.foto', type: 'image', image: { id: 'm1', mime_type: 'image/jpeg', caption: '¿tienen este?' } });
    const ref = mediaRef('wamid.foto');
    expect(ref).toMatch(/^foto_[0-9a-f]{8}$/);
    expect(mediaRef('wamid.foto')).toBe(ref);
    expect(inboundMedia(photo)).toEqual({ id: 'm1', mime: 'image/jpeg' });
    expect(inboundText(photo, ref)).toBe(`[El cliente envió una imagen (${ref}): ¿tienen este?]`);
    expect(inboundMedia(msg({ type: 'document', document: { id: 'd2', mime_type: 'image/png' } }))).toEqual({ id: 'd2', mime: 'image/png' });
    expect(inboundText(msg({ type: 'document', document: { id: 'd2', mime_type: 'image/png' } }), 'foto_00000000')).toBe('[El cliente envió una imagen como archivo (foto_00000000)]');
    expect(inboundMedia(msg({ type: 'document', document: { id: 'd1', mime_type: 'application/pdf' } }))).toBeNull();
    expect(inboundMedia(msg({ type: 'sticker', sticker: { id: 's1', mime_type: 'image/webp' } }))).toBeNull();
  });

  it('dice de qué anuncio llegó', () => {
    expect(inboundText(msg({ text: { body: 'precio?' }, referral: { headline: 'Polos oversize' } }))).toBe('[Llegó desde el anuncio: Polos oversize]\nprecio?');
  });
});

describe('textos largos', () => {
  it('se parten bajo el límite sin perder palabras', () => {
    const words = Array.from({ length: 1500 }, (_, i) => `palabra${i}`);
    const parts = splitText(words.join(' '), 4096);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 4096)).toBe(true);
    expect(parts.join(' ').split(' ')).toEqual(words);
    expect(splitText('hola')).toEqual(['hola']);
  });
});

describe('historial con imágenes', () => {
  const img = { mime: 'image/jpeg', base64: 'AAAA' };
  const history = [
    { role: 'user' as const, text: '[El cliente envió una imagen (foto_00000000)]', images: [img] },
    { role: 'user' as const, text: '¿tienen esto?' },
  ];

  it('Claude: la imagen va en el mismo mensaje que el texto', () => {
    expect(toMessages(history)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: '[El cliente envió una imagen (foto_00000000)]\n\n¿tienen esto?' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
        ],
      },
    ]);
  });

  it('GPT: igual, como input_image', () => {
    expect(toInput(history)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_text', text: '[El cliente envió una imagen (foto_00000000)]\n\n¿tienen esto?' },
          { type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA', detail: 'auto' },
        ],
      },
    ]);
  });
});

describe('historial para Claude', () => {
  it('empieza con el cliente, junta turnos seguidos y salta vacíos', () => {
    expect(
      toMessages([
        { role: 'assistant', text: 'Hola, ¿en qué te ayudo?' },
        { role: 'user', text: 'hola' },
        { role: 'user', text: 'tienen polos?' },
        { role: 'assistant', text: ' ' },
        { role: 'assistant', text: 'Sí' },
      ]),
    ).toEqual([
      { role: 'user', content: 'hola\n\ntienen polos?' },
      { role: 'assistant', content: 'Sí' },
    ]);
  });
});

describe('instrucciones del bot', () => {
  it('fijas durante el día y con las del negocio; lo del chat va aparte', () => {
    const a = account({ instructions: 'Envíos gratis desde S/ 150.' });
    const morning = systemPrompt(a, new Date('2026-12-16T13:00:00Z'));
    expect(systemPrompt(a, new Date('2026-12-16T23:00:00Z'))).toBe(morning);
    expect(systemPrompt(a, new Date('2026-12-17T13:00:00Z'))).not.toBe(morning);
    expect(morning).toContain('Envíos gratis desde S/ 150.');
    expect(morning).toContain('TWENTY');
    expect(morning).not.toContain('51999');
    expect(chatContext('51999', 'Ana')).toBe('Chat con Ana (WhatsApp +51999).');
  });
});

/** Respuestas de la API de Mensajes, en orden. */
function fakeAnthropic(responses: Array<Partial<Anthropic.Beta.BetaMessage>>) {
  const calls: Array<Record<string, unknown>> = [];
  const create = vi.fn(async (params: Record<string, unknown>) => {
    // Copia: el proveedor sigue agregando mensajes al mismo arreglo.
    calls.push(structuredClone(params));
    const next = responses.shift();
    if (!next) throw new Error('sin más respuestas');
    return { model: params.model, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }, ...next };
  });
  class Fake extends AnthropicProvider {
    protected override client(): Anthropic {
      return { beta: { messages: { create } } } as unknown as Anthropic;
    }
  }
  return { provider: new Fake(), calls };
}

const baseReq = (over: Partial<ReplyRequest> = {}): ReplyRequest => ({
  model: 'claude-opus-5-5',
  apiKey: 'sk-ant-test',
  effort: 'low',
  system: 'sistema',
  context: 'Chat con Ana',
  history: [{ role: 'user', text: '¿tienen el polo negro en M?' }],
  tools: [{ name: 'ver_stock', description: 'Stock', inputSchema: { type: 'object', properties: {} } }],
  runTool: async () => ({ content: '{"M":3}' }),
  deadline: Date.now() + 30_000,
  ...over,
});

describe('Claude con herramientas', () => {
  it('corre las herramientas, devuelve el texto y manda caché, esfuerzo y fallback', async () => {
    const { provider, calls } = fakeAnthropic([
      {
        stop_reason: 'tool_use',
        content: [
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'tool_use', id: 't1', name: 'ver_stock', input: { talla: 'M' } },
          { type: 'tool_use', id: 't2', name: 'ver_stock', input: { talla: 'L' } },
        ] as Anthropic.Beta.BetaContentBlock[],
      },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sí, hay 3 en M 🙌' }] as Anthropic.Beta.BetaContentBlock[] },
    ]);
    const runTool = vi.fn(async (_name: string, input: unknown) =>
      (input as { talla: string }).talla === 'L' ? { content: 'sin datos', isError: true } : { content: '{"M":3}' },
    );
    const res = await provider.reply(baseReq({ runTool }));

    expect(res).toMatchObject({ text: 'Sí, hay 3 en M 🙌', refused: false, timedOut: false, toolCalls: 2 });
    expect(res.usage).toEqual({ inputTokens: 20, outputTokens: 10, cacheReadTokens: 6, cacheWriteTokens: 0 });
    expect(runTool).toHaveBeenCalledTimes(2);
    const first = calls[0];
    expect(first).toMatchObject({
      model: 'claude-opus-5-5',
      output_config: { effort: 'low' },
      cache_control: { type: 'ephemeral' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    expect(first.thinking).toBeUndefined();
    expect(first.system).toEqual([
      { type: 'text', text: 'sistema', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Chat con Ana' },
    ]);
    // La respuesta va tal cual (con el pensamiento) y los dos resultados en un solo mensaje.
    const second = calls[1].messages as Array<{ role: string; content: unknown }>;
    expect(second).toHaveLength(3);
    expect((second[1].content as unknown[])[0]).toMatchObject({ type: 'thinking' });
    expect(second[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: '{"M":3}' },
        { type: 'tool_result', tool_use_id: 't2', content: 'sin datos', is_error: true },
      ],
    });
  });

  it('Haiku va sin el fallback del servidor', async () => {
    const { provider, calls } = fakeAnthropic([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hola' }] as Anthropic.Beta.BetaContentBlock[] }]);
    await provider.reply(baseReq({ model: 'claude-haiku-5-5' }));
    expect(calls[0].betas).toBeUndefined();
    expect(calls[0].fallbacks).toBeUndefined();
  });

  it('una negativa no manda texto', async () => {
    const { provider } = fakeAnthropic([{ stop_reason: 'refusal', content: [] }]);
    expect(await provider.reply(baseReq())).toMatchObject({ text: null, refused: true });
  });

  it('sin tiempo no llama más', async () => {
    const { provider, calls } = fakeAnthropic([]);
    expect(await provider.reply(baseReq({ deadline: Date.now() + 1_000 }))).toMatchObject({ text: null, timedOut: true });
    expect(calls).toHaveLength(0);
  });
});

/** Respuestas de la API de Responses, en orden. */
function fakeOpenAi(responses: Array<Partial<OpenAI.Responses.Response>>) {
  const calls: Array<Record<string, unknown>> = [];
  const create = vi.fn(async (params: Record<string, unknown>) => {
    calls.push(structuredClone(params));
    const next = responses.shift();
    if (!next) throw new Error('sin más respuestas');
    return {
      model: params.model,
      status: 'completed',
      incomplete_details: null,
      output: [],
      usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 0 }, output_tokens_details: { reasoning_tokens: 2 } },
      ...next,
    };
  });
  class Fake extends OpenAiProvider {
    protected override client(): OpenAI {
      return { responses: { create } } as unknown as OpenAI;
    }
  }
  return { provider: new Fake(), calls };
}

const say = (text: string) =>
  ({ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }) as unknown as OpenAI.Responses.ResponseOutputItem;

describe('GPT con herramientas', () => {
  it('corre las herramientas, reenvía la salida con el razonamiento y devuelve el texto', async () => {
    const { provider, calls } = fakeOpenAi([
      {
        output: [
          { type: 'reasoning', id: 'rs1', summary: [], encrypted_content: 'cifrado' },
          { type: 'function_call', call_id: 'c1', name: 'ver_stock', arguments: '{"talla":"M"}' },
          { type: 'function_call', call_id: 'c2', name: 'ver_stock', arguments: '{"talla":"L"}' },
          { type: 'function_call', call_id: 'c3', name: 'ver_stock', arguments: '{roto' },
        ] as unknown as OpenAI.Responses.ResponseOutputItem[],
      },
      { output: [say('Sí, hay 3 en M 🙌')] },
    ]);
    const runTool = vi.fn(async (_name: string, input: unknown) =>
      (input as { talla: string }).talla === 'L' ? { content: 'sin datos', isError: true } : { content: '{"M":3}' },
    );
    const res = await provider.reply(baseReq({ model: 'gpt-5.6-luna', apiKey: 'sk-test', runTool }));

    expect(res).toMatchObject({ text: 'Sí, hay 3 en M 🙌', refused: false, timedOut: false, toolCalls: 3 });
    // input_tokens de OpenAI incluye lo leído de caché; aquí va aparte.
    expect(res.usage).toEqual({ inputTokens: 80, outputTokens: 10, cacheReadTokens: 120, cacheWriteTokens: 0 });
    expect(runTool).toHaveBeenCalledTimes(2);
    const first = calls[0];
    expect(first).toMatchObject({
      model: 'gpt-5.6-luna',
      instructions: 'sistema\n\nChat con Ana',
      store: false,
      reasoning: { effort: 'low' },
      include: ['reasoning.encrypted_content'],
      tools: [{ type: 'function', name: 'ver_stock', description: 'Stock', parameters: { type: 'object', properties: {} }, strict: false }],
    });
    expect(first.prompt_cache_key).toMatch(/^wa-[0-9a-f]{24}$/);
    expect(first.input).toEqual([{ role: 'user', content: '¿tienen el polo negro en M?' }]);
    // Segunda vuelta: historial + salida tal cual + un resultado por llamada, en orden.
    const second = calls[1].input as Array<Record<string, unknown>>;
    expect(second).toHaveLength(8);
    expect(second[1]).toMatchObject({ type: 'reasoning', encrypted_content: 'cifrado' });
    expect(second.slice(5)).toEqual([
      { type: 'function_call_output', call_id: 'c1', output: '{"M":3}' },
      { type: 'function_call_output', call_id: 'c2', output: 'Error: sin datos' },
      { type: 'function_call_output', call_id: 'c3', output: expect.stringContaining('no son JSON válido') },
    ]);
  });

  it('las fotos de ver_fotos vuelven como imágenes en el resultado', async () => {
    const { provider, calls } = fakeOpenAi([
      { output: [{ type: 'function_call', call_id: 'c1', name: 'ver_fotos', arguments: '{"urls":["https://t.test/a.jpg"]}' }] as unknown as OpenAI.Responses.ResponseOutputItem[] },
      { output: [say('Es el baggy negro')] },
    ]);
    const runTool = vi.fn(async () => ({ content: 'Estas son las fotos', images: [{ mime: 'image/jpeg', base64: 'BBBB' }] }));
    await provider.reply(baseReq({ model: 'gpt-5.6-luna', runTool }));
    const second = calls[1].input as Array<Record<string, unknown>>;
    expect(second[second.length - 1]).toEqual({
      type: 'function_call_output',
      call_id: 'c1',
      output: [
        { type: 'input_text', text: 'Estas son las fotos' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,BBBB', detail: 'low' },
      ],
    });
  });

  it('GPT-4.1 va sin razonamiento', async () => {
    const { provider, calls } = fakeOpenAi([{ output: [say('Hola')] }]);
    await provider.reply(baseReq({ model: 'gpt-4.1-mini' }));
    expect(calls[0].reasoning).toBeUndefined();
    expect(calls[0].include).toBeUndefined();
    expect(supportsReasoning('gpt-5.6-terra')).toBe(true);
    expect(supportsReasoning('o4-mini')).toBe(true);
    expect(supportsReasoning('gpt-4o')).toBe(false);
  });

  it('una negativa o el filtro de contenido no mandan texto', async () => {
    const refusal = { type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: 'No puedo' }] } as unknown as OpenAI.Responses.ResponseOutputItem;
    const a = fakeOpenAi([{ output: [refusal] }]);
    expect(await a.provider.reply(baseReq())).toMatchObject({ text: null, refused: true });
    const b = fakeOpenAi([{ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] }]);
    expect(await b.provider.reply(baseReq())).toMatchObject({ text: null, refused: true });
  });

  it('sin tiempo no llama más', async () => {
    const { provider, calls } = fakeOpenAi([]);
    expect(await provider.reply(baseReq({ deadline: Date.now() + 1_000 }))).toMatchObject({ text: null, timedOut: true });
    expect(calls).toHaveLength(0);
  });

  it('el historial empieza con el cliente y junta turnos seguidos', () => {
    expect(
      toInput([
        { role: 'assistant', text: 'Hola, ¿en qué te ayudo?' },
        { role: 'user', text: 'hola' },
        { role: 'user', text: '¿tienen jeans?' },
        { role: 'assistant', text: 'Sí' },
      ]),
    ).toEqual([
      { role: 'user', content: 'hola\n\n¿tienen jeans?' },
      { role: 'assistant', content: 'Sí' },
    ]);
  });
});

class FakeProvider implements LlmProvider {
  readonly name = 'anthropic' as const;
  readonly defaultModel = 'claude-opus-5-5';
  requests: ReplyRequest[] = [];
  constructor(private readonly impl: (req: ReplyRequest) => Promise<Partial<ReplyResult>>) {}
  async reply(req: ReplyRequest): Promise<ReplyResult> {
    this.requests.push(req);
    const out = await this.impl(req);
    return { text: null, refused: false, timedOut: false, toolCalls: 0, model: req.model, usage: emptyUsage(), ...out };
  }
}

function assistantWith(
  provider: LlmProvider | null,
  store = conversations(),
  key: string | null = 'sk-plataforma',
  call: (name: string, input: unknown) => Promise<{ content: string }> = async () => ({ content: '[]' }),
) {
  const registry = { get: () => provider, platformKey: () => key ?? undefined } as unknown as LlmRegistry;
  const connector = {
    tools: async () => [{ name: 'buscar_productos', description: 'Busca', inputSchema: { type: 'object' } }],
    call: vi.fn(async (_acc: BotAccount, name: string, input: unknown) => call(name, input)),
  } as unknown as ConnectorClient;
  return { assistant: new WhatsappAssistant(registry, connector, store, config), connector, store };
}

const chatOf = async (store: WhatsappConversations, text = 'hola', id = 'wamid.in1') => {
  const chat = await store.get('acc1', '51999');
  store.addInbound(chat, { id, text, at: new Date().toISOString() }, 'Ana');
  return chat;
};

describe('asistente', () => {
  it('usa las herramientas de la tienda más la de derivar, y la llave de la plataforma', async () => {
    const provider = new FakeProvider(async () => ({ text: 'Hola Ana' }));
    const { assistant, store } = assistantWith(provider);
    const chat = await chatOf(store);
    expect(await assistant.reply(account(), chat, Date.now() + 30_000)).toEqual({ text: 'Hola Ana', handoff: false });
    const req = provider.requests[0];
    expect(req.tools.map((t) => t.name)).toEqual(['buscar_productos', HANDOFF_TOOL.name]);
    expect(req).toMatchObject({ apiKey: 'sk-plataforma', model: 'claude-opus-5-5', effort: 'low', history: [{ role: 'user', text: 'hola' }] });
  });

  it('derivar a una persona calla al bot en ese chat', async () => {
    const provider = new FakeProvider(async (req) => {
      await req.runTool(HANDOFF_TOOL.name, { motivo: 'reclamo' });
      return { text: 'Te paso con el equipo' };
    });
    const { assistant, store } = assistantWith(provider);
    const chat = await chatOf(store, 'quiero hacer un reclamo');
    expect(await assistant.reply(account(), chat, Date.now() + 30_000)).toEqual({ text: 'Te paso con el equipo', handoff: true });
    expect(store.inHandoff(chat)).toBe(true);
  });

  it('las demás herramientas van al conector con el chat', async () => {
    const provider = new FakeProvider(async (req) => {
      await req.runTool('buscar_productos', { q: 'polo' });
      return { text: 'Tenemos polos' };
    });
    const { assistant, store, connector } = assistantWith(provider);
    const chat = await chatOf(store);
    await assistant.reply(account(), chat, Date.now() + 30_000);
    expect(connector.call).toHaveBeenCalledWith(expect.objectContaining({ id: 'acc1' }), 'buscar_productos', { q: 'polo' }, { waId: '51999', name: 'Ana', phoneNumberId: '1550803461450215' });
  });

  it('si la IA falla: mensaje de respaldo y pasa al equipo', async () => {
    const { assistant, store } = assistantWith(new FakeProvider(async () => Promise.reject(new Error('529 overloaded'))));
    const chat = await chatOf(store);
    expect(await assistant.reply(account(), chat, Date.now() + 30_000)).toEqual({ text: FALLBACK_TEXT, handoff: true });
    expect(store.inHandoff(chat)).toBe(true);
  });

  it('sin llave de IA no responde nada', async () => {
    const { assistant, store } = assistantWith(new FakeProvider(async () => ({ text: 'x' })), conversations(), null);
    const chat = await chatOf(store);
    expect(await assistant.reply(account(), chat, Date.now() + 30_000)).toEqual({ text: null, handoff: false });
  });
});

describe('fotos e imágenes en el chat', () => {
  const photoUrl = (n: string) => `https://tienda.test/api/email-image/item/${n}.webp?w=1080`;
  const jpg = { data: Buffer.from('jpg'), mime: 'image/jpeg' };
  const fakeActions = () => {
    const sent: Array<{ link: string; caption: string | undefined }> = [];
    const actions: ReplyActions = {
      sendImage: vi.fn(async (link: string, caption: string | undefined) => {
        sent.push({ link, caption });
        return true;
      }),
      media: vi.fn(async (ref: string) => (ref === 'foto_0a1b2c3d' ? jpg : null)),
      fetchImage: vi.fn(async () => jpg),
    };
    return { sent, actions };
  };
  const catalog = async () => ({ content: JSON.stringify({ productos: [{ producto: 'baggy', url: 'https://tienda.test/product/baggy', foto: photoUrl('baggy-negro') }] }) });

  it('saca las URL de un resultado', () => {
    expect(urlsIn('{"foto":"https://t.test/a.jpg?w=1","url":"https://t.test/p"} ver https://t.test/b.png.')).toEqual(['https://t.test/a.jpg?w=1', 'https://t.test/p', 'https://t.test/b.png']);
  });

  it('solo manda fotos que trajo la tienda en esta respuesta, y con eso puede bastar', async () => {
    const outs: string[] = [];
    const provider = new FakeProvider(async (req) => {
      expect(req.tools.map((t) => t.name)).toEqual(['buscar_productos', SEND_PHOTOS_TOOL.name, LOOK_PHOTOS_TOOL.name, HANDOFF_TOOL.name]);
      outs.push((await req.runTool(SEND_PHOTOS_TOOL.name, { fotos: [{ url: photoUrl('baggy-negro') }] })).content);
      await req.runTool('buscar_productos', { texto: 'baggy' });
      outs.push((await req.runTool(SEND_PHOTOS_TOOL.name, { fotos: [{ url: photoUrl('baggy-negro'), texto: 'Baggy · Negro · S/ 80' }, { url: 'https://otra.test/x.jpg' }] })).content);
      return { text: null };
    });
    const { assistant, store } = assistantWith(provider, conversations(), 'sk', catalog);
    const { sent, actions } = fakeActions();
    const chat = await chatOf(store, 'busco un baggy');
    expect(await assistant.reply(account(), chat, Date.now() + 30_000, actions)).toEqual({ text: null, handoff: false });
    expect(sent).toEqual([{ link: photoUrl('baggy-negro'), caption: 'Baggy · Negro · S/ 80' }]);
    expect(outs[0]).toContain('No mandé');
    expect(outs[1]).toContain('Enviada: Baggy · Negro · S/ 80');
    expect(outs[1]).toContain('No mandé https://otra.test/x.jpg');
    expect(store.inHandoff(chat)).toBe(false);
  });

  it('ver_fotos le muestra a la IA las fotos del catálogo para compararlas', async () => {
    let looked: unknown;
    const provider = new FakeProvider(async (req) => {
      await req.runTool('buscar_productos', {});
      looked = await req.runTool(LOOK_PHOTOS_TOOL.name, { urls: [photoUrl('baggy-negro'), 'https://otra.test/y.jpg'] });
      return { text: 'Es el Baggy negro' };
    });
    const { assistant, store } = assistantWith(provider, conversations(), 'sk', catalog);
    const { actions } = fakeActions();
    await assistant.reply(account(), await chatOf(store), Date.now() + 30_000, actions);
    expect(looked).toMatchObject({ images: [{ mime: 'image/jpeg', base64: jpg.data.toString('base64') }] });
    expect(actions.fetchImage).toHaveBeenCalledTimes(1);
  });

  it('la IA ve la imagen del cliente y la tienda recibe la captura por su referencia', async () => {
    const store = conversations();
    const chat = await store.get('acc1', '51999');
    store.addInbound(chat, { id: 'wamid.ok', text: 'te pagué', at: new Date().toISOString() });
    store.addInbound(chat, {
      id: 'wamid.p',
      text: '[El cliente envió una imagen (foto_0a1b2c3d)]',
      at: new Date().toISOString(),
      media: { ref: 'foto_0a1b2c3d', id: 'meta-1', mime: 'image/jpeg' },
    });
    const provider = new FakeProvider(async (req) => {
      await req.runTool('registrar_captura_de_pago', { numero: 1024, captura: 'foto_0a1b2c3d', otra: 'foto_ffffffff' });
      return { text: 'Recibimos tu captura 🙌' };
    });
    const { assistant, connector } = assistantWith(provider, store);
    const { actions } = fakeActions();
    await assistant.reply(account(), chat, Date.now() + 30_000, actions);
    expect(provider.requests[0].history[1].images).toEqual([{ mime: 'image/jpeg', base64: jpg.data.toString('base64') }]);
    expect(connector.call).toHaveBeenCalledWith(
      expect.anything(),
      'registrar_captura_de_pago',
      { numero: 1024, captura: { mime_type: 'image/jpeg', base64: jpg.data.toString('base64') }, otra: 'foto_ffffffff' },
      expect.anything(),
    );
  });

  it('sin acciones (otro uso del asistente) no hay herramientas de fotos', async () => {
    const provider = new FakeProvider(async () => ({ text: 'Hola' }));
    const { assistant, store } = assistantWith(provider);
    await assistant.reply(account(), await chatOf(store), Date.now() + 30_000);
    expect(provider.requests[0].tools.map((t) => t.name)).toEqual(['buscar_productos', HANDOFF_TOOL.name]);
  });
});

describe('chats en memoria', () => {
  it('guarda los últimos mensajes y la derivación vence', async () => {
    const store = conversations();
    const chat = await store.get('acc1', '51999');
    for (let i = 0; i < MAX_MESSAGES + 5; i++) store.addInbound(chat, { id: `m${i}`, text: `${i}`, at: new Date().toISOString() });
    expect(chat.messages).toHaveLength(MAX_MESSAGES);
    expect(chat.messages[0].text).toBe('5');
    store.addInbound(chat, { text: 'x'.repeat(5000), at: new Date().toISOString() });
    expect(chat.messages[chat.messages.length - 1].text.length).toBeLessThan(2100);

    const now = Date.now();
    store.startHandoff(chat, 60, now);
    expect(store.inHandoff(chat, now + 59 * 60_000)).toBe(true);
    expect(store.inHandoff(chat, now + 61 * 60_000)).toBe(false);
  });
});

/** El servicio del webhook con la IA y Meta simuladas. */
function service(opts: { reply?: (chat: Conversation, actions: ReplyActions) => Promise<string | null>; bot?: Partial<BotAccount> } = {}) {
  const store = conversations();
  const acc = account(opts.bot);
  const sent: Array<{ to: string; text: string }> = [];
  let n = 0;
  const graph = {
    sendText: vi.fn(async (_auth: unknown, to: string, text: string) => {
      sent.push({ to, text });
      return [`wamid.out${++n}`];
    }),
    markReadTyping: vi.fn(async () => undefined),
    sendImage: vi.fn(async (_auth: unknown, to: string, link: string) => {
      sent.push({ to, text: `foto ${link}` });
      return `wamid.out${++n}`;
    }),
    downloadMedia: vi.fn(async () => ({ data: Buffer.from('jpg'), mime: 'image/jpeg' })),
  } as unknown as GraphClient;
  const assistant = {
    reply: vi.fn(async (_a: BotAccount, chat: Conversation, _d: number, actions: ReplyActions) => ({
      text: opts.reply ? await opts.reply(chat, actions) : 'Hola 👋',
      handoff: false,
    })),
  } as unknown as WhatsappAssistant;
  const http = {
    request: vi.fn(async (url: string) => ({
      status: 200,
      headers: new Headers({ 'content-type': url.endsWith('.html') ? 'text/html' : 'image/jpeg' }),
      data: Buffer.from('jpg'),
    })),
  } as unknown as HttpClientService;
  const accounts = { byPhoneNumberId: async (id: string) => (id === acc.phoneNumberId ? acc : null) };
  const svc = new WhatsappService(accounts as never, store, assistant, graph, config, http);
  return { svc, store, sent, graph, assistant, http };
}

const nowTs = () => String(Math.floor(Date.now() / 1000));
const payload = (field: string, value: Record<string, unknown>, phoneNumberId = '1550803461450215') => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '29863232376694447', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: phoneNumberId }, ...value } }] }],
});
const inbound = (id: string, text: string, ts = nowTs()) =>
  payload('messages', {
    contacts: [{ wa_id: '51999', profile: { name: 'Ana' } }],
    messages: [{ id, from: '51999', timestamp: ts, type: 'text', text: { body: text } }],
  });

describe('webhook de WhatsApp', () => {
  it('responde al cliente y guarda los dos mensajes', async () => {
    const { svc, store, sent, graph } = service();
    await svc.handle(inbound('wamid.a', 'hola'));
    expect(sent).toEqual([{ to: '51999', text: 'Hola 👋' }]);
    expect(graph.markReadTyping).toHaveBeenCalledWith(expect.anything(), 'wamid.a');
    const chat = await store.get('acc1', '51999');
    expect(chat.name).toBe('Ana');
    expect(chat.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'hola'],
      ['assistant', 'Hola 👋'],
    ]);
  });

  it('un reintento de Meta no se responde dos veces', async () => {
    const { svc, sent } = service();
    await svc.handle(inbound('wamid.a', 'hola'));
    await svc.handle(inbound('wamid.a', 'hola'));
    expect(sent).toHaveLength(1);
  });

  it('si el equipo responde desde su app, el bot se calla', async () => {
    const { svc, store, sent } = service();
    await svc.handle(payload('smb_message_echoes', { message_echoes: [{ id: 'wamid.e1', from: '51902675269', to: '51999', timestamp: nowTs(), type: 'text', text: { body: 'Hola, soy Luis' } }] }));
    await svc.handle(inbound('wamid.b', '¿y el envío?'));
    expect(sent).toHaveLength(0);
    const chat = await store.get('acc1', '51999');
    expect(chat.messages.map((m) => m.role)).toEqual(['business', 'user']);
    expect(store.inHandoff(chat)).toBe(true);
  });

  it('reacciones, mensajes viejos, números ajenos y el bot apagado no se responden', async () => {
    const { svc, sent } = service();
    await svc.handle(payload('messages', { messages: [{ id: 'wamid.r', from: '51999', type: 'reaction', reaction: { emoji: '👍' } }] }));
    await svc.handle(inbound('wamid.old', 'hola', String(Math.floor((Date.now() - MAX_REPLY_AGE_MS - 60_000) / 1000))));
    await svc.handle(payload('messages', { messages: [{ id: 'wamid.x', from: '51999', type: 'text', text: { body: 'hola' } }] }, '999999'));
    expect(sent).toHaveLength(0);

    const off = service({ bot: { botEnabled: false } });
    await off.svc.handle(inbound('wamid.c', 'hola'));
    expect(off.sent).toHaveLength(0);
  });

  it('lo que llega mientras la IA piensa se responde después, en orden', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const { svc, store, sent } = service({
      reply: async (chat) => {
        calls++;
        if (calls === 1) {
          await gate;
          return 'Respuesta a 1';
        }
        return `Respuesta a ${chat.messages.filter((m) => m.role === 'user').length}`;
      },
    });
    const first = svc.handle(inbound('wamid.1', 'uno'));
    await vi.waitFor(() => expect(calls).toBe(1));
    const second = svc.handle(inbound('wamid.2', 'dos'));
    release();
    await Promise.all([first, second]);
    expect(sent.map((s) => s.text)).toEqual(['Respuesta a 1', 'Respuesta a 2']);
    const chat = await store.get('acc1', '51999');
    expect(chat.messages.map((m) => m.text)).toEqual(['uno', 'Respuesta a 1', 'dos', 'Respuesta a 2']);
  });

  it('una imagen del cliente queda con su referencia; las fotos van antes del texto en el historial', async () => {
    let seen: Buffer | null = null;
    const { svc, store, sent, graph } = service({
      reply: async (chat, actions) => {
        const ref = chat.messages[0].media!.ref;
        seen = (await actions.media(ref))?.data ?? null;
        expect(await actions.sendImage('https://tienda.test/a.jpg', 'Baggy · Negro')).toBe(true);
        expect(await actions.sendImage('https://tienda.test/pagina.html', 'no es foto')).toBe(false);
        return '¿Es este?';
      },
    });
    await svc.handle(
      payload('messages', {
        contacts: [{ wa_id: '51999', profile: { name: 'Ana' } }],
        messages: [{ id: 'wamid.img', from: '51999', timestamp: nowTs(), type: 'image', image: { id: 'meta-9', mime_type: 'image/jpeg' } }],
      }),
    );
    expect(seen).toEqual(Buffer.from('jpg'));
    expect(graph.downloadMedia).toHaveBeenCalledWith(expect.anything(), 'meta-9', expect.any(Number));
    expect(sent.map((s) => s.text)).toEqual(['foto https://tienda.test/a.jpg', '¿Es este?']);
    const chat = await store.get('acc1', '51999');
    expect(chat.messages.map((m) => m.text)).toEqual([`[El cliente envió una imagen (${mediaRef('wamid.img')})]`, '[Foto enviada: Baggy · Negro]', '¿Es este?']);
    expect(chat.messages[0].media).toEqual({ ref: mediaRef('wamid.img'), id: 'meta-9', mime: 'image/jpeg' });
  });

  it('si solo mandó fotos, igual quedan en el historial', async () => {
    const { svc, store } = service({
      reply: async (_chat, actions) => {
        await actions.sendImage('https://tienda.test/qr.jpg', 'QR Yape');
        return null;
      },
    });
    await svc.handle(inbound('wamid.q', 'quiero pagar con yape'));
    const chat = await store.get('acc1', '51999');
    expect(chat.messages.map((m) => m.text)).toEqual(['quiero pagar con yape', '[Foto enviada: QR Yape]']);
  });

  it('un error en un chat no tumba el webhook', async () => {
    const { svc } = service({ reply: async () => Promise.reject(new Error('boom')) });
    await expect(svc.handle(inbound('wamid.z', 'hola'))).resolves.toBeUndefined();
  });
});
