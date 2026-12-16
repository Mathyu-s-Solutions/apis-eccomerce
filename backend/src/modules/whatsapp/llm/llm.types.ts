/**
 * Frontera entre el bot y cada proveedor de IA (Anthropic, OpenAI, Google). Cada cliente
 * elige el suyo; el bot solo conoce esto. Cada proveedor corre su propio ciclo de
 * herramientas, porque el formato de los turnos cambia de uno a otro.
 */

export const AI_PROVIDERS = ['anthropic', 'openai', 'google'] as const;
export type AiProviderName = (typeof AI_PROVIDERS)[number];

export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

/** Historial en texto: lo que dijo el cliente y lo que se le respondió. */
export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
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

export function emptyUsage(): ReplyUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}
