import { Module } from '@nestjs/common';
import { SecretBox } from '../../common/crypto/secret-box';
import { WhatsappAccounts } from './accounts.store';
import { WhatsappAssistant } from './assistant.service';
import { ConnectorClient } from './connector.client';
import { WhatsappConversations } from './conversations.store';
import { GraphClient } from './graph.client';
import { AnthropicProvider } from './llm/anthropic.provider';
import { LlmRegistry } from './llm/llm.registry';
import { OpenAiProvider } from './llm/openai.provider';
import { WhatsappPortalController, WhatsappWebhookController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';

/**
 * Bot de WhatsApp con IA para las tiendas (Cloud API, en coexistencia con la app WhatsApp
 * Business). Responde con la IA que elija cada cliente y consulta su tienda por su conector.
 */
@Module({
  controllers: [WhatsappWebhookController, WhatsappPortalController],
  providers: [
    WhatsappService,
    WhatsappAssistant,
    WhatsappAccounts,
    WhatsappConversations,
    GraphClient,
    ConnectorClient,
    LlmRegistry,
    AnthropicProvider,
    OpenAiProvider,
    SecretBox,
  ],
})
export class WhatsappModule {}
