/**
 * Frontera entre el bot y cada proveedor de IA (Anthropic, OpenAI, Google). Cada cliente
 * elige el suyo; el bot solo conoce esto. Cada proveedor corre su propio ciclo de
 * herramientas, porque el formato de los turnos cambia de uno a otro.
 */

export const AI_PROVIDERS = ['anthropic', 'openai', 'google'] as const;
export type AiProviderName = (typeof AI_PROVIDERS)[number];

export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

/** Una imagen que la IA ve (las del cliente, descargadas de Meta). */
export interface ChatImage {
  mime: string;
  base64: string;
}

/** Historial: lo que dijo el cliente y lo que se le respondió; las imágenes, solo las del turno que se responde. */
export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  images?: ChatImage[];
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema del input (type: object). */
  inputSchema: Record<string, unknown>;
}

export interface ToolOutcome {
  content: string;
  isError?: boolean;
  /** Fotos que la IA mira junto con el resultado (ver_fotos). */
  images?: ChatImage[];
}

export interface ReplyRequest {
  model: string;
  apiKey: string;
  effort: Effort;
  /** Instrucciones fijas (en caché). */
  system: string;
  /** Lo propio de este chat (va después de `system`, fuera de su caché). */
  context?: string;
  /** Termina en un turno del cliente. */
  history: ChatTurn[];
  tools: ToolSpec[];
  runTool(name: string, input: unknown): Promise<ToolOutcome>;
  /** Hora límite (epoch ms) para terminar el ciclo. */
  deadline: number;
}

export interface ReplyUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ReplyResult {
  /** null: no hay nada que mandar (se negó, se acabó el tiempo o no escribió texto). */
  text: string | null;
  refused: boolean;
  timedOut: boolean;
  toolCalls: number;
  model: string;
  usage: ReplyUsage;
}

export interface LlmProvider {
  readonly name: AiProviderName;
  /** Modelo si el número no eligió otro. */
  readonly defaultModel: string;
  reply(req: ReplyRequest): Promise<ReplyResult>;
}

/** Turnos seguidos del mismo lado se juntan (texto e imágenes) y el historial empieza con el cliente. */
export function mergeTurns(history: ChatTurn[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const turn of history) {
    if (!turn.text.trim() && !turn.images?.length) continue;
    if (!out.length && turn.role !== 'user') continue;
    const last = out[out.length - 1];
    if (last && last.role === turn.role) {
      last.text = [last.text, turn.text].filter((t) => t.trim()).join('\n\n');
      if (turn.images?.length) last.images = [...(last.images ?? []), ...turn.images];
    } else {
      out.push({ role: turn.role, text: turn.text, ...(turn.images?.length ? { images: [...turn.images] } : {}) });
    }
  }
  return out;
}

export function emptyUsage(): ReplyUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}
