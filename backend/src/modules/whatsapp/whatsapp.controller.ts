import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
  Put,
  Query,
  type RawBodyRequest,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { PortalGuard, PortalUser } from '../../auth/portal.guard';
import { Public } from '../../auth/public.decorator';
import { ZodValidationPipe } from '../../common/zod/zod-validation.pipe';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { type AccountInput, AccountInputSchema, WhatsappAccounts } from './accounts.store';
import { verifyMetaSignature } from './signature';
import { WhatsappService } from './whatsapp.service';

/** El webhook de la app de Meta (uno solo para todos los números conectados). */
@ApiExcludeController()
@Public()
@Controller('whatsapp/webhook')
export class WhatsappWebhookController {
  constructor(
    private readonly whatsapp: WhatsappService,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
  ) {}

  /**
   * Verificación al registrar la URL en Meta: devuelve `hub.challenge` si el token coincide.
   * Fastify manda un string como text/plain (sin @Header: rompería la respuesta de error en JSON).
   */
  @Get()
  verify(@Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string): string {
    const expected = this.config.whatsapp.verifyToken;
    if (!expected) throw new NotFoundException();
    if (mode !== 'subscribe' || token !== expected || !challenge) throw new ForbiddenException();
    return challenge;
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  async receive(@Req() req: RawBodyRequest<FastifyRequest>, @Headers('x-hub-signature-256') signature?: string) {
    const secret = this.config.whatsapp.appSecret;
    if (!secret) throw new NotFoundException();
    if (!verifyMetaSignature(req.rawBody, signature, secret)) throw new UnauthorizedException();
    await this.whatsapp.handle(req.body);
    return { ok: true };
  }
}

/** Alta y configuración de números desde el portal (y luego desde Embedded Signup). */
@ApiExcludeController()
@Public()
@UseGuards(PortalGuard)
@Controller('internal/portal/whatsapp')
export class WhatsappPortalController {
  constructor(private readonly accounts: WhatsappAccounts) {}

  @Get('accounts')
  async list(@PortalUser() userId: string) {
    return { accounts: await this.accounts.list(userId) };
  }

  @Put('accounts')
  async upsert(@PortalUser() userId: string, @Body(new ZodValidationPipe(AccountInputSchema)) input: AccountInput) {
    return { account: await this.accounts.upsert(userId, input) };
  }
}
