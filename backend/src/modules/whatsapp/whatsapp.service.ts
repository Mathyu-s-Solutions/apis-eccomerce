import { Inject, Injectable, Logger } from '@nestjs/common';
import { HttpClientService } from '../../common/http/http-client.service';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { type BotAccount, WhatsappAccounts } from './accounts.store';
import { mask, type ReplyActions, WhatsappAssistant } from './assistant.service';
import { type Conversation, type StoredMessage, WhatsappConversations } from './conversations.store';
import { type GraphAuth, GraphClient, type MediaFile } from './graph.client';
import {
  type ChangeValue,
  EchoMessageSchema,
  type EchoMessage,
  InboundMessageSchema,
  inboundMedia,
  inboundText,
  mediaRef,
  parseEach,
  StatusSchema,
  WebhookPayloadSchema,
} from './webhook.types';

/**
 * Tiempo para responder dentro del webhook. Se responde dentro del request porque en Cloud
 * Run la CPU solo está asignada mientras dura; si Meta se cansa de esperar y reintenta, el
 * reintento se reconoce por el id del mensaje y no se responde dos veces.
 */
export const REPLY_BUDGET_MS = 30_000;
/** Un mensaje más viejo que esto (Meta reintentando tras una caída) se guarda pero no se responde. */
export const MAX_REPLY_AGE_MS = 30 * 60_000;
const SEEN_TTL_MS = 6 * 60 * 60_000;
const MAX_SEEN = 10_000;
/**
 * Imágenes del cliente: hasta este peso (WhatsApp las comprime a unos cientos de KB). Van en base64 a la IA y a la
 * tienda, que en Vercel acepta hasta 4,5 MB por request.
 */
export const MAX_MEDIA_BYTES = 3 * 1024 * 1024;
/** Fotos que se mandan: WhatsApp acepta hasta 5 MB, solo JPEG o PNG. */
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const SENDABLE_IMAGE_TYPES = ['image/jpeg', 'image/png'];
const MEDIA_TTL_MS = 15 * 60_000;
const MAX_CACHED_MEDIA = 30;

/**
 * Lo que llega de WhatsApp: mensajes de clientes (se responden con la IA), mensajes que el
 * negocio manda desde su app (el bot se calla un rato) y estados de entrega (solo al log).
 */
@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);
  /** wamid ya recibidos o enviados por el bot (los reintentos de Meta y los ecos). */
  private readonly seen = new Map<string, number>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly unknownPhones = new Set<string>();
  /** Imágenes descargadas (del cliente o del catálogo): la IA las ve y la tienda las recibe en la misma respuesta. */
  private readonly mediaCache = new Map<string, { at: number; file: MediaFile }>();

  constructor(
    private readonly accounts: WhatsappAccounts,
    private readonly conversations: WhatsappConversations,
    private readonly assistant: WhatsappAssistant,
    private readonly graph: GraphClient,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    private readonly http: HttpClientService,
  ) {}

  async handle(body: unknown): Promise<void> {
    const parsed = WebhookPayloadSchema.safeParse(body);
    if (!parsed.success || parsed.data.object !== 'whatsapp_business_account') return;
    const pending: Array<{ account: BotAccount; chat: Conversation }> = [];

    for (const entry of parsed.data.entry) {
      for (const change of entry.changes) {
        const phoneNumberId = change.value.metadata?.phone_number_id;
        if (!phoneNumberId) continue;
        const account = await this.accounts.byPhoneNumberId(phoneNumberId);
        if (!account) {
          if (!this.unknownPhones.has(phoneNumberId)) {
            this.unknownPhones.add(phoneNumberId);
            this.logger.warn(`Webhook de un número que no está conectado: ${phoneNumberId}`);
          }
          continue;
        }
        if (change.field === 'messages') {
          this.logStatuses(account, change.value);
          for (const chat of await this.receive(account, change.value)) {
            if (!pending.some((p) => p.chat === chat)) pending.push({ account, chat });
          }
        } else if (change.field === 'smb_message_echoes') {
          await this.echoes(account, change.value);
        }
      }
    }

    // Chats distintos en paralelo; cada chat, de a uno.
    await Promise.all(pending.map(({ account, chat }) => this.withLock(`${account.id}:${chat.waId}`, () => this.respond(account, chat))));
  }

  /** Guarda los mensajes del cliente. Devuelve los chats que hay que responder. */
  private async receive(account: BotAccount, value: ChangeValue): Promise<Conversation[]> {
    const chats: Conversation[] = [];
    for (const msg of parseEach(InboundMessageSchema, value.messages)) {
      if (this.wasSeen(msg.id)) continue;
      const media = inboundMedia(msg);
      const ref = media ? mediaRef(msg.id) : undefined;
      const text = inboundText(msg, ref);
      if (text === null) continue;
      const chat = await this.conversations.get(account.id, msg.from);
      if (this.conversations.hasMessage(chat, msg.id)) continue;
      const name = value.contacts?.find((c) => c.wa_id === msg.from)?.profile?.name ?? null;
      this.conversations.addInbound(chat, { id: msg.id, text, at: isoOf(msg.timestamp), ...(media && ref ? { media: { ref, id: media.id, mime: media.mime } } : {}) }, name);
      if (!chats.includes(chat)) chats.push(chat);
    }
    return chats;
  }

  /** Alguien del negocio escribió desde su app: queda en el historial y el bot se calla un rato. */
  private async echoes(account: BotAccount, value: ChangeValue): Promise<void> {
    for (const echo of parseEach(EchoMessageSchema, value.message_echoes)) {
      if (this.wasSeen(echo.id)) continue;
      const chat = await this.conversations.get(account.id, echo.to);
      if (this.conversations.hasMessage(chat, echo.id)) continue;
      this.conversations.addOutbound(chat, { role: 'business', id: echo.id, text: echoText(echo), at: isoOf(echo.timestamp) });
      this.conversations.startHandoff(chat, this.config.whatsapp.handoffMinutes);
      this.logger.log(`${account.businessName}: el equipo respondió a ${mask(chat.waId)} desde su app; el bot se calla.`);
    }
  }

  private async respond(account: BotAccount, chat: Conversation): Promise<void> {
    if (!account.botEnabled || this.conversations.inHandoff(chat)) return;
    const last = chat.messages[chat.messages.length - 1];
    if (!last || last.role !== 'user') return;
    if (Date.now() - Date.parse(last.at) > MAX_REPLY_AGE_MS) return;

    const auth = { phoneNumberId: account.phoneNumberId, accessToken: account.accessToken };
    if (last.id) await this.graph.markReadTyping(auth, last.id);
    // La IA ve el historial hasta aquí (lo copia antes de esperar nada); lo que llegue mientras
    // piensa se responde después.
    const answered = chat.messages[chat.messages.length - 1]?.id;
    // Lo que el bot manda en esta respuesta, en orden: las fotos (salen mientras la IA trabaja) y el texto.
    const sent: StoredMessage[] = [];
    const reply = await this.assistant.reply(account, chat, Date.now() + REPLY_BUDGET_MS, this.actions(account, auth, chat, sent));

    if (reply.text) {
      let ids: string[] = [];
      try {
        ids = await this.graph.sendText(auth, chat.waId, reply.text);
      } catch (err) {
        this.logger.error(`${account.businessName}: no se pudo enviar a ${mask(chat.waId)}: ${err instanceof Error ? err.message : String(err)}`);
      }
      for (const id of ids) this.markSeen(id);
      if (ids.length) sent.push({ role: 'assistant', id: ids[0], text: reply.text, at: new Date().toISOString() });
    }
    if (!sent.length) return;
    // Justo después del mensaje que respondió (puede haber llegado otro mientras tanto).
    const index = answered ? chat.messages.findIndex((m) => m.id === answered) : -1;
    sent.forEach((msg, i) => this.conversations.addOutbound(chat, msg, index >= 0 ? index + 1 + i : undefined));
  }

  /** Mandar fotos y descargar imágenes durante una respuesta. Lo enviado queda en `sent`, para el historial. */
  private actions(account: BotAccount, auth: GraphAuth, chat: Conversation, sent: StoredMessage[]): ReplyActions {
    return {
      sendImage: async (link, caption) => {
        // Meta acepta cualquier enlace y falla después: antes se comprueba que sea una foto que WhatsApp muestra.
        const photo = await this.fetchImage(link, SENDABLE_IMAGE_TYPES, MAX_PHOTO_BYTES);
        if (!photo) {
          this.logger.warn(`${account.businessName}: no se mandó una foto que no es JPEG ni PNG: ${link}`);
          return false;
        }
        try {
          const id = await this.graph.sendImage(auth, chat.waId, link, caption);
          if (!id) return false;
          this.markSeen(id);
          sent.push({ role: 'assistant', id, text: `[Foto enviada${caption ? `: ${caption}` : ''}]`, at: new Date().toISOString() });
          return true;
        } catch (err) {
          this.logger.error(`${account.businessName}: no se pudo enviar una foto a ${mask(chat.waId)}: ${err instanceof Error ? err.message : String(err)}`);
          return false;
        }
      },
      media: async (ref) => {
        const media = this.conversations.mediaByRef(chat, ref);
        if (!media) return null;
        const key = `${account.id}:${media.id}`;
        const hit = this.cachedMedia(key);
        if (hit) return hit;
        const file = await this.graph.downloadMedia(auth, media.id, MAX_MEDIA_BYTES).catch((err: unknown) => {
          this.logger.warn(`${account.businessName}: no se pudo descargar la imagen de ${mask(chat.waId)}: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        });
        if (file) this.cacheMedia(key, file);
        return file;
      },
      fetchImage: (url) => this.fetchImage(url, ['image/jpeg', 'image/png', 'image/webp'], MAX_MEDIA_BYTES),
    };
  }

  /** Descarga una foto por URL (https) si es de uno de esos tipos y no pesa más de la cuenta. */
  private async fetchImage(url: string, types: string[], maxBytes: number): Promise<MediaFile | null> {
    if (!/^https:\/\//.test(url)) return null;
    const hit = this.cachedMedia(url);
    if (hit) return types.includes(hit.mime) && hit.data.length <= maxBytes ? hit : null;
    try {
      const res = await this.http.request<Buffer>(url, { upstream: 'whatsapp-photo', parse: 'buffer', timeoutMs: 10_000, retries: 0 });
      const mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
      if (res.status >= 400 || !mime.startsWith('image/') || !res.data?.length) return null;
      const file = { data: res.data, mime };
      this.cacheMedia(url, file);
      return types.includes(mime) && file.data.length <= maxBytes ? file : null;
    } catch {
      return null;
    }
  }

  private cachedMedia(key: string, now = Date.now()): MediaFile | null {
    const hit = this.mediaCache.get(key);
    if (!hit) return null;
    if (now - hit.at > MEDIA_TTL_MS) {
      this.mediaCache.delete(key);
      return null;
    }
    return hit.file;
  }

  private cacheMedia(key: string, file: MediaFile, now = Date.now()): void {
    this.mediaCache.set(key, { at: now, file });
    while (this.mediaCache.size > MAX_CACHED_MEDIA) {
      const oldest = this.mediaCache.keys().next().value;
      if (oldest === undefined) break;
      this.mediaCache.delete(oldest);
    }
  }

  private logStatuses(account: BotAccount, value: ChangeValue): void {
    for (const s of parseEach(StatusSchema, value.statuses)) {
      if (s.status !== 'failed') continue;
      const e = s.errors?.[0];
      this.logger.warn(`${account.businessName}: no se entregó ${s.id} a ${mask(s.recipient_id ?? '')}: ${e?.code ?? '?'} ${e?.title ?? ''} ${e?.message ?? ''}`.trim());
    }
  }

  private async withLock(key: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn);
    const tail = run.catch((err: unknown) => {
      this.logger.error(`Chat ${key}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    });
    this.locks.set(key, tail);
    await tail;
    if (this.locks.get(key) === tail) this.locks.delete(key);
  }

  private wasSeen(id: string, now = Date.now()): boolean {
    const at = this.seen.get(id);
    if (at !== undefined && now - at < SEEN_TTL_MS) return true;
    this.markSeen(id, now);
    return false;
  }

  private markSeen(id: string, now = Date.now()): void {
    this.seen.set(id, now);
    if (this.seen.size <= MAX_SEEN) return;
    for (const [key, at] of this.seen) {
      if (now - at >= SEEN_TTL_MS || this.seen.size > MAX_SEEN) this.seen.delete(key);
      else break;
    }
  }
}

function isoOf(timestamp?: string): string {
  const seconds = Number(timestamp);
  return new Date(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now()).toISOString();
}

function echoText(echo: EchoMessage): string {
  if (echo.type === 'text' && echo.text?.body) return echo.text.body;
  return `[El equipo envió un mensaje de tipo ${echo.type}]`;
}
