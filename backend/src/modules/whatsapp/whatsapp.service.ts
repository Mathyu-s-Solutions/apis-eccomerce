import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { type BotAccount, WhatsappAccounts } from './accounts.store';
import { mask, WhatsappAssistant } from './assistant.service';
import { type Conversation, WhatsappConversations } from './conversations.store';
import { GraphClient } from './graph.client';
import {
  type ChangeValue,
  EchoMessageSchema,
  type EchoMessage,
  InboundMessageSchema,
  inboundText,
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

  constructor(
    private readonly accounts: WhatsappAccounts,
    private readonly conversations: WhatsappConversations,
    private readonly assistant: WhatsappAssistant,
    private readonly graph: GraphClient,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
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
      const text = inboundText(msg);
      if (text === null) continue;
      const chat = await this.conversations.get(account.id, msg.from);
      if (this.conversations.hasMessage(chat, msg.id)) continue;
      const name = value.contacts?.find((c) => c.wa_id === msg.from)?.profile?.name ?? null;
      this.conversations.addInbound(chat, { id: msg.id, text, at: isoOf(msg.timestamp) }, name);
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
    const reply = await this.assistant.reply(account, chat, Date.now() + REPLY_BUDGET_MS);
    if (!reply.text) return;

    let ids: string[] = [];
    try {
      ids = await this.graph.sendText(auth, chat.waId, reply.text);
    } catch (err) {
      this.logger.error(`${account.businessName}: no se pudo enviar a ${mask(chat.waId)}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!ids.length) return;
    for (const id of ids) this.markSeen(id);
    // Justo después del mensaje que respondió (puede haber llegado otro mientras tanto).
    const index = answered ? chat.messages.findIndex((m) => m.id === answered) : -1;
    this.conversations.addOutbound(chat, { role: 'assistant', id: ids[0], text: reply.text, at: new Date().toISOString() }, index >= 0 ? index + 1 : undefined);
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
