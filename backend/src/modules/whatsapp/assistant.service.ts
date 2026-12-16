import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import type { BotAccount } from './accounts.store';
import { ConnectorClient } from './connector.client';
import { type Conversation, WhatsappConversations } from './conversations.store';
import { LlmRegistry } from './llm/llm.registry';
import type { ChatTurn, Effort, ToolOutcome } from './llm/llm.types';
import { chatContext, HANDOFF_TOOL, systemPrompt } from './prompt';

/** Lo que se manda si la IA no pudo responder (error, se negó o se acabó el tiempo). */
export const FALLBACK_TEXT = 'Disculpa, ahora no puedo ayudarte con eso por aquí. Una persona del equipo te escribirá pronto 🙌';
const DEFAULT_EFFORT: Effort = 'low';

export interface AssistantReply {
  /** null: no se manda nada. */
  text: string | null;
  handoff: boolean;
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

  async reply(account: BotAccount, chat: Conversation, deadline: number): Promise<AssistantReply> {
    // Antes de cualquier await: el historial que se responde es el de este momento.
    const history = historyOf(chat);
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
    const storeTools = (await this.connector.tools(account)).filter((t) => t.name !== HANDOFF_TOOL.name);
    const runTool = async (name: string, input: unknown): Promise<ToolOutcome> => {
      if (name === HANDOFF_TOOL.name) {
        const motivo = typeof (input as { motivo?: unknown })?.motivo === 'string' ? (input as { motivo: string }).motivo.slice(0, 200) : 'sin motivo';
        handOff(motivo);
        return { content: 'Listo: una persona del equipo seguirá este chat. Avísale al cliente con un mensaje corto.' };
      }
      return this.connector.call(account, name, input, { waId: chat.waId, name: chat.name, phoneNumberId: account.phoneNumberId });
    };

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
        tools: [...storeTools, HANDOFF_TOOL],
        runTool,
        deadline,
      });
      const u = res.usage;
      this.logger.log(
        `${account.businessName}: respuesta ${res.text ? 'ok' : res.refused ? 'negada' : res.timedOut ? 'sin tiempo' : 'vacía'} con ${res.model} en ${Date.now() - started} ms, ` +
          `${res.toolCalls} herramientas, tokens in ${u.inputTokens} (caché ${u.cacheReadTokens} leídos, ${u.cacheWriteTokens} escritos) out ${u.outputTokens}`,
      );
      if (res.text) return { text: res.text, handoff };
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

/** El número a medias en los logs. */
export function mask(waId: string): string {
  return waId.length > 4 ? `…${waId.slice(-4)}` : waId;
}
