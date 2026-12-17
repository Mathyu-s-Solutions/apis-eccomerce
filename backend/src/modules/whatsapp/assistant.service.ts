import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import type { BotAccount } from './accounts.store';
import { ConnectorClient } from './connector.client';
import { type Conversation, WhatsappConversations } from './conversations.store';
import type { MediaFile } from './graph.client';
import { LlmRegistry } from './llm/llm.registry';
import type { ChatImage, ChatTurn, Effort, ToolOutcome } from './llm/llm.types';
import { BOT_TOOL_NAMES, chatContext, HANDOFF_TOOL, LOOK_PHOTOS_TOOL, MAX_PHOTOS_PER_REPLY, SEND_PHOTOS_TOOL, systemPrompt } from './prompt';
import { MEDIA_REF } from './webhook.types';

/** Lo que se manda si la IA no pudo responder (error, se negó o se acabó el tiempo). */
export const FALLBACK_TEXT = 'Disculpa, ahora no puedo ayudarte con eso por aquí. Una persona del equipo te escribirá pronto 🙌';
const DEFAULT_EFFORT: Effort = 'low';

/** Imágenes del cliente que la IA ve por respuesta (las del turno que se responde). */
export const MAX_SEEN_IMAGES = 3;
/** Fotos que la IA puede mirar con ver_fotos por respuesta. */
const MAX_LOOKS = 12;

export interface AssistantReply {
  /** null: no se manda nada (o ya se mandaron fotos y basta). */
  text: string | null;
  handoff: boolean;
}

/** Lo que el bot hace en el chat mientras la IA responde (lo pone el servicio del webhook). */
export interface ReplyActions {
  /** Manda una foto (JPEG o PNG por URL) al cliente. false si no salió. */
  sendImage(link: string, caption: string | undefined): Promise<boolean>;
  /** Una imagen del cliente, por su referencia (foto_…). */
  media(ref: string): Promise<MediaFile | null>;
  /** Descarga una foto por URL para que la IA la mire; null si no es una imagen. */
  fetchImage(url: string): Promise<MediaFile | null>;
}

/** Arma y pide la respuesta de la IA para un chat: historial, herramientas y derivación. */
@Injectable()
export class WhatsappAssistant {
  private readonly logger = new Logger(WhatsappAssistant.name);

  constructor(
    private readonly llms: LlmRegistry,
    private readonly connector: ConnectorClient,
    private readonly conversations: WhatsappConversations,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
  ) {}

  async reply(account: BotAccount, chat: Conversation, deadline: number, actions?: ReplyActions): Promise<AssistantReply> {
    // Antes de cualquier await: el historial que se responde es el de este momento.
    const history = historyOf(chat);
    const pendingImages = actions ? imagesToSee(chat) : [];
    const provider = this.llms.get(account.aiProvider);
    const apiKey = account.aiApiKey ?? this.llms.platformKey(account.aiProvider);
    if (!provider || !apiKey) {
      // Mal configurado: no se responde nada (el negocio atiende desde su app).
      this.logger.error(`${account.businessName}: sin ${provider ? 'llave' : 'proveedor'} de IA para ${account.aiProvider}; el bot no responde.`);
      return { text: null, handoff: false };
    }

    let handoff = false;
    const handOff = (reason: string) => {
      handoff = true;
      this.conversations.startHandoff(chat, this.config.whatsapp.handoffMinutes);
      this.logger.log(`${account.businessName}: chat ${mask(chat.waId)} pasa al equipo (${reason}).`);
    };
    // La IA ve las imágenes que mandó el cliente desde la última respuesta.
    if (actions) {
      for (const { index, ref } of pendingImages) {
        const file = await actions.media(ref).catch(() => null);
        if (!file) continue;
        const turn = history[index];
        turn.images = [...(turn.images ?? []), { mime: file.mime, base64: file.data.toString('base64') }];
      }
    }

    const storeTools = (await this.connector.tools(account)).filter((t) => !BOT_TOOL_NAMES.has(t.name));
    // Las fotos que la IA puede mandar o mirar: solo las que trajo la tienda en esta respuesta (nunca una URL inventada).
    const knownUrls = new Set<string>();
    let photosSent = 0;
    let looks = 0;
    const runTool = async (name: string, input: unknown): Promise<ToolOutcome> => {
      if (name === HANDOFF_TOOL.name) {
        const motivo = typeof (input as { motivo?: unknown })?.motivo === 'string' ? (input as { motivo: string }).motivo.slice(0, 200) : 'sin motivo';
        handOff(motivo);
        return { content: 'Listo: una persona del equipo seguirá este chat. Avísale al cliente con un mensaje corto.' };
      }
      if (name === SEND_PHOTOS_TOOL.name && actions) {
        const fotos = photoList(input);
        if (!fotos.length) return { content: 'Pasa `fotos`: una lista de { url, texto }.', isError: true };
        const out: string[] = [];
        for (const foto of fotos) {
          if (!knownUrls.has(foto.url)) {
            out.push(`No mandé ${foto.url}: solo se pueden mandar fotos que devolvió una herramienta en esta respuesta (búscala otra vez).`);
          } else if (photosSent >= MAX_PHOTOS_PER_REPLY) {
            out.push(`No mandé ${foto.url}: ya van ${MAX_PHOTOS_PER_REPLY} fotos en esta respuesta.`);
          } else if (await actions.sendImage(foto.url, foto.texto)) {
            photosSent++;
            out.push(`Enviada: ${foto.texto ?? foto.url}`);
          } else {
            out.push(`No se pudo enviar ${foto.url}.`);
          }
        }
        return { content: out.join('\n') };
      }
      if (name === LOOK_PHOTOS_TOOL.name && actions) {
        const urls = [...new Set(stringList((input as { urls?: unknown })?.urls))].slice(0, 4);
        const allowed = urls.filter((u) => knownUrls.has(u)).slice(0, Math.max(0, MAX_LOOKS - looks));
        looks += allowed.length;
        const shown: string[] = [];
        const images: ChatImage[] = [];
        for (const url of allowed) {
          const file = await actions.fetchImage(url).catch(() => null);
          if (!file) continue;
          shown.push(url);
          images.push({ mime: file.mime, base64: file.data.toString('base64') });
        }
        if (!images.length) return { content: 'No pude mostrarte esas fotos: solo sirven las que devolvió una herramienta en esta respuesta.', isError: true };
        const missing = urls.length - shown.length;
        return { content: `Estas son las fotos, en este orden: ${shown.join(' , ')}${missing ? ` (${missing} no se pudieron mostrar)` : ''}.`, images };
      }
      const resolved = actions ? await withMedia(input, chat, this.conversations, actions) : input;
      const out = await this.connector.call(account, name, resolved, { waId: chat.waId, name: chat.name, phoneNumberId: account.phoneNumberId });
      for (const url of urlsIn(out.content)) knownUrls.add(url);
      return out;
    };
    const tools = actions ? [...storeTools, SEND_PHOTOS_TOOL, LOOK_PHOTOS_TOOL, HANDOFF_TOOL] : [...storeTools, HANDOFF_TOOL];

    const model = account.aiModel ?? provider.defaultModel;
    const started = Date.now();
    try {
      const res = await provider.reply({
        model,
        apiKey,
        effort: account.aiEffort ?? DEFAULT_EFFORT,
        system: systemPrompt(account),
        context: chatContext(chat.waId, chat.name),
        history,
        tools,
        runTool,
        deadline,
      });
      const u = res.usage;
      this.logger.log(
        `${account.businessName}: respuesta ${res.text ? 'ok' : res.refused ? 'negada' : res.timedOut ? 'sin tiempo' : 'vacía'} con ${res.model} en ${Date.now() - started} ms, ` +
          `${res.toolCalls} herramientas, ${pendingImages.length ? `${pendingImages.length} imágenes vistas, ` : ''}${photosSent ? `${photosSent} fotos enviadas, ` : ''}tokens in ${u.inputTokens} (caché ${u.cacheReadTokens} leídos, ${u.cacheWriteTokens} escritos) out ${u.outputTokens}`,
      );
      if (res.text) return { text: res.text, handoff };
      // Las fotos ya dijeron lo suyo.
      if (photosSent) return { text: null, handoff };
      if (handoff) return { text: 'Te paso con una persona del equipo; te escribirá pronto 🙌', handoff };
      handOff(res.refused ? 'la IA se negó' : res.timedOut ? 'se acabó el tiempo' : 'respuesta vacía');
      return { text: FALLBACK_TEXT, handoff: true };
    } catch (err) {
      this.logger.error(`${account.businessName}: la IA falló (${model}): ${err instanceof Error ? err.message : String(err)}`);
      handOff('error de la IA');
      return { text: FALLBACK_TEXT, handoff: true };
    }
  }
}

/** El historial para la IA: lo del negocio (desde su app) cuenta como respuesta de la tienda. */
export function historyOf(chat: Conversation): ChatTurn[] {
  return chat.messages.map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.text }));
}

/**
 * Las imágenes del cliente que la IA ve en esta respuesta: las de sus mensajes desde la última respuesta (de la IA o
 * del equipo), las más nuevas. Las de antes no se vuelven a mandar: cuestan tokens y la IA ya las respondió.
 */
export function imagesToSee(chat: Conversation): Array<{ index: number; ref: string }> {
  const out: Array<{ index: number; ref: string }> = [];
  for (let i = chat.messages.length - 1; i >= 0 && out.length < MAX_SEEN_IMAGES; i--) {
    const m = chat.messages[i];
    if (m.role !== 'user') break;
    if (m.media) out.unshift({ index: i, ref: m.media.ref });
  }
  return out;
}

/**
 * Cambia cada referencia de imagen del chat (foto_…) que la IA puso en la entrada de una herramienta por la imagen:
 * { mime_type, base64 }. Así la tienda recibe, por ejemplo, la captura de un pago. Si no se puede descargar queda el
 * texto, y la tienda dice que la manden otra vez.
 */
export async function withMedia(input: unknown, chat: Conversation, conversations: WhatsappConversations, actions: ReplyActions): Promise<unknown> {
  if (typeof input === 'string') {
    if (!MEDIA_REF.test(input) || !conversations.mediaByRef(chat, input)) return input;
    const file = await actions.media(input).catch(() => null);
    return file ? { mime_type: file.mime, base64: file.data.toString('base64') } : input;
  }
  if (Array.isArray(input)) return Promise.all(input.map((v) => withMedia(v, chat, conversations, actions)));
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) out[k] = await withMedia(v, chat, conversations, actions);
    return out;
  }
  return input;
}

/** Las URL de un resultado de herramienta (JSON o texto). */
export function urlsIn(text: string): string[] {
  return [...text.matchAll(/https:\/\/[^\s"'<>\\]+/g)].map((m) => m[0].replace(/[).,;]+$/, ''));
}

function photoList(input: unknown): Array<{ url: string; texto?: string }> {
  const fotos = (input as { fotos?: unknown })?.fotos;
  if (!Array.isArray(fotos)) return [];
  return fotos
    .map((f: unknown) => {
      const o = (f ?? {}) as { url?: unknown; texto?: unknown };
      return typeof o.url === 'string' ? { url: o.url.trim(), texto: typeof o.texto === 'string' && o.texto.trim() ? o.texto.trim().slice(0, 200) : undefined } : null;
    })
    .filter((f): f is { url: string; texto: string | undefined } => !!f)
    .slice(0, MAX_PHOTOS_PER_REPLY * 2);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()) : [];
}

/** El número a medias en los logs. */
export function mask(waId: string): string {
  return waId.length > 4 ? `…${waId.slice(-4)}` : waId;
}
