import { Inject, Injectable, Logger } from '@nestjs/common';
import { HttpClientService } from '../../common/http/http-client.service';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';

/** Límite de WhatsApp para el cuerpo de un mensaje de texto. */
export const WHATSAPP_TEXT_LIMIT = 4096;
/** Límite de WhatsApp para el pie de una foto. */
export const WHATSAPP_CAPTION_LIMIT = 1024;

/** Un archivo que mandó el cliente, descargado de Meta. */
export interface MediaFile {
  data: Buffer;
  mime: string;
}

interface GraphMediaResponse {
  url?: string;
  mime_type?: string;
  file_size?: number;
}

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

  /**
   * Manda una foto por su URL pública (Meta la descarga; solo JPEG o PNG). Devuelve el wamid, o null si Meta no la
   * aceptó. Si después no la puede descargar, llega como estado "failed" al webhook.
   */
  async sendImage(auth: GraphAuth, to: string, link: string, caption?: string): Promise<string | null> {
    const text = caption?.trim().slice(0, WHATSAPP_CAPTION_LIMIT);
    return this.send(auth, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'image',
      image: { link, ...(text ? { caption: text } : {}) },
    });
  }

  /**
   * Descarga un archivo del cliente: primero su URL (dura unos minutos) y después el archivo, los dos con la llave del
   * número. null si no existe, pesa más de `maxBytes` o Meta no responde.
   */
  async downloadMedia(auth: GraphAuth, mediaId: string, maxBytes: number): Promise<MediaFile | null> {
    const headers = { authorization: `Bearer ${auth.accessToken}`, 'user-agent': 'mathyu-apis' };
    const meta = await this.http.request<GraphMediaResponse>(`https://graph.facebook.com/${this.config.whatsapp.graphVersion}/${encodeURIComponent(mediaId)}`, {
      upstream: 'whatsapp',
      headers,
      query: { phone_number_id: auth.phoneNumberId },
      timeoutMs: 8_000,
      retries: 1,
    });
    const url = meta.data?.url;
    if (meta.status >= 400 || !url || (meta.data?.file_size ?? 0) > maxBytes) {
      if (meta.status >= 400) this.logger.warn(`Graph ${meta.status} al buscar el archivo ${mediaId}`);
      return null;
    }
    const file = await this.http.request<Buffer>(url, { upstream: 'whatsapp-media', headers, parse: 'buffer', timeoutMs: 15_000, retries: 1 });
    if (file.status >= 400 || !file.data?.length || file.data.length > maxBytes) return null;
    return { data: file.data, mime: meta.data?.mime_type?.split(';')[0].trim() || 'image/jpeg' };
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
