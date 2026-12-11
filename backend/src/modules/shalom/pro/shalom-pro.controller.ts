import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpStatus, Inject, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiProduces, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import { API_KEY_STORE, type ApiKeyRecord, type ApiKeyStore } from '../../../auth/api-key.store';
import { Cost } from '../../../auth/cost.decorator';
import { CurrentKey } from '../../../auth/current-key.decorator';
import { ForProduct } from '../../../auth/product.decorator';
import { RawQuerySchema, type RawQueryDto, withRaw } from '../../../common/courier/raw-query';
import { ZodValidationPipe } from '../../../common/zod/zod-validation.pipe';
import {
  DEFAULT_PRO_ACCOUNT,
  PRO_ACCOUNT_REF,
  PRO_ACCOUNT_REF_HINT,
  SECURE_COLLECTION,
  SHALOM_DECLARATIONS,
  SHALOM_PACKAGES,
  ShalomProAccountSchema,
  type ShalomProAccountDto,
  ShalomShipmentSchema,
  type ShalomShipmentDto,
  ShalomShipmentQuoteSchema,
  type ShalomShipmentQuoteDto,
} from '../dto/shalom-pro.dto';
import { PRO_ACCOUNTS_BLOCK, PRO_ACCOUNTS_LIMIT, PRO_SWITCH_DAYS, proAccountsLimit, proAccountsPerWindow, ShalomProService } from './shalom-pro.service';

const SHIPMENT_EXAMPLE = {
  origin: '220',
  destination: '7',
  air: false,
  package: 'xs',
  quantity: 1,
  payer: 'sender',
  recipient: { document: '12345678', name: 'MARIA', paternalSurname: 'PEREZ', maternalSurname: 'GOMEZ', phone: '987654321' },
  declaration: 'clothes',
};

/** La cuenta de Shalom Pro es del cliente del portal: hace falta una key con dueño. */
function ownerOf(key: ApiKeyRecord | undefined): string {
  if (!key?.userId) throw new ForbiddenException('Las guías de Shalom se crean con la cuenta de Shalom Pro de tu cuenta: usa una API key creada en tu panel.');
  return key.userId;
}

function accountOf(raw: string): string {
  if (!PRO_ACCOUNT_REF.test(raw)) throw new BadRequestException(PRO_ACCOUNT_REF_HINT);
  return raw;
}

const ACCOUNT_BODY = { schema: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string', example: 'ventas@mitienda.pe' }, password: { type: 'string', example: '••••••••' } } } };

const DOCUMENT_ACCOUNT =
  'Se pide con la cuenta de Shalom Pro con la que se creó la guía, así que `account` es opcional. ' +
  'Si lo mandas, se pide con esa cuenta (una de las tuyas): sirve para las guías que creaste reconectando la cuenta con otro correo antes de cada una.';
const DOCUMENT_ACCOUNT_QUERY = { name: 'account', required: false, description: 'Identificador de la cuenta (el de PUT /pro/accounts/{account}).', example: 'tienda-2' };

const SECURE_COLLECTION_DESCRIPTION =
  'Consulta Shalom Pro en vivo. `status`: `approved`, `pending` (Shalom lo valida en unas 48 h hábiles), `denied` o `not_registered` (null si Shalom no lo informa). ' +
  '`enabled` es lo que responde Shalom Pro al activar el Cobro Seguro en "Envía ya" y `message`, su motivo si no se puede. ' +
  `Se activa una vez en ${SECURE_COLLECTION.activateUrl}: cuenta BCP o BBVA a nombre del titular (de ahorros si es persona, corriente si es empresa). ` +
  'Con la cuenta aprobada, manda `collectAmount` en POST /shipments.';

function oseIdOf(raw: string): string {
  if (!/^\d{1,12}$/.test(raw)) throw new BadRequestException('oseId: el id interno de la guía (el oseId que devolvió POST /v1/shalom/shipments).');
  return raw;
}

/**
 * Guías de Shalom con la cuenta de Shalom Pro (pro.shalom.pe) del cliente: la
 * guía queda a su nombre, como si la registrara en el portal de Shalom.
 */
@ApiTags('shalom · guías')
@ApiSecurity('api-key')
@ForProduct('shalom')
@Controller('shalom')
export class ShalomProController {
  constructor(
    private readonly pro: ShalomProService,
    @Inject(API_KEY_STORE) private readonly keys: ApiKeyStore,
  ) {}

  /** Cuentas que admite su plan, con la key releída (estas rutas igual usan la base). */
  private async accountsLimit(key: ApiKeyRecord): Promise<number> {
    return proAccountsLimit(await this.keys.refreshRecord(key));
  }

  @Put('pro/account')
  @Cost(0)
  // Cada conexión resuelve un captcha y prueba la contraseña en Shalom.
  @Throttle({ key: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Conecta tu cuenta de Shalom Pro (para crear guías)',
    description:
      'Correo y contraseña de pro.shalom.pe. Se prueban en Shalom y se guardan cifrados; la contraseña nunca se devuelve. ' +
      'Las guías salen a nombre del titular de esa cuenta (remitente). Si cambias la contraseña en Shalom, vuelve a llamar a este endpoint. ' +
      `Cambiarla por otra cuenta tiene un tope: con 1 cuenta en el plan, hasta ${proAccountsPerWindow(PRO_ACCOUNTS_LIMIT.base)} cuentas distintas en ${PRO_SWITCH_DAYS} días. ` +
      'Para varios negocios, cada uno con su cuenta, usa PUT /pro/accounts/{account} (planes Plataforma y Empresarial).',
  })
  @ApiBody(ACCOUNT_BODY)
  async connect(@CurrentKey() key: ApiKeyRecord, @Body(new ZodValidationPipe(ShalomProAccountSchema)) dto: ShalomProAccountDto) {
    return this.pro.connect(ownerOf(key), dto, DEFAULT_PRO_ACCOUNT, await this.accountsLimit(key));
  }

  @Get('pro/account')
  @Cost(0)
  @ApiOperation({ summary: 'Cuenta de Shalom Pro conectada (sin la contraseña)' })
  account(@CurrentKey() key: ApiKeyRecord) {
    return this.pro.account(ownerOf(key));
  }

  @Delete('pro/account')
  @HttpCode(HttpStatus.OK)
  @Cost(0)
  @ApiOperation({ summary: 'Desconecta tu cuenta de Shalom Pro y borra sus credenciales' })
  async disconnect(@CurrentKey() key: ApiKeyRecord) {
    await this.pro.disconnect(ownerOf(key));
    return { disconnected: true };
  }

  // ─── Varias cuentas (planes Plataforma y Empresarial) ───────────────────────

  @Get('pro/accounts')
  @Cost(0)
  @ApiOperation({ summary: 'Cuentas de Shalom Pro conectadas (sin las contraseñas)' })
  accounts(@CurrentKey() key: ApiKeyRecord) {
    return this.pro.accounts(ownerOf(key));
  }

  @Put('pro/accounts/:account')
  @Cost(0)
  @Throttle({ key: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Conecta una cuenta de Shalom Pro con un identificador (una por negocio)',
    description:
      `\`account\` es el identificador que eliges (p. ej. el id del negocio en tu plataforma; letras, números, "_", "." o "-"). Luego lo mandas en \`account\` de POST /shipments. ` +
      `Con el plan Plataforma puedes conectar hasta ${PRO_ACCOUNTS_LIMIT.plataforma} cuentas, y sumar bloques de ${PRO_ACCOUNTS_BLOCK.size} por S/${PRO_ACCOUNTS_BLOCK.pricedPen} al mes hasta ${PRO_ACCOUNTS_BLOCK.max}; ` +
      `con Empresarial, hasta ${PRO_ACCOUNTS_LIMIT.empresarial}; con los demás planes, ${PRO_ACCOUNTS_LIMIT.base}. ` +
      'Volver a llamarlo con el mismo identificador reemplaza esa cuenta. `default` es la de PUT /pro/account. ' +
      `En ${PRO_SWITCH_DAYS} días puedes conectar hasta un 25% más de cuentas distintas que las de tu plan (mínimo 1 más), contando las que reemplazas.`,
  })
  @ApiBody(ACCOUNT_BODY)
  async connectNamed(
    @CurrentKey() key: ApiKeyRecord,
    @Param('account') account: string,
    @Body(new ZodValidationPipe(ShalomProAccountSchema)) dto: ShalomProAccountDto,
  ) {
    return this.pro.connect(ownerOf(key), dto, accountOf(account), await this.accountsLimit(key));
  }

  @Get('pro/accounts/:account')
  @Cost(0)
  @ApiOperation({ summary: 'Una cuenta de Shalom Pro conectada, por su identificador' })
  accountNamed(@CurrentKey() key: ApiKeyRecord, @Param('account') account: string) {
    return this.pro.account(ownerOf(key), accountOf(account));
  }

  @Delete('pro/accounts/:account')
  @HttpCode(HttpStatus.OK)
  @Cost(0)
  @ApiOperation({ summary: 'Desconecta una cuenta de Shalom Pro y borra sus credenciales' })
  async disconnectNamed(@CurrentKey() key: ApiKeyRecord, @Param('account') account: string) {
    const ref = accountOf(account);
    await this.pro.disconnect(ownerOf(key), ref);
    return { account: ref, disconnected: true };
  }

  // ─── Cobro Seguro ──────────────────────────────────────────────────────────

  @Get('pro/account/secure-collection')
  @Cost(0)
  // Consulta Shalom Pro en vivo con la sesión de la cuenta.
  @Throttle({ key: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Si tu cuenta de Shalom Pro puede crear guías con Cobro Seguro', description: SECURE_COLLECTION_DESCRIPTION })
  secureCollection(@CurrentKey() key: ApiKeyRecord) {
    return this.pro.secureCollection(ownerOf(key));
  }

  @Get('pro/accounts/:account/secure-collection')
  @Cost(0)
  @Throttle({ key: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Si una cuenta de Shalom Pro puede crear guías con Cobro Seguro', description: SECURE_COLLECTION_DESCRIPTION })
  secureCollectionNamed(@CurrentKey() key: ApiKeyRecord, @Param('account') account: string) {
    return this.pro.secureCollection(ownerOf(key), accountOf(account));
  }

  @Post('shipments')
  @HttpCode(HttpStatus.CREATED)
  @Cost(1)
  @Throttle({ key: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Crea una guía de Shalom con tu cuenta de Shalom Pro',
    description:
      'Registra el envío como el formulario "Envía ya" de pro.shalom.pe: el remitente es el titular de tu cuenta y el pago es en la agencia ' +
      '(`payer: "sender"`, al dejar el paquete) o al recoger (`payer: "recipient"`). `origin` y `destination` son el `code` de GET /agencies; ' +
      `\`package\`: ${SHALOM_PACKAGES.join(', ')} (\`custom\` = otra medida, para lo que pesa más de 10 kg o no entra en el Paquete L: \`weightKg\` (hasta 500) y las medidas en cm, hasta 150 por lado: \`lengthCm\`, \`widthCm\`, \`heightCm\`; cotízalo antes con POST /shipments/quote). ` +
      'Algunas agencias solo reciben hasta cierto tamaño o peso: míralo en `receiveLimit` de GET /agencies. ' +
      'Si Shalom ya tiene al destinatario por su documento, usa los datos que tiene registrados. `securityCode` (4 dígitos) es la clave para recoger: si no la mandas se genera una. ' +
      `\`declaration\` es la declaración jurada ("Usted declara enviar"): ${Object.keys(SHALOM_DECLARATIONS).join(', ')}. ` +
      'Shalom Pro la exige cuando el remitente y el destinatario son personas naturales (sin ella responde 400); si uno de los dos tiene RUC no se manda y la respuesta trae `declaration: null`. ' +
      'No necesita guías de remisión: `referralGuides` es opcional. ' +
      'Con varias cuentas conectadas (planes Plataforma y Empresarial), `account` dice con cuál se crea. ' +
      `\`collectAmount\` (soles, hasta ${SECURE_COLLECTION.maxPen}) activa el Cobro Seguro de Shalom: el destinatario paga ese monto por el producto al recoger y Shalom se lo deposita al titular de la cuenta ` +
      `en 48 h hábiles, con ${SECURE_COLLECTION.commissionRate * 100}% de comisión. Solo 1 paquete (\`quantity: 1\`) hasta el Paquete L, y la cuenta debe tenerlo aprobado ` +
      '(GET /pro/account/secure-collection); si no, responde 400 sin registrar nada. ' +
      'Devuelve `orderNumber` + `orderCode` (sirven para POST /track sin gastar captcha), `oseId`, el precio y las rutas del rótulo y del ticket en PDF.',
  })
  @ApiQuery({ name: 'raw', required: false, enum: ['1', '0'], description: 'Incluye la respuesta cruda de Shalom Pro.' })
  @ApiBody({ schema: { type: 'object', required: ['origin', 'destination', 'package', 'recipient'], example: SHIPMENT_EXAMPLE } })
  async create(
    @CurrentKey() key: ApiKeyRecord,
    @Body(new ZodValidationPipe(ShalomShipmentSchema)) dto: ShalomShipmentDto,
    @Query(new ZodValidationPipe(RawQuerySchema)) query: RawQueryDto,
  ) {
    return withRaw(await this.pro.createShipment(ownerOf(key), dto, await this.accountsLimit(key)), query.raw);
  }

  @Post('shipments/quote')
  @HttpCode(HttpStatus.OK)
  @Cost(1)
  @Throttle({ key: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Cotiza una guía con tu cuenta de Shalom Pro, sin crearla (también "otra medida")',
    description:
      'Calcula el flete como el formulario "Envía ya" de pro.shalom.pe, con los mismos campos de POST /shipments para la ruta y el bulto: ' +
      '`origin`, `destination`, `air`, `package` y, con `package: "custom"` (otra medida), `weightKg` (hasta 500 kg) y las medidas en cm, hasta 150 por lado (`lengthCm`, `widthCm`, `heightCm`). ' +
      'Con varias cuentas conectadas, `account` dice con cuál. Devuelve `price`: el flete de un bulto, en soles. ' +
      'Es la cotización que funciona hoy: POST /quote (sin cuenta de Shalom Pro) depende de un reCAPTCHA de la web de Shalom y puede responder 503.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['origin', 'destination', 'package'],
      example: { origin: '220', destination: '7', package: 'custom', weightKg: 22, lengthCm: 60, widthCm: 40, heightCm: 35 },
    },
  })
  async quote(@CurrentKey() key: ApiKeyRecord, @Body(new ZodValidationPipe(ShalomShipmentQuoteSchema)) dto: ShalomShipmentQuoteDto) {
    return this.pro.quoteShipment(ownerOf(key), dto, await this.accountsLimit(key));
  }

  @Get('shipments/:oseId/label')
  @Cost(0)
  @ApiProduces('application/pdf')
  @ApiOperation({ summary: 'Rótulo en PDF de una guía de tu cuenta (para pegar en la caja)', description: DOCUMENT_ACCOUNT })
  @ApiQuery(DOCUMENT_ACCOUNT_QUERY)
  async label(@CurrentKey() key: ApiKeyRecord, @Param('oseId') oseId: string, @Query('account') account: string | undefined, @Res() res: FastifyReply) {
    const id = oseIdOf(oseId);
    const file = await this.pro.document(ownerOf(key), id, 'label', account ? accountOf(account) : undefined);
    return res.header('content-type', file.contentType).header('content-disposition', `inline; filename="rotulo-${id}.pdf"`).header('cache-control', 'private, no-store').send(file.data);
  }

  @Get('shipments/:oseId/ticket')
  @Cost(0)
  @ApiProduces('application/pdf')
  @ApiOperation({ summary: 'Ticket en PDF de una guía de tu cuenta (comprobante del envío)', description: DOCUMENT_ACCOUNT })
  @ApiQuery(DOCUMENT_ACCOUNT_QUERY)
  async ticket(@CurrentKey() key: ApiKeyRecord, @Param('oseId') oseId: string, @Query('account') account: string | undefined, @Res() res: FastifyReply) {
    const id = oseIdOf(oseId);
    const file = await this.pro.document(ownerOf(key), id, 'ticket', account ? accountOf(account) : undefined);
    return res.header('content-type', file.contentType).header('content-disposition', `inline; filename="ticket-${id}.pdf"`).header('cache-control', 'private, no-store').send(file.data);
  }
}
