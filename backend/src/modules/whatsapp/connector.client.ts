import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { HttpClientService } from '../../common/http/http-client.service';
import type { BotAccount } from './accounts.store';
import type { ToolOutcome, ToolSpec } from './llm/llm.types';

/**
 * El conector de cada tienda: su propia API, que publica las herramientas del bot (catálogo,
 * stock por talla y color, envío, pedidos). Contrato:
 *   GET  {connectorUrl}/tools          -> { tools: [{ name, description, input_schema }] }
 *   POST {connectorUrl}/tools/{name}   <- { input, context: { waId, name, phoneNumberId } }
 *                                      -> cualquier JSON (va tal cual a la IA); { error } si falló
 * Con `Authorization: Bearer {connectorKey}`.
 *
 * Imágenes del cliente: la IA las nombra por su referencia (`foto_1a2b3c4d`). Si la pone en la entrada de una
 * herramienta (la captura de un pago, por ejemplo), la tienda recibe en su lugar `{ mime_type, base64 }`; si no se
 * pudo descargar, le llega el texto tal cual. Las URL de fotos que devuelva una herramienta (JPEG o PNG públicas) son
 * las únicas que el bot puede mandarle al cliente o mirar.
 */

const TOOLS_TTL_MS = 10 * 60_000;
const MAX_TOOLS = 24;
/** La IA no necesita más: un catálogo entero no cabe en un chat. */
export const MAX_RESULT_CHARS = 8_000;
export const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

const ToolsResponseSchema = z.object({
  tools: z.array(
    z
      .object({
        name: z.string().regex(TOOL_NAME),
        description: z.string().min(1).max(2_000),
        input_schema: z.object({ type: z.literal('object') }).passthrough(),
      })
      .passthrough(),
  ),
});

export interface ToolContext {
  waId: string;
  name: string | null;
  phoneNumberId: string;
}

@Injectable()
export class ConnectorClient {
  private readonly logger = new Logger(ConnectorClient.name);
  private readonly cache = new Map<string, { at: number; tools: ToolSpec[] }>();

  constructor(private readonly http: HttpClientService) {}

  /** Las herramientas de la tienda. Si el conector no responde se usan las últimas que dio. */
  async tools(account: BotAccount, now = Date.now()): Promise<ToolSpec[]> {
    if (!account.connectorUrl) return [];
    const key = `${account.id}:${account.connectorUrl}`;
    const hit = this.cache.get(key);
    if (hit && now - hit.at < TOOLS_TTL_MS) return hit.tools;
    try {
      const res = await this.http.request<unknown>(`${base(account.connectorUrl)}/tools`, {
        upstream: 'whatsapp-connector',
        headers: this.headers(account),
        timeoutMs: 8_000,
        retries: 1,
      });
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
      const parsed = ToolsResponseSchema.parse(res.data);
      const tools = parsed.tools.slice(0, MAX_TOOLS).map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));
      this.cache.set(key, { at: now, tools });
      return tools;
    } catch (err) {
      this.logger.warn(`Conector de ${account.businessName} sin herramientas: ${err instanceof Error ? err.message : String(err)}`);
      return hit?.tools ?? [];
    }
  }

  async call(account: BotAccount, name: string, input: unknown, context: ToolContext): Promise<ToolOutcome> {
    if (!account.connectorUrl || !TOOL_NAME.test(name)) return { content: `La herramienta ${name} no existe.`, isError: true };
    try {
      const res = await this.http.request<unknown>(`${base(account.connectorUrl)}/tools/${name}`, {
        method: 'POST',
        upstream: 'whatsapp-connector',
        headers: this.headers(account),
        body: { input: input ?? {}, context },
        timeoutMs: 12_000,
        // Crear un pedido no se reintenta: podría quedar duplicado.
        retries: 0,
      });
      const data = res.data;
      const error = data && typeof data === 'object' && 'error' in data ? (data as { error: unknown }).error : undefined;
      if (res.status >= 400 || error !== undefined) {
        const message = typeof error === 'string' ? error : `HTTP ${res.status}`;
        this.logger.warn(`Herramienta ${name} de ${account.businessName} falló: ${message}`);
        return { content: clip(`Error: ${typeof error === 'string' ? error : stringify(data ?? message)}`), isError: true };
      }
      return { content: clip(stringify(data)) };
    } catch (err) {
      this.logger.warn(`Herramienta ${name} de ${account.businessName} no respondió: ${err instanceof Error ? err.message : String(err)}`);
      return { content: 'Error: el sistema de la tienda no respondió. Intenta otra vez o deriva a una persona.', isError: true };
    }
  }

  private headers(account: BotAccount): Record<string, string> {
    return account.connectorKey ? { authorization: `Bearer ${account.connectorKey}` } : {};
  }
}

function base(url: string): string {
  return url.replace(/\/+$/, '');
}

function stringify(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data === undefined || data === null) return 'OK';
  return JSON.stringify(data);
}

function clip(text: string): string {
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}… (resultado recortado; pide algo más específico)` : text;
}
