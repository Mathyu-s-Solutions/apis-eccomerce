import Anthropic from '@anthropic-ai/sdk';
import { Injectable } from '@nestjs/common';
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

/** Vueltas de herramientas por respuesta: buscar, ver stock, cotizar y crear el pedido caben de sobra. */
const MAX_ROUNDS = 6;
/** Sin este margen no vale la pena otra vuelta: el cliente ya esperó demasiado. */
const MIN_ROUND_MS = 3_000;

/**
 * Modelos que aceptan el `fallbacks` del servidor: si el filtro de seguridad rechaza una
 * consulta normal ("¿tienen polos negros?" no debería, pero puede), la API la repite con otro
 * modelo en la misma llamada. Haiku 5.5 no lo tiene.
 */
const SERVER_FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Claude por la API de Mensajes, con el ciclo de herramientas a mano: las herramientas son las
 * que publica el conector de cada tienda y cada vuelta tiene que caber en el tiempo del webhook.
 *
 * - El historial entre turnos va solo en texto (sin bloques de pensamiento), así que recortarlo
 *   no invalida nada; dentro de un turno la respuesta se devuelve tal cual (`content` completo),
 *   como pide la API para el pensamiento y los `fallback`.
 * - Caché: `system` + herramientas con un punto de caché fijo (no cambian en el día), y el
 *   automático de arriba para el historial.
 */
@Injectable()
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic' as const;
  readonly defaultModel = 'claude-opus-5-5';
  private readonly clients = new Map<string, Anthropic>();

  async reply(req: ReplyRequest): Promise<ReplyResult> {
    const client = this.client(req.apiKey);
    const tools: Anthropic.Beta.BetaTool[] = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
    }));
    const messages: Anthropic.Beta.BetaMessageParam[] = toMessages(req.history);
    const usage = emptyUsage();
    const fallback = SERVER_FALLBACK_MODELS.has(req.model);
    let toolCalls = 0;
    let model = req.model;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const remaining = req.deadline - Date.now();
      if (remaining < MIN_ROUND_MS) break;

      const res = await client.beta.messages.create(
        {
          model: req.model,
          max_tokens: 16000,
          system: [
            { type: 'text', text: req.system, cache_control: { type: 'ephemeral' } },
            ...(req.context ? [{ type: 'text' as const, text: req.context }] : []),
          ],
          ...(tools.length ? { tools } : {}),
          messages,
          output_config: { effort: req.effort },
          cache_control: { type: 'ephemeral' },
          ...(fallback ? { betas: [SERVER_FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { timeout: remaining, maxRetries: 1 },
      );
      addUsage(usage, res.usage);
      model = res.model;

      if (res.stop_reason === 'refusal') {
        return { text: null, refused: true, timedOut: false, toolCalls, model, usage };
      }
      if (res.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: res.content });
        continue;
      }
      const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      if (res.stop_reason === 'tool_use' && calls.length) {
        messages.push({ role: 'assistant', content: res.content });
        toolCalls += calls.length;
        // Todas las respuestas en un solo mensaje, aunque alguna falle.
        const results = await Promise.all(
          calls.map(async (call): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
            const out: ToolOutcome = await req.runTool(call.name, call.input).catch((err: unknown) => ({
              content: `Error: ${err instanceof Error ? err.message : String(err)}`,
              isError: true,
            }));
            const images = out.isError ? [] : imageBlocks(out.images);
            return {
              type: 'tool_result',
              tool_use_id: call.id,
              content: images.length ? [{ type: 'text', text: out.content }, ...images] : out.content,
              ...(out.isError ? { is_error: true } : {}),
            };
          }),
        );
        messages.push({ role: 'user', content: results });
        continue;
      }
      // end_turn, max_tokens o stop_sequence: lo que haya escrito.
      return { text: textOf(res.content), refused: false, timedOut: false, toolCalls, model, usage };
    }
    return { text: null, refused: false, timedOut: true, toolCalls, model, usage };
  }

  /** Un cliente por llave (cada tienda puede traer la suya). */
  protected client(apiKey: string): Anthropic {
    let client = this.clients.get(apiKey);
    if (!client) {
      client = new Anthropic({ apiKey });
      this.clients.set(apiKey, client);
    }
    return client;
  }
}

/** El historial para la API: empieza con el cliente; turnos seguidos del mismo lado se juntan. Las imágenes del cliente van con su texto. */
export function toMessages(history: ChatTurn[]): Anthropic.Beta.BetaMessageParam[] {
  return mergeTurns(history).map((t) => {
    const images = t.role === 'user' ? imageBlocks(t.images) : [];
    return { role: t.role, content: images.length ? [{ type: 'text' as const, text: t.text }, ...images] : t.text };
  });
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

/** Claude acepta JPEG, PNG, GIF y WebP; lo demás se salta. */
function imageBlocks(images: ChatImage[] | undefined): Anthropic.Beta.BetaImageBlockParam[] {
  return (images ?? [])
    .filter((i): i is ChatImage & { mime: ImageType } => (IMAGE_TYPES as readonly string[]).includes(i.mime))
    .map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } }));
}

function textOf(content: Anthropic.Beta.BetaContentBlock[]): string | null {
  const text = content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  return text || null;
}

function addUsage(acc: ReplyUsage, u: Anthropic.Beta.BetaUsage): void {
  acc.inputTokens += u.input_tokens ?? 0;
  acc.outputTokens += u.output_tokens ?? 0;
  acc.cacheReadTokens += u.cache_read_input_tokens ?? 0;
  acc.cacheWriteTokens += u.cache_creation_input_tokens ?? 0;
}
