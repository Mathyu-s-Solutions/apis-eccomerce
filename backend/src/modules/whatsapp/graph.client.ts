import { Inject, Injectable, Logger } from '@nestjs/common';
import { HttpClientService } from '../../common/http/http-client.service';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';

/** Límite de WhatsApp para el cuerpo de un mensaje de texto. */
export const WHATSAPP_TEXT_LIMIT = 4096;

interface GraphSendResponse {
  messages?: Array<{ id?: string }>;
  error?: { message?: string; code?: number; error_subcode?: number; error_data?: { details?: string } };
}

export interface GraphAuth {
  phoneNumberId: string;
  accessToken: string;
}

/**
 * Cloud API de WhatsApp (Graph). Los envíos no se reintentan: un 5xx de Meta puede haber
 * entregado el mensaje igual, y un duplicado se nota más que un mensaje que no salió.
 */
@Injectable()
export class GraphClient {
  private readonly logger = new Logger(GraphClient.name);

  constructor(
    private readonly http: HttpClientService,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
  ) {}

  /** Manda un texto (partido si pasa el límite). Devuelve los wamid enviados. */
  async sendText(auth: GraphAuth, to: string, text: string): Promise<string[]> {
    const ids: string[] = [];
    for (const part of splitText(text)) {
      const id = await this.send(auth, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { body: part, preview_url: /https?:\/\//.test(part) },
      });
      if (!id) break;
      ids.push(id);
    }
    return ids;
  }

  /** Doble check azul y "escribiendo…" (dura hasta la respuesta o ~25 s). Sin importancia si falla. */
  async markReadTyping(auth: GraphAuth, messageId: string): Promise<void> {
    await this.post(auth, { messaging_product: 'whatsapp', status: 'read', message_id: messageId, typing_indicator: { type: 'text' } }, 5_000).catch(
      () => undefined,
    );
  }

  private async send(auth: GraphAuth, body: Record<string, unknown>): Promise<string | null> {
    const res = await this.post(auth, body, 15_000);
    return res.data?.messages?.[0]?.id ?? null;
  }

  private async post(auth: GraphAuth, body: Record<string, unknown>, timeoutMs: number) {
    const url = `https://graph.facebook.com/${this.config.whatsapp.graphVersion}/${auth.phoneNumberId}/messages`;
    const res = await this.http.request<GraphSendResponse>(url, {
      method: 'POST',
      upstream: 'whatsapp',
      headers: { authorization: `Bearer ${auth.accessToken}` },
      body,
      timeoutMs,
      retries: 0,
    });
    if (res.status >= 400) {
      const e = res.data?.error;
      this.logger.warn(
        `Graph ${res.status} en ${auth.phoneNumberId}: ${e?.code ?? '?'}${e?.error_subcode ? `/${e.error_subcode}` : ''} ${e?.message ?? ''} ${e?.error_data?.details ?? ''}`.trim(),
      );
    }
    return res;
  }
}

/** Parte un texto en trozos que WhatsApp acepta, cortando en saltos de línea o espacios. */
export function splitText(text: string, limit = WHATSAPP_TEXT_LIMIT): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = window.lastIndexOf('\n\n');
    if (cut < limit / 2) cut = window.lastIndexOf('\n');
    if (cut < limit / 2) cut = window.lastIndexOf(' ');
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
