import { BadRequestException, ConflictException, Injectable, Logger, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { SecretBox } from '../../common/crypto/secret-box';
import { DeferredWrites } from '../../prisma/deferred-writes';
import { PrismaService } from '../../prisma/prisma.service';
import { checkWebhookUrl } from '../webhooks/url-guard';
import { AI_PROVIDERS, type AiProviderName, EFFORTS, type Effort } from './llm/llm.types';

/** Un número conectado, con los secretos ya descifrados (solo en memoria). */
export interface BotAccount {
  id: string;
  userId: string;
  phoneNumberId: string;
  wabaId: string;
  displayPhone: string | null;
  businessName: string;
  accessToken: string;
  connectorUrl: string | null;
  connectorKey: string | null;
  aiProvider: AiProviderName;
  aiModel: string | null;
  aiEffort: Effort | null;
  aiApiKey: string | null;
  instructions: string | null;
  botEnabled: boolean;
}

/** Alta o cambio de un número (portal / Embedded Signup). Los secretos omitidos se conservan. */
export const AccountInputSchema = z
  .object({
    phoneNumberId: z.string().regex(/^\d{5,25}$/),
    wabaId: z.string().regex(/^\d{5,25}$/),
    displayPhone: z.string().max(30).optional(),
    businessName: z.string().trim().min(1).max(80),
    accessToken: z.string().min(20).optional(),
    connectorUrl: z.string().url().nullable().optional(),
    connectorKey: z.string().min(16).nullable().optional(),
    aiProvider: z.enum(AI_PROVIDERS).optional(),
    aiModel: z.string().regex(/^[\w.:-]{2,80}$/).nullable().optional(),
    aiEffort: z.enum(EFFORTS).nullable().optional(),
    aiApiKey: z.string().min(16).nullable().optional(),
    instructions: z.string().max(6000).nullable().optional(),
    botEnabled: z.boolean().optional(),
  })
  .strict();
export type AccountInput = z.infer<typeof AccountInputSchema>;

/** Un número buscado y no encontrado vuelve a buscarse en la base a lo más cada tanto. */
const MISS_RELOAD_MS = 5 * 60_000;

/**
 * Números conectados. Se leen todos de una vez (pocas filas) y quedan en memoria: un webhook no
 * despierta Neon salvo en una instancia recién levantada o con un número nuevo. Se releen en el
 * tick (la base ya está despierta).
 */
@Injectable()
export class WhatsappAccounts implements OnModuleInit {
  private readonly logger = new Logger(WhatsappAccounts.name);
  private byPhone = new Map<string, BotAccount>();
  private loadedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBox,
    private readonly deferred: DeferredWrites,
  ) {}

  onModuleInit(): void {
    this.deferred.register({
      name: 'whatsapp_accounts',
      pending: () => 0,
      flush: async () => {},
      // Solo si ya se cargaron: una instancia que nunca atendió WhatsApp no los necesita.
      refresh: async () => {
        if (this.loadedAt) await this.reload();
      },
    });
  }

  async byPhoneNumberId(phoneNumberId: string): Promise<BotAccount | null> {
    if (!this.loadedAt) await this.reload();
    const hit = this.byPhone.get(phoneNumberId);
    if (hit || Date.now() - this.loadedAt < MISS_RELOAD_MS) return hit ?? null;
    await this.reload();
    return this.byPhone.get(phoneNumberId) ?? null;
  }

  async list(userId: string) {
    if (!this.prisma.enabled) return [];
    const rows = await this.prisma.whatsappAccount.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => view(r));
  }

  async upsert(userId: string, input: AccountInput) {
    if (!this.prisma.enabled) throw new ServiceUnavailableException('Sin base de datos.');
    if (input.connectorUrl) checkWebhookUrl(input.connectorUrl);
    const existing = await this.prisma.whatsappAccount.findUnique({ where: { phoneNumberId: input.phoneNumberId } });
    if (existing && existing.userId !== userId) {
      // Un número pertenece a un solo cliente.
      throw new ConflictException('Ese número ya está conectado en otra cuenta.');
    }
    if (!existing && !input.accessToken) throw new BadRequestException('Falta el token de acceso de Meta.');
    const seal = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : this.secrets.seal(v));
    const data = {
      wabaId: input.wabaId,
      displayPhone: input.displayPhone,
      businessName: input.businessName,
      accessToken: input.accessToken ? this.secrets.seal(input.accessToken) : undefined,
      connectorUrl: input.connectorUrl,
      connectorKey: seal(input.connectorKey),
      aiProvider: input.aiProvider,
      aiModel: input.aiModel,
      aiEffort: input.aiEffort,
      aiApiKey: seal(input.aiApiKey),
      instructions: input.instructions,
      botEnabled: input.botEnabled,
    };
    const row = existing
      ? await this.prisma.whatsappAccount.update({ where: { id: existing.id }, data })
      : await this.prisma.whatsappAccount.create({
          data: { ...data, userId, phoneNumberId: input.phoneNumberId, accessToken: data.accessToken as string },
        });
    await this.reload();
    return view(row);
  }

  private reload(): Promise<void> {
    this.loading ??= (async () => {
      if (!this.prisma.enabled) {
        this.loadedAt = Date.now();
        return;
      }
      const rows = await this.prisma.whatsappAccount.findMany();
      const next = new Map<string, BotAccount>();
      for (const row of rows) {
        try {
          next.set(row.phoneNumberId, this.open(row));
        } catch (err) {
          this.logger.error(`No se pudo descifrar el número ${row.phoneNumberId}: ${String(err)}`);
        }
      }
      this.byPhone = next;
      this.loadedAt = Date.now();
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private open(row: AccountRow): BotAccount {
    const open = (v: string | null) => (v ? this.secrets.open(v) : null);
    return {
      id: row.id,
      userId: row.userId,
      phoneNumberId: row.phoneNumberId,
      wabaId: row.wabaId,
      displayPhone: row.displayPhone,
      businessName: row.businessName,
      accessToken: this.secrets.open(row.accessToken),
      connectorUrl: row.connectorUrl,
      connectorKey: open(row.connectorKey),
      aiProvider: (AI_PROVIDERS as readonly string[]).includes(row.aiProvider) ? (row.aiProvider as AiProviderName) : 'openai',
      aiModel: row.aiModel,
      aiEffort: (EFFORTS as readonly string[]).includes(row.aiEffort ?? '') ? (row.aiEffort as Effort) : null,
      aiApiKey: open(row.aiApiKey),
      instructions: row.instructions,
      botEnabled: row.botEnabled,
    };
  }
}

interface AccountRow {
  id: string;
  userId: string;
  phoneNumberId: string;
  wabaId: string;
  displayPhone: string | null;
  businessName: string;
  accessToken: string;
  connectorUrl: string | null;
  connectorKey: string | null;
  aiProvider: string;
  aiModel: string | null;
  aiEffort: string | null;
  aiApiKey: string | null;
  instructions: string | null;
  botEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Lo que ve el portal: nunca los secretos, solo si están puestos. */
function view(row: AccountRow) {
  return {
    phoneNumberId: row.phoneNumberId,
    wabaId: row.wabaId,
    displayPhone: row.displayPhone,
    businessName: row.businessName,
    connectorUrl: row.connectorUrl,
    hasConnectorKey: !!row.connectorKey,
    aiProvider: row.aiProvider,
    aiModel: row.aiModel,
    aiEffort: row.aiEffort,
    hasOwnAiKey: !!row.aiApiKey,
    instructions: row.instructions,
    botEnabled: row.botEnabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
