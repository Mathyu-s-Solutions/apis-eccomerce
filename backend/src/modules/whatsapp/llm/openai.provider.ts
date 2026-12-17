import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import {
  type ChatImage,
  type ChatTurn,
  emptyUsage,
  type LlmProvider,
  mergeTurns,
  type ReplyRequest,
  type ReplyResult,
  type ReplyUsage,
  type ToolOutcome,
} from './llm.types';

/** Vueltas de herramientas por respuesta (igual que con Claude). */
const MAX_ROUNDS = 6;
/** Sin este margen no vale la pena otra vuelta: el cliente ya esperó demasiado. */
const MIN_ROUND_MS = 3_000;

type InputItem = OpenAI.Responses.ResponseInputItem;
type OutputItem = OpenAI.Responses.ResponseOutputItem;
type CallOutput = string | OpenAI.Responses.ResponseFunctionCallOutputItemList;

/**
 * GPT por la API de Responses, con el ciclo de herramientas a mano (como `AnthropicProvider`).
 *
 * - Sin estado en OpenAI (`store: false`): los chats de los clientes no quedan guardados allá.
 *   Por eso cada vuelta reenvía la salida anterior tal cual, con el razonamiento cifrado
 *   (`include: reasoning.encrypted_content`), que los modelos de razonamiento necesitan entre
 *   una herramienta y la siguiente.
 * - Caché: OpenAI guarda solo el inicio repetido del prompt; las instrucciones fijas van
 *   primero y lo de cada chat al final, y `prompt_cache_key` junta los pedidos del mismo prompt.
 */
@Injectable()
export class OpenAiProvider implements LlmProvider {
  readonly name = 'openai' as const;
  readonly defaultModel = 'gpt-5.6-luna';
  private readonly clients = new Map<string, OpenAI>();

  async reply(req: ReplyRequest): Promise<ReplyResult> {
    const client = this.client(req.apiKey);
    const tools: OpenAI.Responses.FunctionTool[] = req.tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
      // Los esquemas de las tiendas tienen campos opcionales: el modo estricto los pide todos.
      strict: false,
    }));
    const input: InputItem[] = toInput(req.history);
    const reasoning = supportsReasoning(req.model);
    const usage = emptyUsage();
    let toolCalls = 0;
    let model = req.model;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const remaining = req.deadline - Date.now();
      if (remaining < MIN_ROUND_MS) break;

      const res = await client.responses.create(
        {
          model: req.model,
          instructions: req.context ? `${req.system}\n\n${req.context}` : req.system,
          input,
          ...(tools.length ? { tools } : {}),
          max_output_tokens: 16000,
          store: false,
          prompt_cache_key: cacheKey(req.system),
          ...(reasoning ? { reasoning: { effort: req.effort }, include: ['reasoning.encrypted_content' as const] } : {}),
        },
        { timeout: remaining, maxRetries: 1 },
      );
      addUsage(usage, res.usage);
      model = res.model;

      if (res.status === 'incomplete' && res.incomplete_details?.reason === 'content_filter') {
        return { text: null, refused: true, timedOut: false, toolCalls, model, usage };
      }
      const calls = res.output.filter((item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === 'function_call');
      if (calls.length) {
        // La salida va tal cual (razonamiento incluido), seguida de un resultado por llamada.
        input.push(...(res.output as InputItem[]));
        toolCalls += calls.length;
        const results = await Promise.all(
          calls.map(async (call): Promise<InputItem> => {
            const out = await runCall(req, call);
            return { type: 'function_call_output', call_id: call.call_id, output: out };
          }),
        );
        input.push(...results);
        continue;
      }
      const { text, refused } = textOf(res.output);
      if (refused && !text) return { text: null, refused: true, timedOut: false, toolCalls, model, usage };
      return { text, refused: false, timedOut: false, toolCalls, model, usage };
    }
    return { text: null, refused: false, timedOut: true, toolCalls, model, usage };
  }

  /** Un cliente por llave (cada tienda puede traer la suya). */
  protected client(apiKey: string): OpenAI {
    let client = this.clients.get(apiKey);
    if (!client) {
      client = new OpenAI({ apiKey });
      this.clients.set(apiKey, client);
    }
    return client;
  }
}

/** Corre una herramienta; un error vuelve como texto para que la IA lo explique. Las fotos (ver_fotos), en baja resolución. */
async function runCall(req: ReplyRequest, call: OpenAI.Responses.ResponseFunctionToolCall): Promise<CallOutput> {
  let args: unknown;
  try {
    args = call.arguments ? JSON.parse(call.arguments) : {};
  } catch {
    return 'Error: los argumentos no son JSON válido. Vuelve a llamar la herramienta con un JSON correcto.';
  }
  const out: ToolOutcome = await req.runTool(call.name, args).catch((err: unknown) => ({
    content: err instanceof Error ? err.message : String(err),
    isError: true,
  }));
  if (out.isError) return `Error: ${out.content}`;
  if (!out.images?.length) return out.content;
  return [{ type: 'input_text', text: out.content }, ...out.images.map((image) => imageInput(image, 'low'))];
}

function imageInput(image: ChatImage, detail: 'low' | 'auto'): OpenAI.Responses.ResponseInputImageContent {
  return { type: 'input_image', image_url: `data:${image.mime};base64,${image.base64}`, detail };
}

/** El historial para la API: empieza con el cliente; turnos seguidos del mismo lado se juntan. Las imágenes del cliente van con su texto. */
export function toInput(history: ChatTurn[]): InputItem[] {
  return mergeTurns(history).map((t): InputItem => {
    if (t.role === 'user' && t.images?.length) {
      return { role: 'user', content: [{ type: 'input_text', text: t.text }, ...t.images.map((image) => imageInput(image, 'auto'))] };
    }
    return { role: t.role, content: t.text };
  });
}

/** Los GPT-5 y los o-series razonan (y aceptan `reasoning`); GPT-4.1 y 4o lo rechazan. */
export function supportsReasoning(model: string): boolean {
  return /^(gpt-5|o\d)/.test(model);
}

function cacheKey(system: string): string {
  return `wa-${createHash('sha256').update(system).digest('hex').slice(0, 24)}`;
}

function textOf(output: OutputItem[]): { text: string | null; refused: boolean } {
  const parts: string[] = [];
  let refused = false;
  for (const item of output) {
    if (item.type !== 'message') continue;
    for (const c of item.content) {
      if (c.type === 'output_text') parts.push(c.text);
      else if (c.type === 'refusal') refused = true;
    }
  }
  const text = parts.join('\n').trim();
  return { text: text || null, refused };
}

function addUsage(acc: ReplyUsage, u: OpenAI.Responses.ResponseUsage | undefined): void {
  if (!u) return;
  const cached = u.input_tokens_details?.cached_tokens ?? 0;
  const written = u.input_tokens_details?.cache_write_tokens ?? 0;
  // En OpenAI `input_tokens` incluye lo leído y lo escrito en caché; aquí van aparte, como en Claude.
  acc.inputTokens += Math.max(0, u.input_tokens - cached - written);
  acc.outputTokens += u.output_tokens;
  acc.cacheReadTokens += cached;
  acc.cacheWriteTokens += written;
}
