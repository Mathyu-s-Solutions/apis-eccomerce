import { randomInt } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, type ShalomProAccount } from '../../../../generated/prisma';
import type { ApiKeyRecord } from '../../../auth/api-key.store';
import { quotaScope } from '../../../auth/plan-quota';
import { TtlCache } from '../../../common/cache/ttl-cache';
import { SecretBox } from '../../../common/crypto/secret-box';
import { UpstreamError } from '../../../common/errors/upstream.error';
import { DeferredWrites, inTickWindow } from '../../../prisma/deferred-writes';
import { PrismaService } from '../../../prisma/prisma.service';
import { ShalomTrackingAuth } from '../shalom-tracking-auth';
import {
  DECLARATION_HINT,
  DEFAULT_PRO_ACCOUNT,
  documentType,
  needsDeclaration,
  SECURE_COLLECTION,
  SHALOM_DECLARATIONS,
  type ShalomDeclaration,
  type ShalomPackage,
  type ShalomProAccountDto,
  type ShalomShipmentDto,
  type ShalomShipmentQuoteDto,
  cmToMeters,
  WEAK_SECURITY_CODES,
} from '../dto/shalom-pro.dto';
import { guideKey, ShalomGuideCache } from '../shalom-guide-cache';
import type { TrackingResult } from '../../../common/courier/tracking.model';
import { CookieJar, failed, messageOf, pick, type ProFile, SHALOM_PRO, ShalomProClient, ShalomProSessionExpired } from './shalom-pro.client';
import { findProItem, mapProTracking, PRO_LIST_ORDER, PRO_LISTS, proItems, proLastPage, type ProList } from './shalom-pro-tracking';

const HOUR = 60 * 60 * 1000;
const MIN = 60_000;
/** Lo que se lee de la base para rastrear por Shalom Pro se reusa este tiempo (la base duerme si no la tocan). */
const OWN_TRACKING_TTL_MS = 30 * MIN;
/** Lo que el tick cargó para rastrear por Shalom Pro vale hasta el próximo tick, con margen. */
const OWN_PRELOAD_VALID_MS = 75 * MIN;
/** Tope de guías que carga el tick; si hay más, no se da por completa la carga. */
const OWN_PRELOAD_MAX = 50_000;
/** Las listas de envíos de una cuenta: una consulta por lista sirve para todas sus guías. */
const PRO_LISTS_TTL_MS = 5 * MIN;
/**
 * La lista de cuentas conectadas (GET /pro/accounts) se lee de la base una vez cada tanto por
 * cliente: hay clientes que la piden antes de cada guía, cada pocos minutos, y cada pedido con la
 * base dormida la despertaba (21-dic). Conectar o desconectar en esta instancia la renueva al
 * toque; lo hecho en otra instancia se ve a lo más tras este tiempo.
 */
const ACCOUNTS_TTL_MS = 2 * HOUR;
/** Si no se pudo entrar a una cuenta para rastrear, no se reintenta (un captcha cada vez) por este tiempo. */
const TRACKING_LOGIN_RETRY_MS = 15 * MIN;

/** Una guía creada con la API, para rastrearla con su cuenta. */
interface OwnShipment {
  oseId: string;
  orderNumber: string;
  accountRef: string;
  createdAt: Date;
}

/** Lo de un cliente que hace falta para rastrear sus guías por Shalom Pro. */
interface OwnTracking {
  shipments: OwnShipment[];
  accounts: ShalomProAccount[];
  /** Conexiones (huella del correo) de cada ref, de la más antigua a la más nueva. */
  connects: Array<{ ref: string; accountHash: string; createdAt: Date }>;
}

/** Resultado de rastrear una guía con la cuenta de Shalom Pro que la creó. */
export type ProTrack =
  | { kind: 'found'; oseId: string; tracking: TrackingResult }
  /** No la creó este cliente con POST /v1/shalom/shipments. */
  | { kind: 'not-own' }
  /** La creó con una cuenta que ya no está conectada (estaba como `ref` cuando la creó). */
  | { kind: 'account-gone'; ref: string; createdAt: Date }
  /** La cuenta está conectada pero la guía no aparece en sus listas. */
  | { kind: 'not-listed'; account: string }
  /** No se pudo consultar Shalom Pro (sesión, login o Shalom Pro caído). */
  | { kind: 'unavailable'; account: string; message: string };

/** Remitente: el titular de la cuenta de Shalom Pro (persona o empresa). */
export interface ProSender {
  document: string;
  documentType: 'DNI' | 'CE' | 'RUC' | 'PS' | null;
  name: string;
  paternalSurname: string;
  maternalSurname: string;
  phone: string | null;
  email: string | null;
}

export interface ShalomProAccountView {
  /** Identificador de la cuenta ("default" = la de PUT /shalom/pro/account). */
  account: string;
  email: string;
  sender: ProSender | null;
  connectedAt: string;
  updatedAt: string;
}

/** Agencia tal como la lista Shalom Pro (`/envia_ya/terminals`). */
type Terminal = Record<string, any>;

export interface ShalomShipment {
  /** Cuenta de Shalom Pro con la que se creó. */
  account: string;
  /** Número de guía: con `orderCode` sirve para POST /track. */
  orderNumber: string;
  series: string | null;
  orderCode: string | null;
  /** Clave de 4 dígitos con la que se recoge el envío. Entrégala solo al destinatario. */
  securityCode: string;
  oseId: string;
  price: number | null;
  currency: 'PEN';
  service: 'ground' | 'air';
  package: ShalomPackage;
  quantity: number;
  payer: 'sender' | 'recipient';
  origin: { code: string; name: string };
  destination: { code: string; name: string };
  recipient: { document: string; alreadyRegistered: boolean };
  /** Lo declarado en la declaración jurada; null si no se manda (remitente o destinatario con RUC). */
  declaration: ShalomDeclaration | null;
  /** Cobro Seguro: lo que el destinatario paga por el producto al recoger; null sin Cobro Seguro. */
  collectAmount: number | null;
  /** Rutas para descargar el rótulo y el ticket en PDF (con tu API key). */
  label: string;
  ticket: string;
  raw?: unknown;
}

/** Tarifa de Shalom Pro para un bulto (POST /shalom/shipments/quote): la misma que usa al crear la guía. */
export interface ShalomShipmentQuote {
  account: string;
  service: 'ground' | 'air';
  package: ShalomPackage;
  /** Las medidas con que se cotizó (solo `custom`). */
  weightKg: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  /** Flete de un bulto, en soles. */
  price: number;
  currency: 'PEN';
  origin: { code: string; name: string };
  destination: { code: string; name: string };
}

/**
 * Cobro Seguro de la cuenta, de `collection_management.authorization_status` en `/auth/me`
 * (como su front: 2 aprobado, 3 denegado y otro valor en revisión). `not_registered`: nunca lo
 * pidió; null: el perfil no trae el dato.
 */
export type SecureCollectionStatus = 'approved' | 'pending' | 'denied' | 'not_registered';

export interface SecureCollectionView {
  account: string;
  status: SecureCollectionStatus | null;
  /** Lo que responde Shalom Pro al activar el Cobro Seguro en "Envía ya": si se puede usar ahora. */
  enabled: boolean;
  /** El motivo que da Shalom Pro si no se puede usar. */
  message: string | null;
  maxAmount: number;
  commissionRate: number;
  activateUrl: string;
}

const str =(v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const flag = (v: unknown): boolean => Number(v) === 1;
/** Igual que su front: minúsculas, sin espacios ni tildes ("Caja Paquete XS" → "cajapaquetexs"). */
const norm = (v: unknown): string =>
  str(v).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '');
const terminalName = (t: Terminal): string => str(t.lugar_over ?? t.zona ?? t.ter_id).toUpperCase();

/** Títulos de producto de Shalom Pro (normalizados) para cada tamaño. */
const PRODUCT_TITLES: Record<ShalomPackage, string[]> = {
  envelope: ['sobre'],
  xxs: ['cajapaquetexxs', 'cajapaqueteriaxxs'],
  xs: ['cajapaquetexs', 'minipaqueteria'],
  s: ['cajapaquetes', 'paqueteria'],
  m: ['cajapaquetem', 'paquetemediano'],
  l: ['cajapaquetel', 'paquete'],
  custom: ['otramedida', 'cotizacion'],
};

/** Dónde viene el precio de cada tamaño en `/envia_ya/tariff/calculate` (otra medida: `price`). */
const TARIFF_KEYS: Record<Exclude<ShalomPackage, 'custom'>, string> = {
  envelope: 'sobre',
  xxs: 'cajapaquetexxs',
  xs: 'cajapaquetexs',
  s: 'cajapaquetes',
  m: 'cajapaquetem',
  l: 'cajapaquetel',
};

/** Clave aleatoria de 4 dígitos que Shalom acepta (sin repetidos ni consecutivos). */
export function generateSecurityCode(): string {
  for (;;) {
    const code = String(randomInt(0, 10_000)).padStart(4, '0');
    if (!WEAK_SECURITY_CODES.includes(code)) return code;
  }
}

/** El remitente sale del perfil de la cuenta (`/auth/me`): persona primero, como su front. */
export function senderOf(body: unknown): ProSender | null {
  const me = pick(body, (l) => !!(l.person || l.company));
  if (!me) return null;
  const email = str(me.person?.email || me.company?.email || me.email) || null;
  if (me.person) {
    const p = me.person;
    const document = str(p.document);
    return {
      document,
      documentType: documentType(document),
      name: str(p.name || p.full_name),
      paternalSurname: str(p.last_name ?? p.lastname),
      maternalSurname: str(p.sur_name ?? p.surname),
      phone: str(p.phone || me.phone) || null,
      email,
    };
  }
  const c = me.company;
  return {
    document: str(c.number_document),
    documentType: 'RUC',
    name: str(c.legal_name),
    paternalSurname: '',
    maternalSurname: '',
    phone: str(c.phone || me.phone) || null,
    email,
  };
}

export function secureCollectionStatusOf(body: unknown): SecureCollectionStatus | null {
  const me = pick(body, (l) => 'collection_management' in l);
  if (!me) return null;
  const cm = me.collection_management as Record<string, unknown> | null | undefined;
  if (!cm || typeof cm !== 'object') return 'not_registered';
  const status = Number(cm.authorization_status);
  if (status === 2) return 'approved';
  if (status === 3) return 'denied';
  return 'pending';
}

/** Por qué no se puede crear una guía con Cobro Seguro, si su perfil ya lo dice (como el portal). */
function secureCollectionBlocked(status: SecureCollectionStatus | null): string | null {
  if (status === 'pending') {
    return 'El Cobro Seguro de tu cuenta de Shalom Pro está en revisión (Shalom lo valida en unas 48 h hábiles). Mientras tanto crea la guía sin collectAmount.';
  }
  if (status === 'denied') {
    return `Shalom no aprobó el Cobro Seguro de tu cuenta de Shalom Pro: revisa los datos en ${SECURE_COLLECTION.activateUrl} (la cuenta BCP o BBVA debe estar a nombre del titular) o escribe a Shalom.`;
  }
  return null;
}

/** Orígenes permitidos para un destino aéreo (`origenes_aereos`: arreglo, JSON o lista). */
function airOrigins(v: unknown): number[] | null {
  if (Array.isArray(v)) return v.map(Number);
  if (typeof v === 'string' && v.trim()) {
    try {
      const parsed: unknown = JSON.parse(v);
      if (Array.isArray(parsed)) return parsed.map(Number);
    } catch {
      /* lista separada por comas */
    }
    return v.split(/\D+/).filter(Boolean).map(Number);
  }
  return null;
}

/**
 * La declaración jurada que va en la guía: la de `dto` si Shalom la pide (entre personas
 * naturales) y null con RUC de un lado, como el portal, que ahí la deja vacía. Si la pide
 * y falta, 400 antes de registrar nada: Shalom rechaza la guía sin ella.
 */
export function declarationOf(dto: ShalomShipmentDto, senderDocument: string): ShalomDeclaration | null {
  if (!needsDeclaration(senderDocument, dto.recipient.document)) return null;
  if (!dto.declaration) {
    throw new BadRequestException(`Shalom Pro pide la declaración jurada cuando el remitente y el destinatario son personas naturales. Manda ${DECLARATION_HINT}.`);
  }
  return dto.declaration;
}

/** Cuerpo de `/envia_ya/service_order/save`, igual al que arma el formulario "Envía ya" de Shalom Pro. */
export function buildServiceOrder(i: {
  dto: ShalomShipmentDto;
  origin: Terminal;
  destination: Terminal;
  product: Record<string, any>;
  price: number;
  sender: ProSender & { phone: string };
  recipientUuid: string;
  securityCode: string;
  declaration: ShalomDeclaration | null;
}): Record<string, unknown> {
  const { dto } = i;
  const custom = dto.package === 'custom';
  return {
    origen: i.origin.ter_id,
    // Shalom marca el destino aéreo con un 0 delante.
    destino: dto.air ? `0${i.destination.ter_id}` : i.destination.ter_id,
    tipo_pago: dto.payer === 'recipient' ? 'DESTINATARIO' : 'REMITENTE',
    tipo_producto: i.product.id,
    tipo_producto_json: { value: i.price, name: i.product.title, detalle: i.product.content ?? '' },
    cantidad: dto.quantity,
    peso: custom ? (dto.weightKg ?? '') : '',
    alto: custom ? cmToMeters(dto.heightCm) : '',
    largo: custom ? cmToMeters(dto.lengthCm) : '',
    ancho: custom ? cmToMeters(dto.widthCm) : '',
    costo: i.price,
    destinatario_uuid: i.recipientUuid,
    remitente_telefono: i.sender.phone,
    remitente_nombre: i.sender.name,
    remitente_apellido_paterno: i.sender.paternalSurname,
    remitente_apellido_materno: i.sender.maternalSurname,
    garantia: 0,
    garantia_costo: 0,
    garantia_monto: 0,
    contact_extra_uuid: null,
    contacto_doc: null,
    grrs: JSON.stringify((dto.referralGuides ?? []).map((g) => ({ guide: g.number, series: g.series }))),
    clave: i.securityCode,
    aereo: dto.air ? 1 : 0,
    // Cobro Seguro: `servicio_cobranza_costo` es el monto a cobrar al destinatario ("Monto declarado
    // por cobrar"), no la comisión; el portal lo manda como el texto del campo ("150.5").
    servicio_cobranza: dto.collectAmount !== undefined ? 1 : 0,
    servicio_cobranza_costo: dto.collectAmount !== undefined ? String(Math.round(dto.collectAmount * 100) / 100) : 0,
    declaracion_jurada: i.declaration ? SHALOM_DECLARATIONS[i.declaration] : '',
  };
}

/**
 * Cuentas de Shalom Pro conectadas a la vez: una, o varias (una por negocio) con
 * los planes Plataforma y Empresarial de Shalom (frontend/src/lib/plans.ts).
 */
export const PRO_ACCOUNTS_LIMIT = { base: 1, plataforma: 20, empresarial: 100 } as const;

/**
 * Cuentas adicionales para el plan Plataforma: bloques de 10 por S/20 al mes, hasta 50. Cada
 * combinación es un plan (`plataforma-30`, `plataforma-40`, `plataforma-50`) que se compra y renueva
 * como cualquier otro. Mantener en sync con PRO_ACCOUNTS_BLOCK de frontend/src/lib/plans.ts.
 */
export const PRO_ACCOUNTS_BLOCK = { size: 10, pricedPen: 20, max: 50 } as const;

/** Cuentas de Shalom Pro a la vez con un plan de Shalom (`plataforma-N`: N cuentas). */
export function proAccountsOfPlan(plan: string): number {
  if (plan === 'empresarial') return PRO_ACCOUNTS_LIMIT.empresarial;
  if (plan === 'plataforma') return PRO_ACCOUNTS_LIMIT.plataforma;
  const blocks = /^plataforma-(\d+)$/.exec(plan);
  if (blocks) return Math.max(PRO_ACCOUNTS_LIMIT.plataforma, Number(blocks[1]));
  return PRO_ACCOUNTS_LIMIT.base;
}

export function proAccountsLimit(key: ApiKeyRecord, now = new Date()): number {
  const scope = quotaScope(key, 'shalom', now);
  return scope.kind === 'plan' ? proAccountsOfPlan(scope.plan) : PRO_ACCOUNTS_LIMIT.base;
}

/** Cómo conectar más cuentas que las de su plan (con varias cuentas: Plataforma o Empresarial). */
export function moreAccountsHint(limit: number): string {
  const { size, pricedPen, max } = PRO_ACCOUNTS_BLOCK;
  if (limit < max) {
    return `suma ${size} cuentas más por S/${pricedPen} al mes (hasta ${max}) desde Pagos y planes en tu panel, o pasa al plan Empresarial (hasta ${PRO_ACCOUNTS_LIMIT.empresarial})`;
  }
  if (limit < PRO_ACCOUNTS_LIMIT.empresarial) return `pasa al plan Empresarial (hasta ${PRO_ACCOUNTS_LIMIT.empresarial} cuentas)`;
  return 'escríbenos para ampliarlo';
}

/** Días hacia atrás en los que se cuentan las cuentas distintas que conectó un cliente. */
export const PRO_SWITCH_DAYS = 30;

/**
 * Cuentas distintas que un cliente puede conectar en PRO_SWITCH_DAYS días: las de su plan más un
 * margen (se equivocó de cuenta, un negocio cambió la suya). Así una cuenta del plan Básico no sirve
 * para rotar varios negocios cambiando la cuenta antes de cada guía: eso es del plan Plataforma.
 */
export function proAccountsPerWindow(limit: number): number {
  return limit + Math.max(1, Math.ceil(limit / 4));
}

const MULTI_ACCOUNT_HINT =
  `Varias cuentas (una por negocio, eligiendo con cuál crear cada guía) son de los planes Plataforma (hasta ${PRO_ACCOUNTS_LIMIT.plataforma}, ` +
  `ampliable de ${PRO_ACCOUNTS_BLOCK.size} en ${PRO_ACCOUNTS_BLOCK.size} hasta ${PRO_ACCOUNTS_BLOCK.max}) y Empresarial; ` +
  'si no, crea otra cuenta en el panel para cada negocio.';

/** Ruta con la que se conecta (o reconecta) una cuenta. */
function connectPath(ref: string): string {
  return ref === DEFAULT_PRO_ACCOUNT ? 'PUT /v1/shalom/pro/account' : `PUT /v1/shalom/pro/accounts/${ref}`;
}

/** Sesiones en memoria: una por cuenta de cada cliente (el ref no lleva "/"). */
const sessionKey = (a: { userId: string; ref: string }): string => `${a.userId}/${a.ref}`;

function view(account: ShalomProAccount): ShalomProAccountView {
  return {
    account: account.ref,
    email: account.email,
    sender: (account.sender as unknown as ProSender | null) ?? null,
    connectedAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

/**
 * Guías de Shalom con la cuenta de Shalom Pro del cliente. La guía queda a su
 * nombre, como si la registrara en pro.shalom.pe: el remitente es el titular de
 * la cuenta y paga en la agencia (o paga el destinatario, si así se indica).
 *
 * La sesión se guarda cifrada y se reutiliza; si Shalom la cierra, se vuelve a
 * entrar con la contraseña guardada (un captcha por login).
 */
@Injectable()
export class ShalomProService {
  private readonly logger = new Logger(ShalomProService.name);
  // La sesión de cada cuenta, con la contraseña cifrada con la que se abrió: si la
  // cuenta se reconecta (en esta u otra instancia) cambia y no se usa la sesión vieja.
  private readonly sessions = new Map<string, { jar: CookieJar; stamp: string }>();
  private readonly logins = new Map<string, Promise<CookieJar>>();
  // Agencias de Shalom Pro: las mismas para todas las cuentas.
  private readonly terminalsCache = new TtlCache<Terminal[]>(6 * HOUR);
  // Productos (tamaños): por cuenta, por si a una empresa le muestran otros.
  private readonly productsCache = new TtlCache<Array<Record<string, any>>>(6 * HOUR);
  // Rastreo por Shalom Pro: lo leído de la base por cliente y las listas de envíos de cada cuenta.
  private readonly ownTracking = new TtlCache<OwnTracking>(OWN_TRACKING_TTL_MS);
  private readonly proLists = new TtlCache<Array<Record<string, any>>>(PRO_LISTS_TTL_MS);
  private readonly accountsList = new TtlCache<ShalomProAccountView[]>(ACCOUNTS_TTL_MS);
  private readonly trackingLoginFailed = new Map<string, number>();
  /**
   * Clientes con algo de Shalom Pro (guías o cuentas) según la última carga del tick. Un cliente
   * que no está no tiene guías creadas con la API: su rastreo no lee la base para saberlo (antes
   * cada instancia nueva leía tres tablas por cada cliente que rastreaba, tuviera o no cuenta).
   */
  private ownUsers = new Set<string>();
  private ownLoadedAt: number | null = null;

  constructor(
    private readonly client: ShalomProClient,
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBox,
    private readonly guides: ShalomGuideCache,
    @Optional() private readonly trackingAuth?: ShalomTrackingAuth,
    @Optional() deferred?: DeferredWrites,
  ) {
    if (prisma.enabled) {
      deferred?.register({
        name: 'rastreo por Shalom Pro',
        pending: () => 0,
        flush: async () => {},
        refresh: () => this.preloadOwnTracking(),
      });
    }
  }

  /** Con la base despierta (tick): carga lo que hace falta para rastrear por Shalom Pro, de todos los clientes. */
  async preloadOwnTracking(now = Date.now()): Promise<void> {
    if (!this.prisma.enabled || !this.secrets.available) return;
    const [shipments, accounts, connects] = await Promise.all([
      this.prisma.shalomProShipment.findMany({
        select: { userId: true, oseId: true, orderNumber: true, accountRef: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: OWN_PRELOAD_MAX,
      }),
      this.prisma.shalomProAccount.findMany(),
      this.prisma.shalomProConnection.findMany({
        where: { action: 'connect' },
        select: { userId: true, ref: true, accountHash: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const byUser = new Map<string, OwnTracking>();
    const of = (userId: string) => {
      let own = byUser.get(userId);
      if (!own) byUser.set(userId, (own = { shipments: [], accounts: [], connects: [] }));
      return own;
    };
    for (const { userId, ...s } of shipments) of(userId).shipments.push(s);
    for (const a of accounts) of(a.userId).accounts.push(a);
    for (const { userId, ...c } of connects) of(userId).connects.push(c);
    for (const [userId, own] of byUser) this.ownTracking.set(userId, own);
    this.ownUsers = new Set(byUser.keys());
    this.ownLoadedAt = shipments.length < OWN_PRELOAD_MAX ? now : null;
  }

  private db(): PrismaService {
    if (!this.prisma.enabled) throw new ServiceUnavailableException('Crear guías de Shalom necesita la base de datos (DATABASE_URL).');
    if (!this.secrets.available) throw new ServiceUnavailableException('El servidor no tiene configurada la llave para guardar credenciales (SUNAT_SECRETS_KEY).');
    return this.prisma;
  }

  // ─── Cuenta ────────────────────────────────────────────────────────────────

  /**
   * Entra con la cuenta (comprueba la contraseña) y la guarda cifrada con su
   * identificador. Un identificador nuevo cuenta contra el límite del plan. Reconectar
   * la misma cuenta (otra contraseña) siempre se puede; cambiarla por otra (otro correo)
   * tiene el tope de cuentas distintas por mes (assertSwitchAllowed).
   */
  async connect(userId: string, dto: ShalomProAccountDto, ref: string = DEFAULT_PRO_ACCOUNT, limit: number = PRO_ACCOUNTS_LIMIT.base): Promise<ShalomProAccountView> {
    const db = this.db();
    const where = { userId_ref: { userId, ref } };
    const existing = await db.shalomProAccount.findUnique({ where });
    if (!existing) {
      const others = await db.shalomProAccount.findMany({ where: { userId }, select: { ref: true }, orderBy: { createdAt: 'asc' }, take: limit });
      if (others.length >= limit) {
        throw new ForbiddenException(
          limit > 1
            ? `Ya tienes ${limit} cuentas de Shalom Pro conectadas, el máximo de tu plan: desconecta alguna o ${moreAccountsHint(limit)}.`
            : `Tu plan permite 1 cuenta de Shalom Pro conectada y ya tienes una (para cambiarla, reconéctala con ${connectPath(others[0].ref)}). ${MULTI_ACCOUNT_HINT}`,
        );
      }
    }
    const hash = this.accountHash(dto.email);
    // Reconectar la misma cuenta (otra contraseña, sesión nueva) no es cambiar de cuenta.
    if (!existing || this.accountHash(existing.email) !== hash) await this.assertSwitchAllowed(userId, hash, limit);
    const jar = await this.client.login(dto.email, dto.password);
    let sender: ProSender | null;
    try {
      sender = senderOf(await this.client.call(jar, 'GET', '/auth/me'));
    } catch (err) {
      if (err instanceof ShalomProSessionExpired) throw new UpstreamError(SHALOM_PRO, 'Shalom Pro aceptó el login pero no abrió la sesión. Entra una vez en pro.shalom.pe por si pide verificar el correo.', { status: 502 });
      throw err;
    }
    const data = {
      email: dto.email,
      password: this.secrets.seal(dto.password),
      session: this.seal(jar),
      sender: sender ? (sender as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
    };
    const account = await db.shalomProAccount.upsert({ where, create: { userId, ref, ...data }, update: data });
    this.sessions.set(sessionKey(account), { jar, stamp: account.password });
    this.productsCache.delete(sessionKey(account));
    if (existing) await this.ensureHistory(existing);
    await this.logConnection(account, 'connect');
    // El rastreo usa la cuenta del cliente: que la vuelva a mirar (pudo cambiar la contraseña).
    this.trackingAuth?.forget(userId);
    this.ownTracking.delete(userId);
    this.accountsList.delete(userId);
    return view(account);
  }

  /** Huella del correo de una cuenta de Shalom Pro (la del historial). */
  private accountHash(email: string): string {
    return this.secrets.fingerprint(`email:${email.trim().toLowerCase()}`);
  }

  /**
   * Frena el cambio a otra cuenta si con ella el cliente pasaría de proAccountsPerWindow cuentas
   * distintas en PRO_SWITCH_DAYS días: las que conectó en ese tiempo más las que tiene conectadas.
   * Se mira antes de entrar a Shalom (sin gastar captcha). Si no se puede leer el historial, deja pasar.
   */
  private async assertSwitchAllowed(userId: string, hash: string, limit: number): Promise<void> {
    const max = proAccountsPerWindow(limit);
    let seen: Set<string>;
    try {
      const since = new Date(Date.now() - PRO_SWITCH_DAYS * 86_400_000);
      const [recent, current] = await Promise.all([
        this.prisma.shalomProConnection.findMany({ where: { userId, action: 'connect', createdAt: { gte: since } }, select: { accountHash: true } }),
        this.prisma.shalomProAccount.findMany({ where: { userId }, select: { email: true } }),
      ]);
      seen = new Set([...recent.map((r) => r.accountHash), ...current.map((a) => this.accountHash(a.email))]);
    } catch (err) {
      this.logger.warn(`No se leyó el historial de Shalom Pro de ${userId}: ${String(err)}`);
      return;
    }
    const used = seen.size;
    seen.add(hash);
    if (seen.size <= max) return;
    this.logger.warn(`Cambio de cuenta de Shalom Pro frenado para ${userId}: ${used} cuentas distintas en ${PRO_SWITCH_DAYS} días (plan: ${limit}).`);
    throw new ForbiddenException(
      limit > 1
        ? `Tu plan permite ${limit} cuentas de Shalom Pro y en los últimos ${PRO_SWITCH_DAYS} días ya conectaste ${used} distintas: para más negocios, ${moreAccountsHint(limit)}.`
        : `Tu plan permite 1 cuenta de Shalom Pro y en los últimos ${PRO_SWITCH_DAYS} días ya conectaste ${used} distintas. ` +
            `Para crear guías de varios negocios, cada uno con su cuenta, está el plan Plataforma (hasta ${PRO_ACCOUNTS_LIMIT.plataforma}, ampliable hasta ${PRO_ACCOUNTS_BLOCK.max}; eliges con cuál crear cada guía). ` +
            'Si cambiaste de cuenta por otro motivo, escríbenos.',
    );
  }

  /**
   * Historial de cuentas (shalom_pro_connections): solo huellas del correo de la cuenta y del
   * documento del remitente, para ver si un cliente cambia de negocio en una misma cuenta.
   * No frena la conexión si falla.
   */
  private async logConnection(account: Pick<ShalomProAccount, 'userId' | 'ref' | 'email' | 'sender' | 'createdAt'>, action: 'connect' | 'disconnect', at?: Date): Promise<void> {
    try {
      const sender = account.sender as Partial<ProSender> | null;
      await this.prisma.shalomProConnection.create({
        data: {
          userId: account.userId,
          ref: account.ref,
          action,
          accountHash: this.accountHash(account.email),
          senderHash: sender?.document ? this.secrets.fingerprint(`doc:${sender.documentType ?? ''}:${sender.document}`) : null,
          ...(at ? { createdAt: at } : {}),
        },
      });
    } catch (err) {
      this.logger.warn(`No se guardó el historial de Shalom Pro de ${account.userId}/${account.ref}: ${String(err)}`);
    }
  }

  /** Una cuenta conectada antes del historial: se anota su conexión, con su fecha, antes del primer cambio. */
  private async ensureHistory(account: ShalomProAccount): Promise<void> {
    try {
      if (await this.prisma.shalomProConnection.count({ where: { userId: account.userId, ref: account.ref } })) return;
    } catch {
      return;
    }
    await this.logConnection(account, 'connect', account.createdAt);
  }

  /** Las cuentas conectadas, de la primera a la última. */
  async accounts(userId: string): Promise<ShalomProAccountView[]> {
    const list = await this.accountsList.get(userId, async () => {
      const rows = await this.db().shalomProAccount.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
      return rows.map(view);
    });
    return list.map((a) => ({ ...a }));
  }

  async account(userId: string, ref: string = DEFAULT_PRO_ACCOUNT): Promise<ShalomProAccountView> {
    return view(await this.find(userId, ref));
  }

  /** Borra la cuenta guardada y cierra la sesión en Shalom (sin esperar). */
  async disconnect(userId: string, ref: string = DEFAULT_PRO_ACCOUNT): Promise<void> {
    const account = await this.find(userId, ref);
    const key = sessionKey(account);
    const jar = this.cached(account) ?? this.restore(account);
    this.sessions.delete(key);
    this.productsCache.delete(key);
    await this.ensureHistory(account);
    await this.db().shalomProAccount.delete({ where: { userId_ref: { userId, ref } } });
    await this.logConnection(account, 'disconnect');
    this.trackingAuth?.forget(userId);
    this.ownTracking.delete(userId);
    this.accountsList.delete(userId);
    if (jar) void this.client.request(jar, 'POST', '/auth/logout').catch(() => undefined);
  }

  private async find(userId: string, ref: string): Promise<ShalomProAccount> {
    const account = await this.db().shalomProAccount.findUnique({ where: { userId_ref: { userId, ref } } });
    if (!account) {
      throw new NotFoundException(
        ref === DEFAULT_PRO_ACCOUNT
          ? 'Primero conecta tu cuenta de Shalom Pro: PUT /v1/shalom/pro/account con tu correo y contraseña de pro.shalom.pe.'
          : `No hay una cuenta de Shalom Pro conectada como "${ref}": conéctala con ${connectPath(ref)} (GET /v1/shalom/pro/accounts lista las tuyas).`,
      );
    }
    return account;
  }

  /** La cuenta con la que se crea una guía: la de `account` o, si hay una sola, esa. */
  private async choose(userId: string, ref: string | undefined, limit: number): Promise<ShalomProAccount> {
    const db = this.db();
    const count = await db.shalomProAccount.count({ where: { userId } });
    if (count > limit) {
      throw new ForbiddenException(
        `Tienes ${count} cuentas de Shalom Pro conectadas y tu plan permite ${limit}. ` +
          (limit > 1 ? 'Desconecta las que sobran' : `${MULTI_ACCOUNT_HINT} Renueva el plan o desconecta las que sobran`) +
          ' con DELETE /v1/shalom/pro/accounts/{account}.',
      );
    }
    if (ref) return this.find(userId, ref);
    if (count > 1) {
      const refs = await db.shalomProAccount.findMany({ where: { userId }, select: { ref: true }, orderBy: { createdAt: 'asc' }, take: 10 });
      throw new BadRequestException(
        `Tienes ${count} cuentas de Shalom Pro conectadas: indica con cuál crear la guía en \`account\` (${refs.map((r) => r.ref).join(', ')}${count > refs.length ? ', …' : ''}).`,
      );
    }
    const only = count === 1 ? await db.shalomProAccount.findFirst({ where: { userId } }) : null;
    return only ?? this.find(userId, DEFAULT_PRO_ACCOUNT);
  }

  // ─── Guías ─────────────────────────────────────────────────────────────────

  /**
   * Cotiza un bulto con la tarifa de Shalom Pro (la de "Envía ya"), sin crear la guía:
   * sirve para "otra medida" (`custom`), que la tarifa pública (POST /quote) no calcula.
   */
  async quoteShipment(userId: string, dto: ShalomShipmentQuoteDto, limit: number = PRO_ACCOUNTS_LIMIT.base): Promise<ShalomShipmentQuote> {
    const account = await this.choose(userId, dto.account, limit);
    const custom = dto.package === 'custom';
    return this.withSession(account, async (jar) => {
      const { origin, destination } = this.route(await this.terminals(jar), dto);
      this.product(await this.products(sessionKey(account), jar), dto.package);
      const price = await this.tariff(jar, origin, destination, dto);
      return {
        account: account.ref,
        service: dto.air ? 'air' : 'ground',
        package: dto.package,
        weightKg: custom ? (dto.weightKg ?? null) : null,
        lengthCm: custom ? (dto.lengthCm ?? null) : null,
        widthCm: custom ? (dto.widthCm ?? null) : null,
        heightCm: custom ? (dto.heightCm ?? null) : null,
        price,
        currency: 'PEN',
        origin: { code: str(origin.ter_id), name: terminalName(origin) },
        destination: { code: str(destination.ter_id), name: terminalName(destination) },
      };
    });
  }

  /** Registra la guía en Shalom Pro. Devuelve el número de guía, la clave y el ose_id. */
  async createShipment(userId: string, dto: ShalomShipmentDto, limit: number = PRO_ACCOUNTS_LIMIT.base): Promise<ShalomShipment> {
    const account = await this.choose(userId, dto.account, limit);
    const securityCode = dto.securityCode ?? generateSecurityCode();
    const { saved, origin, destination, recipient, declaration } = await this.withSession(account, async (jar) => {
      const { origin, destination } = this.route(await this.terminals(jar), dto);
      const product = this.product(await this.products(sessionKey(account), jar), dto.package);
      const price = await this.tariff(jar, origin, destination, dto);
      const me = await this.client.call(jar, 'GET', '/auth/me');
      const sender = senderOf(me);
      if (!sender?.document || !sender.name) {
        throw new UpstreamError(SHALOM_PRO, 'No se pudo leer el remitente de tu cuenta de Shalom Pro: completa tu perfil en pro.shalom.pe.', { status: 400 });
      }
      const senderPhone = dto.senderPhone ?? sender.phone;
      if (!senderPhone) throw new BadRequestException('Tu cuenta de Shalom Pro no tiene celular: mándalo en senderPhone.');
      const declaration = declarationOf(dto, sender.document);
      // Antes de registrar al destinatario: si la cuenta no puede usar Cobro Seguro no queda nada a medias.
      if (dto.collectAmount !== undefined) await this.assertSecureCollection(jar, me);
      const recipient = await this.recipient(jar, dto.recipient);
      const body = buildServiceOrder({ dto, origin, destination, product, price, sender: { ...sender, phone: senderPhone }, recipientUuid: recipient.uuid, securityCode, declaration });
      const saved = await this.client.call(jar, 'POST', '/envia_ya/service_order/save', body);
      return { saved, origin, destination, recipient, declaration };
    });

    const data = pick(saved, (l) => l.ose_id !== undefined || l.guia !== undefined);
    if (!data?.ose_id || !data.guia) {
      throw new UpstreamError(SHALOM_PRO, 'Shalom Pro registró el envío pero no devolvió la guía: revisa tus envíos en pro.shalom.pe antes de reintentar.', { status: 502, detail: saved });
    }
    const oseId = str(data.ose_id);
    const orderNumber = str(data.guia);
    const orderCode = str(data.codigo) || null;
    // La guía ya existe en Shalom: si esto falla no se lanza (un reintento duplicaría la guía).
    const record = { userId, orderNumber, accountRef: account.ref };
    await this.prisma.shalomProShipment
      .upsert({ where: { oseId }, create: { oseId, ...record }, update: record })
      .catch((err) => this.logger.error(`No se registró la guía ${orderNumber} (ose_id ${oseId}) de ${userId}: ${String(err)}`));
    // Rastreable por Shalom Pro desde ya en esta instancia, sin volver a leer la base.
    this.ownTracking.stale(userId)?.shipments.unshift({ oseId, orderNumber, accountRef: account.ref, createdAt: new Date() });
    // Si era su primera guía, su rastreo vuelve a mirar la base (ya la tiene).
    this.ownUsers.add(userId);
    // El rastreo de esta guía ya conoce su ose_id (se guarda un hash, no la clave).
    if (orderCode) {
      await guideKey(orderNumber, orderCode)
        .then((key) => this.guides.save(key, { oseId, transitTime: null }))
        .catch((err) => this.logger.warn(`No se guardó la guía ${orderNumber} en el caché: ${String(err)}`));
    }
    return {
      account: account.ref,
      orderNumber,
      series: str(data.serie) || null,
      orderCode,
      securityCode,
      oseId,
      price: num(data.precio),
      currency: 'PEN',
      service: dto.air ? 'air' : 'ground',
      package: dto.package,
      quantity: dto.quantity,
      payer: dto.payer,
      origin: { code: str(origin.ter_id), name: terminalName(origin) },
      destination: { code: str(destination.ter_id), name: terminalName(destination) },
      recipient: { document: dto.recipient.document, alreadyRegistered: recipient.existing },
      declaration,
      collectAmount: dto.collectAmount ?? null,
      label: `/v1/shalom/shipments/${oseId}/label`,
      ticket: `/v1/shalom/shipments/${oseId}/ticket`,
      raw: data,
    };
  }

  /**
   * Si la cuenta puede crear guías con Cobro Seguro ahora: el estado de su perfil y lo que responde
   * Shalom Pro al activarlo en "Envía ya" (`validar-servicio-cobranza`). Consulta Shalom en vivo.
   */
  async secureCollection(userId: string, ref: string = DEFAULT_PRO_ACCOUNT): Promise<SecureCollectionView> {
    const account = await this.find(userId, ref);
    return this.withSession(account, async (jar) => {
      const status = secureCollectionStatusOf(await this.client.call(jar, 'GET', '/auth/me'));
      const check = await this.validateSecureCollection(jar);
      return {
        account: account.ref,
        status,
        enabled: check.ok,
        message: check.ok ? null : check.message,
        maxAmount: SECURE_COLLECTION.maxPen,
        commissionRate: SECURE_COLLECTION.commissionRate,
        activateUrl: SECURE_COLLECTION.activateUrl,
      };
    });
  }

  /** Lo que pregunta el portal antes de seguir con Cobro Seguro: `{ success, message }`. */
  private async validateSecureCollection(jar: CookieJar): Promise<{ ok: true } | { ok: false; message: string }> {
    const res = await this.client.request(jar, 'GET', '/envia_ya/service_order/validar-servicio-cobranza');
    if (res.status < 400 && !failed(res.body)) return { ok: true };
    return { ok: false, message: messageOf(res.body) ?? `Shalom Pro respondió ${res.status}` };
  }

  /** Como el portal: frena con el estado del perfil (en revisión, denegado) y luego pregunta a Shalom. */
  private async assertSecureCollection(jar: CookieJar, me: unknown): Promise<void> {
    const blocked = secureCollectionBlocked(secureCollectionStatusOf(me));
    if (blocked) throw new UpstreamError(SHALOM_PRO, blocked, { status: 400 });
    const check = await this.validateSecureCollection(jar);
    if (!check.ok) {
      throw new UpstreamError(
        SHALOM_PRO,
        `Shalom Pro no deja usar Cobro Seguro con esta cuenta: ${check.message.replace(/\.$/, '')}. ` +
          `Se activa una vez en ${SECURE_COLLECTION.activateUrl} (cuenta BCP o BBVA a nombre del titular; Shalom lo valida en unas 48 h hábiles).`,
        { status: 400 },
      );
    }
  }

  /**
   * PDF del rótulo (etiqueta para la caja) o del ticket (comprobante). Solo de
   * guías que este cliente creó con la API: no se le pide a Shalom un ose_id ajeno.
   * Se piden con la cuenta con la que se creó la guía o, si se indica, con otra
   * de las del cliente (`ref`): sirve para guías creadas cuando reconectaba una sola
   * cuenta con otro correo antes de cada guía, que quedaron como `default`.
   */
  async document(userId: string, oseId: string, kind: 'label' | 'ticket', ref?: string): Promise<ProFile> {
    const db = this.db();
    const own = await db.shalomProShipment.findUnique({ where: { oseId } });
    if (own?.userId !== userId) throw new NotFoundException('No encontramos esa guía entre las que creaste con la API (oseId de POST /v1/shalom/shipments).');
    const account = ref ? await this.find(userId, ref) : await db.shalomProAccount.findUnique({ where: { userId_ref: { userId, ref: own.accountRef } } });
    if (!account) {
      const which = own.accountRef === DEFAULT_PRO_ACCOUNT ? 'tu cuenta de Shalom Pro' : `la cuenta de Shalom Pro "${own.accountRef}"`;
      throw new NotFoundException(`La guía se creó con ${which}, que ya no está conectada: vuelve a conectarla con ${connectPath(own.accountRef)} para descargar su rótulo y ticket.`);
    }
    return this.withSession(account, async (jar) => {
      if (kind === 'label') {
        const body = await this.client.call(jar, 'POST', '/rotulo/token', { ose_id: Number(oseId) });
        const url = pick(body, (l) => typeof l.url === 'string' && !!l.url)?.url as string | undefined;
        if (!url) throw new UpstreamError(SHALOM_PRO, 'Shalom Pro no devolvió el enlace del rótulo.', { status: 502 });
        return this.client.download(jar, url);
      }
      const body = await this.client.call(jar, 'POST', '/ticket-pdf/token', { ose_id: Number(oseId) });
      const token = pick(body, (l) => typeof l.token === 'string' && !!l.token)?.token as string | undefined;
      if (!token) throw new UpstreamError(SHALOM_PRO, 'Shalom Pro no devolvió el token del ticket.', { status: 502 });
      return this.client.download(jar, `/api/v1/ticket-pdf/${oseId}?token=${encodeURIComponent(token)}&inline=1`);
    });
  }

  // ─── Rastreo con la cuenta que creó la guía ────────────────────────────────

  /**
   * Estado de una guía que el cliente creó con la API, leído de las listas de envíos de la cuenta
   * de Shalom Pro que la creó (lo que muestra pro.shalom.pe en "Rastreo" e "Historial"), con su
   * sesión: sin captcha. Para cuando el rastreo público de Shalom no responde.
   *
   * La base se lee una vez cada OWN_TRACKING_TTL_MS por cliente (hay clientes que consultan cada
   * pocos minutos y la base duerme si nadie la toca), y la sesión no se guarda tras cada consulta:
   * el keepalive del cron la guarda cada hora. Vencida, la lista que ya se leyó sigue sirviendo
   * hasta que la base esté despierta por el tick (inTickWindow): releerla a cualquier hora
   * despertaba la base cada 30 min por cada cliente que rastrea. Las guías que crea esta
   * instancia se agregan al toque (createShipment).
   */
  async trackOwn(userId: string, by: { oseId: string } | { orderNumber: string }): Promise<ProTrack> {
    if (!this.prisma.enabled || !this.secrets.available) return { kind: 'not-own' };
    const stale = this.ownTracking.stale(userId);
    // El tick cargó a todos hace poco y este cliente no tiene nada de Shalom Pro: no es suya, sin leer la base.
    if (!stale && this.ownLoadedAt !== null && Date.now() - this.ownLoadedAt < OWN_PRELOAD_VALID_MS && !this.ownUsers.has(userId)) {
      return { kind: 'not-own' };
    }
    const own = stale && !inTickWindow(Date.now()) ? stale : await this.ownTracking.get(userId, () => this.loadOwnTracking(userId));
    const shipment = 'oseId' in by ? own.shipments.find((s) => s.oseId === by.oseId) : own.shipments.find((s) => s.orderNumber === by.orderNumber);
    if (!shipment) return { kind: 'not-own' };
    const account = this.creatorAccount(own, shipment);
    if (!account) return { kind: 'account-gone', ref: shipment.accountRef, createdAt: shipment.createdAt };
    try {
      const found = await this.searchLists(account, shipment);
      if (!found) return { kind: 'not-listed', account: account.ref };
      return { kind: 'found', oseId: shipment.oseId, tracking: mapProTracking(shipment.orderNumber, found.list, found.item) };
    } catch (err) {
      this.logger.warn(`Rastreo por Shalom Pro de ${userId}/${account.ref} (guía ${shipment.orderNumber}): ${String(err)}`);
      return { kind: 'unavailable', account: account.ref, message: err instanceof Error ? err.message : String(err) };
    }
  }

  private async loadOwnTracking(userId: string): Promise<OwnTracking> {
    const [shipments, accounts, connects] = await Promise.all([
      this.prisma.shalomProShipment.findMany({
        where: { userId },
        select: { oseId: true, orderNumber: true, accountRef: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      }),
      this.prisma.shalomProAccount.findMany({ where: { userId } }),
      this.prisma.shalomProConnection.findMany({
        where: { userId, action: 'connect' },
        select: { ref: true, accountHash: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return { shipments, accounts, connects };
  }

  /**
   * La cuenta conectada que creó la guía: la que estaba en su ref cuando se creó (por la huella del
   * correo del historial), aunque ahora esté en otra ref. Con una sola cuenta que se cambia antes de
   * cada guía, la ref es la misma ("default") y la cuenta no.
   */
  private creatorAccount(own: OwnTracking, shipment: OwnShipment): ShalomProAccount | null {
    const at = shipment.createdAt.getTime();
    const connect = own.connects.filter((c) => c.ref === shipment.accountRef && c.createdAt.getTime() <= at).at(-1);
    if (!connect) return own.accounts.find((a) => a.ref === shipment.accountRef) ?? null;
    return own.accounts.find((a) => this.accountHash(a.email) === connect.accountHash) ?? null;
  }

  /** Busca la guía en las listas de la cuenta, con su sesión; si venció, entra de nuevo (un captcha). */
  private async searchLists(account: ShalomProAccount, shipment: OwnShipment): Promise<{ list: ProList; item: Record<string, any> } | null> {
    const search = async (jar: CookieJar) => {
      for (const list of PRO_LIST_ORDER) {
        const item = findProItem(await this.proList(account, jar, list), shipment);
        if (item) return { list, item };
      }
      return null;
    };
    const jar = this.cached(account) ?? this.restore(account);
    if (jar) {
      try {
        return await search(jar);
      } catch (err) {
        if (!(err instanceof ShalomProSessionExpired)) throw err;
      }
    }
    const key = sessionKey(account);
    const failedAt = this.trackingLoginFailed.get(key) ?? 0;
    if (Date.now() - failedAt < TRACKING_LOGIN_RETRY_MS) {
      throw new UpstreamError(SHALOM_PRO, 'la sesión venció y Shalom Pro no dejó volver a entrar hace unos minutos', { status: 503 });
    }
    let fresh: CookieJar;
    try {
      fresh = await this.login(account);
    } catch (err) {
      this.trackingLoginFailed.set(key, Date.now());
      throw err;
    }
    this.trackingLoginFailed.delete(key);
    return search(fresh);
  }

  /** Una lista de envíos de la cuenta, todas sus páginas (hasta su tope). */
  private proList(account: ShalomProAccount, jar: CookieJar, list: ProList): Promise<Array<Record<string, any>>> {
    return this.proLists.get(`${account.userId}:${this.accountHash(account.email)}:${list}`, async () => {
      const { path, params, maxPages } = PRO_LISTS[list];
      const all: Array<Record<string, any>> = [];
      for (let page = 1; page <= maxPages; page++) {
        const body = await this.client.call(jar, 'GET', `${path}?${new URLSearchParams({ ...params, page: String(page) })}`);
        const items = proItems(body);
        all.push(...items);
        if (!items.length || page >= proLastPage(body)) break;
      }
      return all;
    });
  }

  // ─── Pasos del registro ────────────────────────────────────────────────────

  private terminals(jar: CookieJar): Promise<Terminal[]> {
    return this.terminalsCache.get(
      'all',
      async () => {
        const body = await this.client.call(jar, 'POST', '/envia_ya/terminals');
        return (pick(body, (l) => Array.isArray(l.Map))?.Map as Terminal[] | undefined) ?? [];
      },
      (l) => l.length > 0,
    );
  }

  private products(key: string, jar: CookieJar): Promise<Array<Record<string, any>>> {
    return this.productsCache.get(
      key,
      async () => {
        const body = await this.client.call(jar, 'POST', '/envia_ya/products');
        if (Array.isArray(body)) return body;
        return (pick(body, (l) => Array.isArray(l.data))?.data as Array<Record<string, any>> | undefined) ?? [];
      },
      (l) => l.length > 0,
    );
  }

  /** Valida la ruta con las reglas de Shalom Pro: origen que despacha, destino que recibe y aéreo. */
  private route(terminals: Terminal[], dto: ShalomShipmentQuoteDto): { origin: Terminal; destination: Terminal } {
    if (!terminals.length) throw new UpstreamError(SHALOM_PRO, 'Shalom Pro no devolvió sus agencias.', { status: 502 });
    const find = (code: string) => terminals.find((t) => str(t.ter_id) === code);
    const origin = find(dto.origin);
    const destination = find(dto.destination);
    if (!origin) throw new BadRequestException(`La agencia ${dto.origin} no está en Shalom Pro (usa el code de GET /v1/shalom/agencies).`);
    if (!destination) throw new BadRequestException(`La agencia ${dto.destination} no está en Shalom Pro (usa el code de GET /v1/shalom/agencies).`);
    if (!flag(origin.origen)) throw new BadRequestException(`Shalom Pro no despacha envíos desde ${terminalName(origin)}.`);
    if (!flag(destination.destino) || !flag(destination.ter_habilitado_OS)) {
      throw new BadRequestException(`La agencia ${terminalName(destination)} no recibe envíos de Shalom Pro.`);
    }
    if (dto.air) {
      if (!flag(destination.ter_aereo)) throw new BadRequestException(`La agencia ${terminalName(destination)} no recibe envíos aéreos.`);
      const allowed = airOrigins(destination.origenes_aereos);
      if (allowed?.length && !allowed.includes(Number(origin.ter_id))) {
        throw new BadRequestException(`No hay envío aéreo de ${terminalName(origin)} a ${terminalName(destination)}.`);
      }
    }
    return { origin, destination };
  }

  private product(products: Array<Record<string, any>>, pkg: ShalomPackage): Record<string, any> {
    const product = products.find((p) => PRODUCT_TITLES[pkg].includes(norm(p.title)));
    if (!product || product.id === undefined || product.id === null) {
      const titles = products.map((p) => str(p.title)).filter(Boolean);
      throw new UpstreamError(SHALOM_PRO, `Shalom Pro no ofrece ahora el tamaño "${pkg}"${titles.length ? ` (ofrece: ${titles.join(', ')})` : ''}.`, { status: 400 });
    }
    return product;
  }

  /** Precio del tamaño elegido entre las dos agencias (lo calcula Shalom Pro, como su formulario). */
  private async tariff(jar: CookieJar, origin: Terminal, destination: Terminal, dto: ShalomShipmentQuoteDto): Promise<number> {
    const custom = dto.package === 'custom';
    const body = await this.client.call(jar, 'POST', '/envia_ya/tariff/calculate', {
      origin: origin.ter_id,
      destiny: dto.air ? `0${destination.ter_id}` : destination.ter_id,
      width: custom ? cmToMeters(dto.widthCm) : '',
      height: custom ? cmToMeters(dto.heightCm) : '',
      length: custom ? cmToMeters(dto.lengthCm) : '',
      weight: custom ? (dto.weightKg ?? '') : '',
    });
    const data = pick(body, (l) => l.tariff !== undefined || l.price !== undefined);
    const price = dto.package === 'custom' ? num(data?.price) : num(data?.tariff?.[TARIFF_KEYS[dto.package]]);
    if (price === null || price <= 0) {
      const why = typeof data?.message === 'string' && data.message ? `: ${data.message}` : '';
      throw new UpstreamError(SHALOM_PRO, `Shalom Pro no tiene tarifa para ese envío${why}.`, { status: 400 });
    }
    return price;
  }

  /**
   * El destinatario va por su uuid en Shalom. Si Shalom ya lo tiene (por su
   * documento) se usa ese, con los datos que tenga registrados; si no, se crea.
   */
  private async recipient(jar: CookieJar, r: ShalomShipmentDto['recipient']): Promise<{ uuid: string; existing: boolean }> {
    const hasUuid = (l: Record<string, any>) => typeof l.uuid === 'string' && !!l.uuid;
    const found = await this.client.request(jar, 'POST', '/service-orders/recipients/search', { document: r.document });
    const existing = found.status < 400 && !failed(found.body) ? (pick(found.body, hasUuid)?.uuid as string | undefined) : undefined;
    if (existing) return { uuid: existing, existing: true };
    const saved = await this.client.call(jar, 'POST', '/service-orders/recipients/save', {
      document: r.document,
      first_name: r.name,
      last_name: r.paternalSurname ?? '',
      surname: r.maternalSurname ?? '',
      email: r.email ?? '',
      phone: r.phone,
    });
    const uuid = pick(saved, hasUuid)?.uuid as string | undefined;
    if (!uuid) throw new UpstreamError(SHALOM_PRO, 'Shalom Pro no registró al destinatario.', { status: 502 });
    return { uuid, existing: false };
  }

  // ─── Sesión ────────────────────────────────────────────────────────────────

  /** Corre `fn` con la sesión de la cuenta; si Shalom la cerró (401), entra de nuevo y reintenta una vez. */
  private async withSession<T>(account: ShalomProAccount, fn: (jar: CookieJar) => Promise<T>): Promise<T> {
    const jar = this.cached(account) ?? this.restore(account) ?? (await this.login(account));
    try {
      const result = await fn(jar);
      // Shalom Pro renueva las cookies (rolling session) en cada request; persist para cold starts.
      void this.saveSession({ userId: account.userId, ref: account.ref }, jar);
      return result;
    } catch (err) {
      if (!(err instanceof ShalomProSessionExpired)) throw err;
    }
    const fresh = await this.login(account);
    try {
      return await fn(fresh);
    } catch (err) {
      if (err instanceof ShalomProSessionExpired) {
        throw new UpstreamError(SHALOM_PRO, 'Shalom Pro cerró la sesión recién abierta. Inténtalo de nuevo en unos minutos.', { status: 502 });
      }
      throw err;
    }
  }

  /** Sesión en memoria, si es de la conexión vigente de la cuenta. */
  private cached(account: ShalomProAccount): CookieJar | null {
    const entry = this.sessions.get(sessionKey(account));
    return entry?.stamp === account.password ? entry.jar : null;
  }

  /** Login con la contraseña guardada (uno a la vez por cuenta) y guarda la sesión nueva. */
  private login(account: ShalomProAccount): Promise<CookieJar> {
    const key = sessionKey(account);
    const pending = this.logins.get(key);
    if (pending) return pending;
    const { userId, ref } = account;
    const run = (async () => {
      this.sessions.delete(key);
      let jar: CookieJar;
      try {
        jar = await this.client.login(account.email, this.secrets.open(account.password));
      } catch (err) {
        if (err instanceof UpstreamError && err.getStatus() === 400) {
          throw new UpstreamError(SHALOM_PRO, `${err.message} Si cambiaste la contraseña, vuelve a conectar la cuenta con ${connectPath(ref)}.`, { status: 400 });
        }
        throw err;
      }
      this.sessions.set(key, { jar, stamp: account.password });
      await this.saveSession({ userId, ref }, jar);
      return jar;
    })().finally(() => this.logins.delete(key));
    this.logins.set(key, run);
    return run;
  }

  /** Sesión guardada en la BD (otra instancia pudo abrirla). */
  private restore(account: ShalomProAccount): CookieJar | null {
    if (!account.session) return null;
    try {
      const jar = new CookieJar(JSON.parse(this.secrets.open(account.session)) as Record<string, string>);
      this.sessions.set(sessionKey(account), { jar, stamp: account.password });
      return jar;
    } catch {
      return null;
    }
  }

  // ─── Keepalive de sesiones ─────────────────────────────────────────────────

  /**
   * Renueva en BD la sesión de Shalom Pro de cada cuenta conectada haciendo un
   * ping a /auth/me. El cron lo llama a la :00 (y a la :30 keepAliveCached, sin base) para
   * evitar que la sesión (enviashalom_session, TTL rodante de ~1 h) expire entre guías.
   */
  async keepAliveSessions(): Promise<{ ok: number; expired: number; errors: number }> {
    const counts = { ok: 0, expired: 0, errors: 0 };
    if (!this.prisma.enabled) return counts;
    const accounts = await this.prisma.shalomProAccount
      .findMany({ select: { userId: true, ref: true, session: true } })
      .catch((err: unknown) => {
        this.logger.warn(`keepAliveSessions: no se leyeron las cuentas: ${String(err)}`);
        return [] as Array<{ userId: string; ref: string; session: string | null }>;
      });
    await Promise.all(
      accounts.map(async ({ userId, ref, session }) => {
        if (!session) { counts.expired++; return; }
        let jar: CookieJar;
        try {
          jar = new CookieJar(JSON.parse(this.secrets.open(session)) as Record<string, string>);
        } catch { counts.errors++; return; }
        try {
          const res = await this.client.request(jar, 'GET', '/auth/me');
          if (res.status < 300) {
            await this.saveSession({ userId, ref }, jar);
            counts.ok++;
          } else {
            counts.errors++;
          }
        } catch (err) {
          if (err instanceof ShalomProSessionExpired) counts.expired++;
          else { this.logger.warn(`keepAliveSessions ${userId}/${ref}: ${String(err)}`); counts.errors++; }
        }
      }),
    );
    this.logger.log(`keepAliveSessions: ok=${counts.ok} expired=${counts.expired} errors=${counts.errors}`);
    return counts;
  }

  /**
   * Turno de la :30: el mismo ping, solo con las sesiones que esta instancia tiene en memoria y
   * sin leer ni escribir la base (el de la :00 guarda la sesión renovada).
   */
  async keepAliveCached(): Promise<{ ok: number; expired: number; errors: number }> {
    const counts = { ok: 0, expired: 0, errors: 0 };
    await Promise.all(
      [...this.sessions.entries()].map(async ([key, { jar }]) => {
        try {
          const res = await this.client.request(jar, 'GET', '/auth/me');
          if (res.status < 300) counts.ok++;
          else counts.errors++;
        } catch (err) {
          if (err instanceof ShalomProSessionExpired) {
            counts.expired++;
            this.sessions.delete(key);
          } else {
            this.logger.warn(`keepAliveCached ${key}: ${String(err)}`);
            counts.errors++;
          }
        }
      }),
    );
    return counts;
  }

  private async saveSession(account: { userId: string; ref: string }, jar: CookieJar): Promise<void> {
    await this.prisma.shalomProAccount
      .update({ where: { userId_ref: account }, data: { session: this.seal(jar) } })
      .catch((err: unknown) => this.logger.warn(`No se guardó la sesión de ${account.userId}/${account.ref}: ${String(err)}`));
  }

  private seal(jar: CookieJar): string {
    return this.secrets.seal(JSON.stringify(jar.toJSON()));
  }
}
