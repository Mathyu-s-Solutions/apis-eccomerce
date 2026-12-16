import { Inject, Injectable } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../../config/configuration';
import { AnthropicProvider } from './anthropic.provider';
import type { AiProviderName, LlmProvider } from './llm.types';
import { OpenAiProvider } from './openai.provider';

/**
 * Proveedores de IA disponibles: Anthropic y OpenAI. Google se suma cuando un cliente lo elija:
 * el número guarda `ai_provider`, y sin proveedor el bot no responde (avisa en el log).
 */
@Injectable()
export class LlmRegistry {
  private readonly providers: Partial<Record<AiProviderName, LlmProvider>>;

  constructor(
    anthropic: AnthropicProvider,
    openai: OpenAiProvider,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
  ) {
    this.providers = { anthropic, openai };
  }

  get(name: string): LlmProvider | null {
    return this.providers[name as AiProviderName] ?? null;
  }

  /** La llave de la plataforma para ese proveedor (si el número no trae la suya). */
  platformKey(name: string): string | undefined {
    if (name === 'anthropic') return this.config.whatsapp.anthropicApiKey;
    if (name === 'openai') return this.config.whatsapp.openaiApiKey;
    return undefined;
  }
}
