import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { DeferredWrites } from '../../prisma/deferred-writes';
import { PrismaService } from '../../prisma/prisma.service';

export interface StoredMessage {
  /** business: alguien del negocio respondió desde la app WhatsApp Business. */
  role: 'user' | 'assistant' | 'business';
  text: string;
  /** ISO. */
  at: string;
  /** wamid de Meta (mensajes del cliente y del negocio): para no procesar dos veces. */
  id?: string;
  /** Imagen del cliente: `ref` es como la nombra la IA y `id`, el archivo en Meta. */
  media?: { ref: string; id: string; mime: string };
}

export interface Conversation {
  accountId: string;
  waId: string;
  name: string | null;
  messages: StoredMessage[];
  lastInboundAt: Date;
  handoffUntil: Date | null;
}

/** Mensajes que se guardan por chat (el contexto de la IA). */
export const MAX_MESSAGES = 40;
/** Un mensaje muy largo se corta: es contexto, no un archivo. */
const MAX_TEXT = 2_000;
/** Chats que una instancia nueva carga de la base: los activos de los últimos días. */
const LOAD_DAYS = 7;
/** Chats sin mensajes del cliente por más tiempo se borran (datos personales). */
export const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Chats en memoria, escritos a la base de forma diferida (DeferredWrites: en la ventana del tick
 * o al apagarse la instancia), como la cuota y el registro de requests: con un mensaje cada
 * pocos minutos la base no dormiría nunca y se acabaría el mes de Neon.
 * Una instancia nueva carga de una vez los chats de los últimos días; un chat más viejo empieza
 * sin contexto. Con dos instancias a la vez cada una ve sus propios mensajes (Meta casi siempre
 * cae en la misma, y gana la última escritura).
 */
@Injectable()
export class WhatsappConversations implements OnModuleInit {
  private readonly logger = new Logger(WhatsappConversations.name);
  private readonly chats = new Map<string, Conversation>();
  private readonly dirty = new Set<string>();
  private loaded = false;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly deferred: DeferredWrites,
  ) {}

  onModuleInit(): void {
    this.deferred.register({
      name: 'whatsapp_conversations',
      pending: () => this.dirty.size,
      flush: () => this.flush(),
      refresh: () => this.prune(),
    });
  }

  async get(accountId: string, waId: string): Promise<Conversation> {
    if (!this.loaded) await this.load();
    const key = keyOf(accountId, waId);
    let chat = this.chats.get(key);
    if (!chat) {
      chat = { accountId, waId, name: null, messages: [], lastInboundAt: new Date(), handoffUntil: null };
      this.chats.set(key, chat);
    }
    return chat;
  }

  hasMessage(chat: Conversation, id: string): boolean {
    return chat.messages.some((m) => m.id === id);
  }

  /** La imagen del cliente con esa referencia (foto_…), si sigue en el historial. */
  mediaByRef(chat: Conversation, ref: string): StoredMessage['media'] | null {
    return chat.messages.find((m) => m.media?.ref === ref)?.media ?? null;
  }

  /** Mensaje del cliente. */
  addInbound(chat: Conversation, msg: Omit<StoredMessage, 'role'>, name?: string | null): void {
    chat.messages.push({ ...msg, role: 'user', text: clip(msg.text) });
    chat.lastInboundAt = new Date(msg.at);
    if (name) chat.name = name.slice(0, 120);
    this.trim(chat);
  }

  /** Respuesta (del bot o del negocio). `at`: posición en el historial (por defecto, al final). */
  addOutbound(chat: Conversation, msg: StoredMessage, at = chat.messages.length): void {
    chat.messages.splice(at, 0, { ...msg, text: clip(msg.text) });
    this.trim(chat);
  }

  startHandoff(chat: Conversation, minutes: number, now = Date.now()): void {
    const until = new Date(now + minutes * 60_000);
    if (!chat.handoffUntil || chat.handoffUntil < until) chat.handoffUntil = until;
    this.touch(chat);
  }

  inHandoff(chat: Conversation, now = Date.now()): boolean {
    return !!chat.handoffUntil && chat.handoffUntil.getTime() > now;
  }

  private trim(chat: Conversation): void {
    if (chat.messages.length > MAX_MESSAGES) chat.messages.splice(0, chat.messages.length - MAX_MESSAGES);
    this.touch(chat);
  }

  private touch(chat: Conversation): void {
    this.dirty.add(keyOf(chat.accountId, chat.waId));
  }

  private load(): Promise<void> {
    this.loading ??= (async () => {
      if (this.prisma.enabled) {
        const rows = await this.prisma.whatsappConversation.findMany({
          where: { lastInboundAt: { gte: new Date(Date.now() - LOAD_DAYS * DAY_MS) } },
        });
        for (const row of rows) {
          const key = keyOf(row.accountId, row.waId);
          // Lo que llegó mientras se cargaba manda.
          if (this.chats.has(key)) continue;
          this.chats.set(key, {
            accountId: row.accountId,
            waId: row.waId,
            name: row.name,
            messages: Array.isArray(row.messages) ? (row.messages as unknown as StoredMessage[]) : [],
            lastInboundAt: row.lastInboundAt,
            handoffUntil: row.handoffUntil,
          });
        }
      }
      this.loaded = true;
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async flush(): Promise<void> {
    if (!this.prisma.enabled) {
      this.dirty.clear();
      return;
    }
    const keys = [...this.dirty];
    this.dirty.clear();
    try {
      await this.prisma.$transaction(
        keys.flatMap((key) => {
          const chat = this.chats.get(key);
          if (!chat) return [];
          const data = {
            name: chat.name,
            messages: chat.messages as unknown as object[],
            lastInboundAt: chat.lastInboundAt,
            handoffUntil: chat.handoffUntil,
          };
          return [
            this.prisma.whatsappConversation.upsert({
              where: { accountId_waId: { accountId: chat.accountId, waId: chat.waId } },
              create: { accountId: chat.accountId, waId: chat.waId, ...data },
              update: data,
            }),
          ];
        }),
      );
    } catch (err) {
      for (const key of keys) this.dirty.add(key);
      throw err;
    }
  }

  /** En el tick: borra los chats vencidos (en la base y en memoria). */
  private async prune(now = Date.now()): Promise<void> {
    for (const [key, chat] of this.chats) {
      if (now - chat.lastInboundAt.getTime() > LOAD_DAYS * DAY_MS && !this.dirty.has(key)) this.chats.delete(key);
    }
    if (!this.prisma.enabled) return;
    const { count } = await this.prisma.whatsappConversation.deleteMany({
      where: { lastInboundAt: { lt: new Date(now - RETENTION_DAYS * DAY_MS) } },
    });
    if (count) this.logger.log(`Chats de WhatsApp borrados por antigüedad: ${count}`);
  }
}

function keyOf(accountId: string, waId: string): string {
  return `${accountId}:${waId}`;
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}
