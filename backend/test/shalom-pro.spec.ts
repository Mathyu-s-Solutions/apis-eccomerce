import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SecretBox } from '../src/common/crypto/secret-box';
import { UpstreamError } from '../src/common/errors/upstream.error';
import type { ApiKeyRecord } from '../src/auth/api-key.store';
import type { AppConfig } from '../src/config/configuration';
import type { PrismaService } from '../src/prisma/prisma.service';
import { cmToMeters, ShalomShipmentQuoteSchema, ShalomShipmentSchema, type ShalomShipmentDto } from '../src/modules/shalom/dto/shalom-pro.dto';
import { guideKey, ShalomGuideCache } from '../src/modules/shalom/shalom-guide-cache';
import { CookieJar, type ShalomProClient, ShalomProSessionExpired } from '../src/modules/shalom/pro/shalom-pro.client';
import {
  buildServiceOrder,
  declarationOf,
  generateSecurityCode,
  PRO_ACCOUNTS_LIMIT,
  moreAccountsHint,
  proAccountsLimit,
  proAccountsOfPlan,
  proAccountsPerWindow,
  secureCollectionStatusOf,
  senderOf,
  ShalomProService,
} from '../src/modules/shalom/pro/shalom-pro.service';

const shipment = (over: Record<string, unknown> = {}): ShalomShipmentDto =>
  ShalomShipmentSchema.parse({
    origin: '220',
    destination: '7',
    package: 'xs',
    recipient: { document: '12345678', name: 'MARIA', paternalSurname: 'PEREZ', maternalSurname: 'GOMEZ', phone: '987654321' },
    declaration: 'clothes',
    ...over,
  });

describe('CookieJar', () => {
  it('guarda, reemplaza y borra cookies según Set-Cookie', () => {
    const jar = new CookieJar();
    jar.update([
      'XSRF-TOKEN=abc%3D; expires=Fri, 20 Nov 2099 04:47:52 GMT; Max-Age=3600; path=/; secure; samesite=lax',
      'enviashalom_session=s1; Max-Age=3600; path=/; httponly',
    ]);
    expect(jar.header()).toBe('XSRF-TOKEN=abc%3D; enviashalom_session=s1');
    jar.update(['enviashalom_session=s2; path=/', 'XSRF-TOKEN=deleted; Max-Age=0']);
    expect(jar.toJSON()).toEqual({ enviashalom_session: 's2' });
    expect(new CookieJar(jar.toJSON()).get('enviashalom_session')).toBe('s2');
  });
});

describe('ShalomShipmentSchema', () => {
  const errors = (over: Record<string, unknown>) => {
    const r = ShalomShipmentSchema.safeParse({ ...shipment(), ...over });
    return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
  };

  it('pone valores por defecto', () => {
    const dto = shipment();
    expect(dto.quantity).toBe(1);
    expect(dto.payer).toBe('sender');
  });

  it('pide peso o medidas para otra medida', () => {
    expect(errors({ package: 'custom' })).toContain('weightKg');
    expect(errors({ package: 'custom', weightKg: 3 })).toEqual([]);
    expect(errors({ package: 'custom', lengthCm: 30, widthCm: 20, heightCm: 10 })).toEqual([]);
  });

  it('otra medida: cada lado hasta 150 cm y el peso hasta 500 kg, como Shalom Pro', () => {
    expect(errors({ package: 'custom', weightKg: 21, lengthCm: 150, widthCm: 150, heightCm: 150 })).toEqual([]);
    expect(errors({ package: 'custom', weightKg: 21, lengthCm: 60, widthCm: 151, heightCm: 35 })).toEqual(['widthCm']);
    expect(errors({ package: 'custom', weightKg: 501 })).toEqual(['weightKg']);
  });

  it('pasa las medidas de cm a metros, que es lo que espera Shalom Pro', () => {
    expect(cmToMeters(40)).toBe(0.4);
    expect(cmToMeters(35.4)).toBe(0.35);
    expect(cmToMeters(150)).toBe(1.5);
    expect(cmToMeters(0.3)).toBe(0.01);
    expect(cmToMeters(undefined)).toBe('');
  });

  it('la cotización valida la ruta y el bulto igual, sin destinatario', () => {
    const quoteErrors = (body: Record<string, unknown>) => {
      const r = ShalomShipmentQuoteSchema.safeParse({ origin: '220', destination: '7', ...body });
      return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
    };
    expect(quoteErrors({ package: 'custom', weightKg: 22, lengthCm: 60, widthCm: 40, heightCm: 35 })).toEqual([]);
    expect(quoteErrors({ package: 'custom' })).toContain('weightKg');
    expect(quoteErrors({ package: 'xs', destination: '220' })).toContain('destination');
    expect(quoteErrors({ package: 'xl' })).toContain('package');
  });

  it('pide apellidos salvo para RUC', () => {
    const recipient = { document: '12345678', name: 'MARIA', phone: '987654321' };
    expect(errors({ recipient })).toEqual(['recipient.paternalSurname', 'recipient.maternalSurname']);
    expect(errors({ recipient: { ...recipient, document: '20123456789', name: 'MI EMPRESA SAC' } })).toEqual([]);
    expect(errors({ recipient: { ...recipient, document: '30123456789' } })).toContain('recipient.document');
  });

  it('rechaza claves débiles', () => {
    expect(errors({ securityCode: '1234' })).toEqual(['securityCode']);
    expect(errors({ securityCode: '7777' })).toEqual(['securityCode']);
    expect(errors({ securityCode: '4821' })).toEqual([]);
    expect(errors({ destination: '220' })).toEqual(['destination']);
  });

  it('la declaración jurada va sola, sin guías de remisión, y solo con las opciones de Shalom Pro', () => {
    expect(errors({ declaration: 'clothes', referralGuides: undefined })).toEqual([]);
    expect(errors({ declaration: 'tools', referralGuides: [{ series: 'T001', number: '45' }] })).toEqual([]);
    // Con RUC de un lado no se manda, pero tampoco se rechaza: la guía sale sin ella.
    expect(errors({ declaration: 'shoes', recipient: { document: '20123456789', name: 'MI EMPRESA SAC', phone: '987654321' } })).toEqual([]);
    // "Articulos de uso personal" ya no está entre las opciones del portal.
    const r = ShalomShipmentSchema.safeParse({ ...shipment(), declaration: 'personal' });
    expect(r.success ? [] : r.error.issues.map((i) => [i.path.join('.'), i.message])).toEqual([['declaration', expect.stringContaining('clothes (Ropa (Uso personal))')]]);
  });

  it('Cobro Seguro: monto hasta S/2000 con 2 decimales, 1 paquete y hasta el Paquete L', () => {
    expect(errors({ collectAmount: 150.5 })).toEqual([]);
    expect(errors({ collectAmount: 2000 })).toEqual([]);
    expect(errors({ collectAmount: 19.99 })).toEqual([]);
    expect(errors({ collectAmount: 0 })).toEqual(['collectAmount']);
    expect(errors({ collectAmount: 2000.01 })).toEqual(['collectAmount']);
    expect(errors({ collectAmount: 10.555 })).toEqual(['collectAmount']);
    expect(errors({ collectAmount: '150' })).toEqual(['collectAmount']);
    expect(errors({ collectAmount: 100, quantity: 2 })).toEqual(['quantity']);
    expect(errors({ collectAmount: 100, package: 'custom', weightKg: 3 })).toEqual(['package']);
    // Sin Cobro Seguro, varios bultos y otra medida siguen valiendo.
    expect(errors({ quantity: 2, package: 'custom', weightKg: 3 })).toEqual([]);
  });

  it('acepta el identificador de la cuenta (id del negocio) y rechaza otros caracteres', () => {
    expect(errors({ account: 'tienda-2' })).toEqual([]);
    expect(errors({ account: 'a1b2.c3_D4' })).toEqual([]);
    expect(errors({ account: 'a/b' })).toEqual(['account']);
    expect(errors({ account: '-x' })).toEqual(['account']);
    expect(errors({ account: 'x'.repeat(65) })).toEqual(['account']);
  });

  it('genera claves válidas', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateSecurityCode();
      expect(code).toMatch(/^\d{4}$/);
      expect(ShalomShipmentSchema.safeParse({ ...shipment(), securityCode: code }).success).toBe(true);
    }
  });
});

describe('senderOf', () => {
  it('lee persona o empresa del perfil', () => {
    expect(senderOf({ success: true, message: '', data: { person: { document: '44556677', name: 'JUAN', last_name: 'RAMOS', sur_name: 'DIAZ', phone: '912345678' } } })).toMatchObject({
      document: '44556677',
      documentType: 'DNI',
      name: 'JUAN',
      paternalSurname: 'RAMOS',
      maternalSurname: 'DIAZ',
      phone: '912345678',
    });
    expect(senderOf({ data: { company: { number_document: '20123456789', legal_name: 'TIENDA SAC' }, phone: '999888777' } })).toMatchObject({
      documentType: 'RUC',
      name: 'TIENDA SAC',
      paternalSurname: '',
      phone: '999888777',
    });
    expect(senderOf({ data: {} })).toBeNull();
  });
});

describe('declarationOf', () => {
  const ruc = { document: '20123456789', name: 'MI EMPRESA SAC', phone: '987654321' };

  it('entre personas naturales la pide, como el portal', () => {
    expect(declarationOf(shipment({ declaration: 'toys' }), '44556677')).toBe('toys');
    expect(() => declarationOf(shipment({ declaration: undefined }), '44556677')).toThrow(BadRequestException);
    expect(() => declarationOf(shipment({ declaration: undefined }), '44556677')).toThrow(/declaration: .*clothes \(Ropa \(Uso personal\)\)/);
    // CE y pasaporte también son persona natural.
    expect(() => declarationOf(shipment({ declaration: undefined, recipient: { ...ruc, document: '123456789', paternalSurname: 'A', maternalSurname: 'B' } }), '44556677')).toThrow(BadRequestException);
  });

  it('con RUC de un lado no la manda, aunque venga', () => {
    expect(declarationOf(shipment({ declaration: 'clothes', recipient: ruc }), '44556677')).toBeNull();
    expect(declarationOf(shipment({ declaration: undefined, recipient: ruc }), '44556677')).toBeNull();
    expect(declarationOf(shipment({ declaration: 'clothes' }), '20123456789')).toBeNull();
    expect(declarationOf(shipment({ declaration: undefined }), '10445566771')).toBeNull();
  });
});

describe('buildServiceOrder', () => {
  const base = {
    origin: { ter_id: 220 },
    destination: { ter_id: 7 },
    product: { id: 5, title: 'Caja Paquete XS', content: 'Hasta 2 kg' },
    price: 12,
    sender: { document: '44556677', documentType: 'DNI' as const, name: 'JUAN', paternalSurname: 'RAMOS', maternalSurname: 'DIAZ', phone: '912345678', email: null },
    recipientUuid: 'uuid-1',
    securityCode: '4821',
    declaration: null,
  };

  it('arma el cuerpo del formulario "Envía ya"', () => {
    const body = buildServiceOrder({ ...base, dto: shipment({ referralGuides: [{ series: 'T001', number: '45' }] }), declaration: 'clothes' });
    expect(body).toMatchObject({
      origen: 220,
      destino: 7,
      tipo_pago: 'REMITENTE',
      tipo_producto: 5,
      tipo_producto_json: { value: 12, name: 'Caja Paquete XS', detalle: 'Hasta 2 kg' },
      cantidad: 1,
      peso: '',
      costo: 12,
      destinatario_uuid: 'uuid-1',
      remitente_nombre: 'JUAN',
      remitente_apellido_paterno: 'RAMOS',
      clave: '4821',
      aereo: 0,
      grrs: '[{"guide":"45","series":"T001"}]',
      declaracion_jurada: 'Ropa (Uso personal)',
    });
    expect(buildServiceOrder({ ...base, dto: shipment() })).toMatchObject({ grrs: '[]', declaracion_jurada: '' });
  });

  it('marca el destino aéreo con 0 y manda las medidas de otra medida', () => {
    const body = buildServiceOrder({ ...base, dto: shipment({ air: true, payer: 'recipient', package: 'custom', weightKg: 3, lengthCm: 30, widthCm: 20, heightCm: 10 }) });
    expect(body).toMatchObject({ destino: '07', aereo: 1, tipo_pago: 'DESTINATARIO', peso: 3, largo: 0.3, ancho: 0.2, alto: 0.1 });
  });

  it('Cobro Seguro: el monto a cobrar va en servicio_cobranza_costo, como el texto del campo del portal', () => {
    expect(buildServiceOrder({ ...base, dto: shipment() })).toMatchObject({ servicio_cobranza: 0, servicio_cobranza_costo: 0 });
    expect(buildServiceOrder({ ...base, dto: shipment({ collectAmount: 150.5 }) })).toMatchObject({ servicio_cobranza: 1, servicio_cobranza_costo: '150.5' });
    expect(buildServiceOrder({ ...base, dto: shipment({ collectAmount: 80 }) })).toMatchObject({ servicio_cobranza: 1, servicio_cobranza_costo: '80' });
  });
});

describe('secureCollectionStatusOf', () => {
  const me = (collection?: unknown) => ({ success: true, message: '', data: { person: { document: '44556677' }, ...(collection === undefined ? {} : { collection_management: collection }) } });

  it('lee el estado del Cobro Seguro del perfil, como el portal (2 aprobado, 3 denegado, otro en revisión)', () => {
    expect(secureCollectionStatusOf(me({ authorization_status: 2 }))).toBe('approved');
    expect(secureCollectionStatusOf(me({ authorization_status: '2' }))).toBe('approved');
    expect(secureCollectionStatusOf(me({ authorization_status: 3 }))).toBe('denied');
    expect(secureCollectionStatusOf(me({ authorization_status: 0 }))).toBe('pending');
    expect(secureCollectionStatusOf(me({ authorization_status: 1 }))).toBe('pending');
    expect(secureCollectionStatusOf(me(null))).toBe('not_registered');
    expect(secureCollectionStatusOf(me())).toBeNull();
  });
});

/** Shalom Pro simulado: rutas de /api/v1 y conteo de logins. */
function fakePro(
  opts: {
    recipientExists?: boolean;
    expireFirst?: string;
    lists?: Partial<Record<'transit' | 'pending' | 'history', any[]>>;
    /** `collection_management` del perfil (sin la clave si no se indica). */
    collection?: Record<string, unknown> | null;
    /** Respuesta de validar-servicio-cobranza. */
    validate?: { success: boolean; message: string };
  } = {},
) {
  const calls: Array<{ path: string; body: unknown; session?: string }> = [];
  let logins = 0;
  // Reloj que avanza 1 s por evento: el orden de conexiones y guías se distingue.
  let clock = Date.now();
  const tick = () => new Date((clock += 1000));
  // Como Shalom Pro: { success, message, data: { success, message, data: { items, meta } } }.
  const list = (items: any[] = []) => () => ({ success: true, message: 'Lista', data: { success: true, message: 'Lista', data: { items, meta: { current_page: 1, last_page: 1, per_page: 50, total: items.length } } } });
  let expire = opts.expireFirst;
  const routes: Record<string, (body: any) => unknown> = {
    '/auth/me': () => ({
      success: true,
      message: 'ok',
      data: {
        person: { document: '44556677', name: 'JUAN', last_name: 'RAMOS', sur_name: 'DIAZ', phone: '912345678' },
        ...('collection' in opts ? { collection_management: opts.collection } : {}),
      },
    }),
    '/envia_ya/service_order/validar-servicio-cobranza': () => opts.validate ?? { success: true, message: 'OK' },
    '/envia_ya/terminals': () => ({
      Map: [
        { ter_id: 220, lugar_over: 'Malvinas', origen: 1, destino: 1, ter_habilitado_OS: 1, ter_aereo: 1 },
        { ter_id: 7, lugar_over: 'Av Parra 379', origen: 1, destino: 1, ter_habilitado_OS: 1, ter_aereo: 1, origenes_aereos: [220] },
        { ter_id: 9, lugar_over: 'Solo recibe', origen: 0, destino: 1, ter_habilitado_OS: 1, ter_aereo: 0 },
      ],
    }),
    '/envia_ya/products': () => ({ success: true, data: [{ id: 3, title: 'Sobre' }, { id: 5, title: 'Caja Paquete XS', content: 'Hasta 2 kg' }, { id: 9, title: 'Otra Medida' }] }),
    '/envia_ya/tariff/calculate': (b) => ({ success: true, data: { tariff: { sobre: 8, cajapaquetexs: String(b.destiny).startsWith('0') ? 25 : 12 }, price: 30, message: '' } }),
    '/service-orders/recipients/search': () => (opts.recipientExists ? { success: true, message: '', data: { uuid: 'uuid-old' } } : { success: false, message: 'No encontrado', data: null }),
    '/service-orders/recipients/save': () => ({ success: true, message: '', data: { uuid: 'uuid-new' } }),
    '/envia_ya/service_order/save': () => ({ success: true, data: { guia: '87654321', serie: 'B001', codigo: 'XK29', ose_id: 999001, precio: '12.00' } }),
    '/rotulo/token': () => ({ url: 'https://pro.shalom.pe/storage/rotulo-999001.pdf' }),
    '/ticket-pdf/token': () => ({ success: true, message: '', data: { token: 'tk' } }),
    '/service-orders/shipments/tracking': list(opts.lists?.transit),
    '/service-orders/shipments/pending-approval': list(opts.lists?.pending),
    '/service-orders/shipments/history': list(opts.lists?.history),
  };
  const respond = (path: string, body: unknown, jar?: CookieJar) => {
    calls.push({ path, body, session: jar?.get('enviashalom_session') });
    const route_ = path.split('?')[0];
    if (expire === route_) {
      expire = undefined;
      throw new ShalomProSessionExpired();
    }
    const route = routes[route_];
    if (!route) throw new Error(`ruta inesperada ${path}`);
    return route(body);
  };
  const client = {
    login: async () => {
      logins++;
      return new CookieJar({ enviashalom_session: `s${logins}`, 'XSRF-TOKEN': 'x' });
    },
    call: async (jar: CookieJar, _m: string, path: string, body?: unknown) => respond(path, body, jar),
    request: async (jar: CookieJar, _m: string, path: string, body?: unknown) => {
      const res = respond(path, body, jar) as { success?: boolean };
      return { status: res.success === false ? 404 : 200, body: res };
    },
    download: async (jar: CookieJar, url: string) => {
      calls.push({ path: 'download', body: url, session: jar.get('enviashalom_session') });
      return { data: Buffer.from('%PDF-1.4'), contentType: 'application/pdf' };
    },
  } as unknown as ShalomProClient;

  // Cuentas por `${userId}/${ref}`, como la llave (user_id, ref) de la tabla.
  const rows = new Map<string, any>();
  const shipments = new Map<string, any>();
  const history: any[] = [];
  let seq = 0;
  const id = (where: any) => {
    // Como Prisma: la llave compuesta solo acepta user_id y ref (otro campo es un error).
    const extra = Object.keys(where.userId_ref).filter((k) => k !== 'userId' && k !== 'ref');
    if (extra.length) throw new Error(`Unknown argument \`${extra[0]}\``);
    return `${where.userId_ref.userId}/${where.userId_ref.ref}`;
  };
  const ofUser = (userId: string) => [...rows.values()].filter((r) => r.userId === userId).sort((a, b) => a.createdAt - b.createdAt);
  const prisma = {
    enabled: true,
    shalomProConnection: {
      create: async ({ data }: any) => history.push({ createdAt: tick(), ...data }),
      count: async ({ where }: any) => history.filter((h) => h.userId === where.userId && h.ref === where.ref).length,
      findMany: async ({ where }: any) =>
        history.filter((h) => (!where.userId || h.userId === where.userId) && (!where.action || h.action === where.action) && (!where.createdAt?.gte || h.createdAt >= where.createdAt.gte)).sort((a, b) => a.createdAt - b.createdAt),
    },
    shalomProShipment: {
      upsert: async ({ where, create }: any) => {
        shipments.set(where.oseId, { createdAt: tick(), ...create });
        return create;
      },
      findUnique: async ({ where }: any) => shipments.get(where.oseId) ?? null,
      findMany: async ({ where }: any = {}) => [...shipments.values()].filter((x) => !where?.userId || x.userId === where.userId).reverse(),
    },
    shalomProAccount: {
      findUnique: async ({ where }: any) => rows.get(id(where)) ?? null,
      findFirst: async ({ where }: any) => ofUser(where.userId)[0] ?? null,
      findMany: async ({ where, take }: any = {}) => (where?.userId ? ofUser(where.userId) : [...rows.values()]).slice(0, take),
      count: async ({ where }: any) => ofUser(where.userId).length,
      upsert: async ({ where, create, update }: any) => {
        const now = new Date(Date.UTC(2026, 10, 20) + seq++);
        const row = rows.has(id(where)) ? { ...rows.get(id(where)), ...update, updatedAt: now } : { ...create, createdAt: now, updatedAt: now };
        rows.set(id(where), row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const row = { ...rows.get(id(where)), ...data };
        rows.set(id(where), row);
        return row;
      },
      delete: async ({ where }: any) => rows.delete(id(where)),
    },
  } as unknown as PrismaService;
  const secrets = new SecretBox({ sunat: { secretsKey: 'k'.repeat(32) } } as unknown as AppConfig);
  const guides = new ShalomGuideCache({ enabled: false } as unknown as PrismaService);
  const service = new ShalomProService(client, prisma, secrets, guides);
  return { service, calls, rows, history, shipments, secrets, guides, logins: () => logins, paths: () => calls.map((c) => c.path) };
}

describe('ShalomProService', () => {
  it('conecta la cuenta: guarda la contraseña y la sesión cifradas', async () => {
    const pro = fakePro();
    const view = await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
    expect(view).toMatchObject({ email: 'ventas@tienda.pe', sender: { document: '44556677', name: 'JUAN' } });
    const row = pro.rows.get('user-1/default');
    expect(row.password).not.toContain('secreta');
    expect(pro.secrets.open(row.password)).toBe('secreta');
    expect(JSON.parse(pro.secrets.open(row.session))).toEqual({ enviashalom_session: 's1', 'XSRF-TOKEN': 'x' });
    expect(view).not.toHaveProperty('password');
  });

  it('cotiza otra medida con la tarifa de Shalom Pro, sin crear la guía', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
    const dto = ShalomShipmentQuoteSchema.parse({ origin: '220', destination: '7', package: 'custom', weightKg: 22, lengthCm: 60, widthCm: 40, heightCm: 35 });
    const quote = await pro.service.quoteShipment('user-1', dto);
    expect(quote).toEqual({
      account: 'default',
      service: 'ground',
      package: 'custom',
      weightKg: 22,
      lengthCm: 60,
      widthCm: 40,
      heightCm: 35,
      price: 30,
      currency: 'PEN',
      origin: { code: '220', name: 'MALVINAS' },
      destination: { code: '7', name: 'AV PARRA 379' },
    });
    expect(pro.calls.find((c) => c.path === '/envia_ya/tariff/calculate')?.body).toEqual({ origin: 220, destiny: 7, width: 0.4, height: 0.35, length: 0.6, weight: 22 });
    expect(pro.paths()).not.toContain('/envia_ya/service_order/save');
  });

  it('cotiza un tamaño de caja (aéreo) y valida la ruta como al crear', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
    const quote = await pro.service.quoteShipment('user-1', ShalomShipmentQuoteSchema.parse({ origin: '220', destination: '7', package: 'xs', air: true }));
    expect(quote).toMatchObject({ service: 'air', package: 'xs', price: 25, weightKg: null });
    await expect(pro.service.quoteShipment('user-1', ShalomShipmentQuoteSchema.parse({ origin: '9', destination: '7', package: 'xs' }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('pide conectar la cuenta antes de crear guías', async () => {
    await expect(fakePro().service.createShipment('nadie', shipment())).rejects.toBeInstanceOf(NotFoundException);
  });

  it('crea la guía con un destinatario nuevo y la deja lista para rastrear sin captcha', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
    const result = await pro.service.createShipment('user-1', shipment({ securityCode: '4821' }));
    expect(result).toMatchObject({
      account: 'default',
      orderNumber: '87654321',
      series: 'B001',
      orderCode: 'XK29',
      securityCode: '4821',
      oseId: '999001',
      price: 12,
      service: 'ground',
      origin: { code: '220', name: 'MALVINAS' },
      destination: { code: '7', name: 'AV PARRA 379' },
      recipient: { document: '12345678', alreadyRegistered: false },
      label: '/v1/shalom/shipments/999001/label',
    });
    expect(result.declaration).toBe('clothes');
    const save = pro.calls.find((c) => c.path === '/envia_ya/service_order/save')?.body as Record<string, unknown>;
    expect(save).toMatchObject({
      origen: 220,
      destino: 7,
      tipo_producto: 5,
      costo: 12,
      destinatario_uuid: 'uuid-new',
      clave: '4821',
      remitente_telefono: '912345678',
      grrs: '[]',
      declaracion_jurada: 'Ropa (Uso personal)',
    });
    expect(pro.calls.find((c) => c.path === '/service-orders/recipients/save')?.body).toEqual({
      document: '12345678',
      first_name: 'MARIA',
      last_name: 'PEREZ',
      surname: 'GOMEZ',
      email: '',
      phone: '987654321',
    });
    expect(await pro.guides.find(await guideKey('87654321', 'XK29'))).toEqual({ oseId: '999001', transitTime: null, goneAt: null });
    expect(pro.logins()).toBe(1);
  });

  it('usa el destinatario que Shalom ya tiene y el celular del remitente que se mande', async () => {
    const pro = fakePro({ recipientExists: true });
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    const result = await pro.service.createShipment('user-1', shipment({ senderPhone: '955555555', air: true }));
    expect(result.recipient.alreadyRegistered).toBe(true);
    expect(pro.paths()).not.toContain('/service-orders/recipients/save');
    const save = pro.calls.find((c) => c.path === '/envia_ya/service_order/save')?.body as Record<string, unknown>;
    expect(save).toMatchObject({ destinatario_uuid: 'uuid-old', remitente_telefono: '955555555', destino: '07', aereo: 1, costo: 25 });
    expect(result.securityCode).toMatch(/^\d{4}$/);
  });

  it('después de cada guía guarda en la base la sesión renovada (para otras instancias)', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    const before = pro.rows.get('user-1/default').session;
    await pro.service.createShipment('user-1', shipment());
    await new Promise((r) => setTimeout(r, 0));
    expect(pro.rows.get('user-1/default').session).not.toBe(before);
  });

  it('si la sesión venció, entra de nuevo y reintenta una vez', async () => {
    const pro = fakePro({ expireFirst: '/envia_ya/terminals' });
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    const result = await pro.service.createShipment('user-1', shipment());
    expect(result.oseId).toBe('999001');
    expect(pro.logins()).toBe(2);
    expect(JSON.parse(pro.secrets.open(pro.rows.get('user-1/default').session))).toMatchObject({ enviashalom_session: 's2' });
  });

  it('sin declaración jurada entre personas naturales responde 400 sin registrar nada', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await expect(pro.service.createShipment('user-1', shipment({ declaration: undefined }))).rejects.toThrow(/Shalom Pro pide la declaración jurada/);
    expect(pro.paths()).not.toContain('/service-orders/recipients/save');
    expect(pro.paths()).not.toContain('/envia_ya/service_order/save');
    // A una empresa (RUC) sale sin ella, como en el portal.
    const company = { document: '20123456789', name: 'MI EMPRESA SAC', phone: '987654321' };
    const result = await pro.service.createShipment('user-1', shipment({ declaration: 'clothes', recipient: company }));
    expect(result.declaration).toBeNull();
    expect(pro.calls.find((c) => c.path === '/envia_ya/service_order/save')?.body).toMatchObject({ declaracion_jurada: '' });
  });

  it('valida la ruta con las agencias de Shalom Pro antes de registrar', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await expect(pro.service.createShipment('user-1', shipment({ origin: '9' }))).rejects.toThrow(/no despacha/);
    await expect(pro.service.createShipment('user-1', shipment({ destination: '9', air: true }))).rejects.toThrow(/no recibe envíos aéreos/);
    await expect(pro.service.createShipment('user-1', shipment({ destination: '404' }))).rejects.toBeInstanceOf(BadRequestException);
    expect(pro.paths()).not.toContain('/envia_ya/service_order/save');
  });

  describe('Cobro Seguro', () => {
    const VALIDATE = '/envia_ya/service_order/validar-servicio-cobranza';

    it('con la cuenta aprobada pregunta a Shalom como el portal y manda el monto en la guía', async () => {
      const pro = fakePro({ collection: { authorization_status: 2 } });
      await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
      const result = await pro.service.createShipment('user-1', shipment({ collectAmount: 150.5 }));
      expect(result.collectAmount).toBe(150.5);
      expect(pro.calls.find((c) => c.path === '/envia_ya/service_order/save')?.body).toMatchObject({ servicio_cobranza: 1, servicio_cobranza_costo: '150.5' });
      // Se valida antes de registrar al destinatario.
      expect(pro.paths().indexOf(VALIDATE)).toBeLessThan(pro.paths().indexOf('/service-orders/recipients/save'));
    });

    it('sin collectAmount no pregunta y la guía sale sin Cobro Seguro', async () => {
      const pro = fakePro({ collection: { authorization_status: 2 } });
      await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
      const result = await pro.service.createShipment('user-1', shipment());
      expect(result.collectAmount).toBeNull();
      expect(pro.paths()).not.toContain(VALIDATE);
      expect(pro.calls.find((c) => c.path === '/envia_ya/service_order/save')?.body).toMatchObject({ servicio_cobranza: 0, servicio_cobranza_costo: 0 });
    });

    it('en revisión o denegado responde 400 sin registrar nada (ni preguntar)', async () => {
      for (const [status, message] of [
        [0, /en revisión/],
        [3, /no aprobó el Cobro Seguro/],
      ] as const) {
        const pro = fakePro({ collection: { authorization_status: status } });
        await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
        const err = await pro.service.createShipment('user-1', shipment({ collectAmount: 100 })).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(UpstreamError);
        expect((err as UpstreamError).getStatus()).toBe(400);
        expect((err as UpstreamError).message).toMatch(message);
        expect(pro.paths()).not.toContain(VALIDATE);
        expect(pro.paths()).not.toContain('/service-orders/recipients/save');
        expect(pro.paths()).not.toContain('/envia_ya/service_order/save');
      }
    });

    it('si Shalom no lo deja (p. ej. nunca lo activó) responde 400 con su motivo y cómo activarlo', async () => {
      const pro = fakePro({ collection: null, validate: { success: false, message: 'Debe activar el servicio de Cobro Seguro.' } });
      await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
      const err = await pro.service.createShipment('user-1', shipment({ collectAmount: 100 })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UpstreamError);
      expect((err as UpstreamError).getStatus()).toBe(400);
      expect((err as UpstreamError).message).toMatch(/Debe activar el servicio de Cobro Seguro\. Se activa una vez en https:\/\/pro\.shalom\.pe\/cobroseguro/);
      expect(pro.paths()).not.toContain('/envia_ya/service_order/save');
    });

    it('GET secure-collection: el estado del perfil y lo que responde Shalom', async () => {
      const approved = fakePro({ collection: { authorization_status: 2 } });
      await approved.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
      expect(await approved.service.secureCollection('user-1')).toEqual({
        account: 'default',
        status: 'approved',
        enabled: true,
        message: null,
        maxAmount: 2000,
        commissionRate: 0.05,
        activateUrl: 'https://pro.shalom.pe/cobroseguro',
      });
      const never = fakePro({ collection: null, validate: { success: false, message: 'Debe activar el servicio.' } });
      await never.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
      expect(await never.service.secureCollection('user-1')).toMatchObject({ status: 'not_registered', enabled: false, message: 'Debe activar el servicio.' });
      await expect(never.service.secureCollection('user-1', 'otra')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('entrega rótulo y ticket solo de las guías que ese cliente creó', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await pro.service.connect('user-2', { email: 'c@d.pe', password: 'y' });
    const { oseId } = await pro.service.createShipment('user-1', shipment());
    expect((await pro.service.document('user-1', oseId, 'label')).contentType).toBe('application/pdf');
    await pro.service.document('user-1', oseId, 'ticket');
    expect(pro.calls.filter((c) => c.path === 'download').map((c) => c.body)).toEqual([
      'https://pro.shalom.pe/storage/rotulo-999001.pdf',
      '/api/v1/ticket-pdf/999001?token=tk&inline=1',
    ]);
    expect(pro.calls.find((c) => c.path === '/rotulo/token')?.body).toEqual({ ose_id: 999001 });
    await expect(pro.service.document('user-2', oseId, 'label')).rejects.toBeInstanceOf(NotFoundException);
    await expect(pro.service.document('user-1', '999002', 'label')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('desconecta la cuenta', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await pro.service.disconnect('user-1');
    expect(pro.rows.has('user-1/default')).toBe(false);
    await expect(pro.service.account('user-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('historial de cuentas: cada conexión y desconexión, con huellas (sin correo ni documento)', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    // Una cuenta conectada antes de que existiera el historial.
    pro.history.length = 0;
    const since = pro.rows.get('user-1/default').createdAt;
    await pro.service.connect('user-1', { email: 'Otra@B.pe', password: 'y' });
    await pro.service.connect('user-1', { email: 'otra@b.pe ', password: 'z' });
    await pro.service.disconnect('user-1');
    expect(pro.history.map((h) => h.action)).toEqual(['connect', 'connect', 'connect', 'disconnect']);
    // La anterior al historial queda primero, con la fecha en que se conectó.
    expect(pro.history[0].createdAt).toEqual(since);
    const [a, b, b2, out] = pro.history.map((h) => h.accountHash);
    expect(a).not.toBe(b); // otro correo: otra cuenta
    expect(b2).toBe(b); // el mismo correo (mayúsculas y espacios aparte)
    expect(out).toBe(b);
    expect(pro.history[0].senderHash).toBe(pro.history[1].senderHash); // el mismo remitente (mismo documento)
    expect(pro.history[0].senderHash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(pro.history)).not.toMatch(/a@b\.pe|otra@b\.pe|44556677/i);
  });

  it('con un plan sin varias cuentas: reconecta la misma cuenta, pero no conecta otra', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await pro.service.connect('user-1', { email: 'otra@b.pe', password: 'y' });
    expect(pro.rows.get('user-1/default').email).toBe('otra@b.pe');
    await expect(pro.service.connect('user-1', { email: 'c@d.pe', password: 'z' }, 'tienda-2', PRO_ACCOUNTS_LIMIT.base)).rejects.toThrow(/planes Plataforma \(hasta 20, ampliable de 10 en 10 hasta 50\) y Empresarial/);
    // Se rechaza antes de entrar a Shalom (sin captcha).
    expect(pro.logins()).toBe(2);
  });

  it('con un plan de 1 cuenta no rota negocios: hasta 2 cuentas distintas en 30 días', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await pro.service.connect('user-1', { email: 'b@b.pe', password: 'y' });
    // Volver a la primera: siguen siendo 2 distintas.
    await pro.service.connect('user-1', { email: 'A@b.pe ', password: 'x' });
    await expect(pro.service.connect('user-1', { email: 'c@b.pe', password: 'z' })).rejects.toThrow(/ya conectaste 2 distintas.*plan Plataforma/);
    // Se frena antes de entrar a Shalom (sin captcha) y la cuenta conectada sigue igual.
    expect(pro.logins()).toBe(3);
    expect(pro.rows.get('user-1/default').email).toBe('A@b.pe ');
    // Desconectar y conectar otra tampoco sirve para saltarlo.
    await pro.service.disconnect('user-1');
    await expect(pro.service.connect('user-1', { email: 'c@b.pe', password: 'z' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('pasado el tope (rotaba negocios antes de la regla) no cambia de cuenta, pero reconecta la misma', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'n1@b.pe', password: 'x' });
    for (const n of [2, 3, 4]) pro.history.push({ userId: 'user-1', ref: 'default', action: 'connect', createdAt: new Date(), accountHash: `h${n}` });
    await pro.service.connect('user-1', { email: 'n1@b.pe', password: 'clave-nueva' });
    await expect(pro.service.connect('user-1', { email: 'n2@b.pe', password: 'x' })).rejects.toThrow(/ya conectaste 4 distintas/);
    // Las conexiones de hace más de 30 días no cuentan.
    for (const h of pro.history) h.createdAt = new Date(Date.now() - 31 * 86_400_000);
    await pro.service.connect('user-1', { email: 'n2@b.pe', password: 'x' });
    expect(pro.rows.get('user-1/default').email).toBe('n2@b.pe');
  });

  it('con Plataforma: 20 cuentas y margen de 5 para reemplazos en 30 días', async () => {
    expect(proAccountsPerWindow(PRO_ACCOUNTS_LIMIT.base)).toBe(2);
    expect(proAccountsPerWindow(PRO_ACCOUNTS_LIMIT.plataforma)).toBe(25);
    expect(proAccountsPerWindow(PRO_ACCOUNTS_LIMIT.empresarial)).toBe(125);
    const pro = fakePro();
    const limit = PRO_ACCOUNTS_LIMIT.plataforma;
    for (let i = 1; i <= 20; i++) await pro.service.connect('user-1', { email: `n${i}@b.pe`, password: 'x' }, `tienda-${i}`, limit);
    // Reemplazar la cuenta de un negocio 5 veces entra en el margen; la sexta no.
    for (let i = 21; i <= 25; i++) await pro.service.connect('user-1', { email: `n${i}@b.pe`, password: 'x' }, 'tienda-1', limit);
    await expect(pro.service.connect('user-1', { email: 'n26@b.pe', password: 'x' }, 'tienda-1', limit)).rejects.toThrow(/suma 10 cuentas más por S\/20 al mes \(hasta 50\).*plan Empresarial \(hasta 100\)/);
    // Volver a una cuenta que ya usó no suma.
    await pro.service.connect('user-1', { email: 'n1@b.pe', password: 'x' }, 'tienda-1', limit);
  });

  it('la lista de cuentas se lee de la base una vez y se renueva al conectar o desconectar', async () => {
    const pro = fakePro();
    const limit = PRO_ACCOUNTS_LIMIT.plataforma;
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' }, 'tienda-a', limit);
    const prisma = (pro.service as any).prisma;
    let reads = 0;
    const findMany = prisma.shalomProAccount.findMany;
    prisma.shalomProAccount.findMany = (args: any) => (reads++, findMany(args));

    // Un cliente que la pide antes de cada guía, cada pocos minutos: una sola lectura.
    for (let i = 0; i < 5; i++) expect((await pro.service.accounts('user-1')).map((a) => a.account)).toEqual(['tienda-a']);
    expect(reads).toBe(1);

    await pro.service.connect('user-1', { email: 'b@b.pe', password: 'y' }, 'tienda-b', limit);
    reads = 0;
    expect((await pro.service.accounts('user-1')).map((a) => a.account)).toEqual(['tienda-a', 'tienda-b']);
    await pro.service.disconnect('user-1', 'tienda-a');
    expect((await pro.service.accounts('user-1')).map((a) => a.account)).toEqual(['tienda-b']);
    expect(reads).toBe(2);
    // Lo que recibe el cliente es una copia: cambiarla no toca la lista guardada.
    (await pro.service.accounts('user-1'))[0].account = 'otra';
    expect((await pro.service.accounts('user-1'))[0].account).toBe('tienda-b');
  });

  it('con varias cuentas crea cada guía con la que se indica y pide sus PDFs con la misma', async () => {
    const pro = fakePro();
    const limit = PRO_ACCOUNTS_LIMIT.empresarial;
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' }, 'tienda-a', limit);
    await pro.service.connect('user-1', { email: 'b@b.pe', password: 'y' }, 'tienda-b', limit);
    expect((await pro.service.accounts('user-1')).map((a) => [a.account, a.email])).toEqual([
      ['tienda-a', 'a@b.pe'],
      ['tienda-b', 'b@b.pe'],
    ]);

    await expect(pro.service.createShipment('user-1', shipment(), limit)).rejects.toThrow(/indica con cuál.*tienda-a, tienda-b/);
    await expect(pro.service.createShipment('user-1', shipment({ account: 'tienda-c' }), limit)).rejects.toBeInstanceOf(NotFoundException);

    const b = await pro.service.createShipment('user-1', shipment({ account: 'tienda-b' }), limit);
    expect(b.account).toBe('tienda-b');
    expect(pro.calls.find((c) => c.path === '/envia_ya/service_order/save')?.session).toBe('s2');

    pro.calls.length = 0;
    await pro.service.document('user-1', b.oseId, 'label');
    expect(pro.calls.find((c) => c.path === '/rotulo/token')?.session).toBe('s2');
    expect(pro.logins()).toBe(2);

    // Si se desconecta la cuenta de la guía, sus PDFs piden reconectarla (no usan otra cuenta).
    await pro.service.disconnect('user-1', 'tienda-b');
    await expect(pro.service.document('user-1', b.oseId, 'ticket')).rejects.toThrow(/tienda-b.*PUT \/v1\/shalom\/pro\/accounts\/tienda-b/);
    // Con una sola cuenta conectada ya no hace falta `account`.
    expect((await pro.service.createShipment('user-1', shipment(), limit)).account).toBe('tienda-a');
  });

  it('rótulo y ticket con `account`: usa esa cuenta (guías viejas que quedaron como default)', async () => {
    const pro = fakePro();
    const limit = PRO_ACCOUNTS_LIMIT.plataforma;
    // Antes: una sola cuenta, reconectada con otro correo antes de cada guía.
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    const old = await pro.service.createShipment('user-1', shipment(), limit);
    await pro.service.connect('user-1', { email: 'b@b.pe', password: 'y' });
    // Ahora: la cuenta del primer negocio conectada con su identificador.
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' }, 'tienda-a', limit);

    pro.calls.length = 0;
    await pro.service.document('user-1', old.oseId, 'label', 'tienda-a');
    expect(pro.calls.find((c) => c.path === '/rotulo/token')?.session).toBe('s3');
    // Sin `account`, la cuenta con la que quedó registrada (default).
    pro.calls.length = 0;
    await pro.service.document('user-1', old.oseId, 'label');
    expect(pro.calls.find((c) => c.path === '/rotulo/token')?.session).toBe('s2');

    await expect(pro.service.document('user-1', old.oseId, 'ticket', 'tienda-x')).rejects.toThrow(/No hay una cuenta de Shalom Pro conectada como "tienda-x"/);
    // Una guía ajena no se pide aunque se indique una cuenta propia.
    await expect(pro.service.document('user-2', old.oseId, 'label', 'tienda-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sin un plan con varias cuentas no crea guías si quedaron varias conectadas', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' }, 'tienda-a', PRO_ACCOUNTS_LIMIT.empresarial);
    await pro.service.connect('user-1', { email: 'b@b.pe', password: 'y' }, 'tienda-b', PRO_ACCOUNTS_LIMIT.empresarial);
    await expect(pro.service.createShipment('user-1', shipment({ account: 'tienda-a' }), PRO_ACCOUNTS_LIMIT.base)).rejects.toBeInstanceOf(ForbiddenException);
    expect(pro.paths()).not.toContain('/envia_ya/service_order/save');
  });

  it('si la cuenta se reconectó en otra instancia, usa la sesión nueva', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    const row = pro.rows.get('user-1/default');
    pro.rows.set('user-1/default', {
      ...row,
      email: 'nueva@b.pe',
      password: pro.secrets.seal('z'),
      session: pro.secrets.seal(JSON.stringify({ enviashalom_session: 'de-otra-instancia', 'XSRF-TOKEN': 'x' })),
    });
    await pro.service.createShipment('user-1', shipment());
    expect(pro.calls.find((c) => c.path === '/envia_ya/service_order/save')?.session).toBe('de-otra-instancia');
  });
});

describe('rastreo con la cuenta de Shalom Pro que creó la guía', () => {
  const isList = (p: string) => p.startsWith('/service-orders/shipments/');

  it('tras la carga del tick, rastrear no lee la base: ni para un cliente sin Shalom Pro ni para uno con guías', async () => {
    const pro = fakePro({ lists: { transit: [{ serviceOrderIdEmpresarial: 999001, guideNumber: '87654321', status: 'en_transito' }] } });
    await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
    await pro.service.createShipment('user-1', shipment());
    const fresh = new ShalomProService((pro.service as any).client, (pro.service as any).prisma, pro.secrets, pro.guides);
    await fresh.preloadOwnTracking();
    const prisma = (pro.service as any).prisma;
    const reads = [vi.spyOn(prisma.shalomProShipment, 'findMany'), vi.spyOn(prisma.shalomProAccount, 'findMany'), vi.spyOn(prisma.shalomProConnection, 'findMany')];
    expect(await fresh.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'found', oseId: '999001' });
    expect(await fresh.trackOwn('user-sin-pro', { orderNumber: '11111111' })).toEqual({ kind: 'not-own' });
    for (const r of reads) expect(r).not.toHaveBeenCalled();
  });

  it('la primera guía de un cliente que no tenía nada se rastrea igual (vuelve a mirar la base)', async () => {
    const pro = fakePro({ lists: { transit: [{ serviceOrderIdEmpresarial: 999001, guideNumber: '87654321', status: 'en_transito' }] } });
    await pro.service.preloadOwnTracking();
    await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
    await pro.service.createShipment('user-1', shipment());
    expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'found' });
  });

  it('la busca en las listas de la cuenta (sin captcha ni login) y reusa las listas 5 min', async () => {
    const pro = fakePro({ lists: { transit: [{ serviceOrderIdEmpresarial: 999001, guideNumber: '87654321', status: 'en_transito', destination: { name: 'AV PARRA 379' } }] } });
    await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
    await pro.service.createShipment('user-1', shipment());
    const r = await pro.service.trackOwn('user-1', { orderNumber: '87654321' });
    expect(r).toMatchObject({
      kind: 'found',
      oseId: '999001',
      tracking: { status: 'IN_TRANSIT', delivered: false, source: 'shalom-pro', destination: 'AV PARRA 379', events: [{ status: 'IN_TRANSIT', rawStatus: 'en_transito' }] },
    });
    expect(await pro.service.trackOwn('user-1', { oseId: '999001' })).toMatchObject({ kind: 'found' });
    expect(pro.paths().filter(isList)).toHaveLength(1);
    expect(pro.logins()).toBe(1); // solo el de conectar
  });

  it('vencida, la lista leída de la base sigue sirviendo fuera del tick y se relee con la base despierta', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-21T02:10:00Z'));
      const pro = fakePro({ lists: { transit: [{ serviceOrderIdEmpresarial: 999001, guideNumber: '87654321', status: 'en_transito' }] } });
      await pro.service.connect('user-1', { email: 'ventas@tienda.pe', password: 'secreta' });
      await pro.service.createShipment('user-1', shipment());
      expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'found' });
      // Si se releyera la base, la guía ya no sería suya.
      pro.shipments.clear();
      // 40 min después (la lista venció a los 30) y fuera de la ventana del tick: no lee la base.
      vi.setSystemTime(new Date('2026-12-21T02:50:00Z'));
      expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'found' });
      // En punto el tick todavía rastrea sin la base: tampoco la lee.
      vi.setSystemTime(new Date('2026-12-21T03:00:30Z'));
      expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'found' });
      // En la ventana del tick (de la :02 a la :07) la base está despierta: se relee.
      vi.setSystemTime(new Date('2026-12-21T03:03:00Z'));
      expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'not-own' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('pendiente (sin dejar en la agencia) y entregada', async () => {
    const pending = fakePro({ lists: { pending: [{ serviceOrderIdEmpresarial: 999001, guideNumber: '87654321', status: null, createdAt: '2026-12-01 23:39:25' }] } });
    await pending.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await pending.service.createShipment('user-1', shipment());
    expect(await pending.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({
      tracking: { status: 'REGISTERED', events: [{ rawStatus: 'registrado', at: '2026-12-01 23:39:25' }] },
    });

    const delivered = fakePro({ lists: { history: [{ service_order_id_empresarial: 999001, service_order_guia_empresarial: '87654321' }] } });
    await delivered.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await delivered.service.createShipment('user-1', shipment());
    expect(await delivered.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ tracking: { status: 'DELIVERED', delivered: true } });
    expect(delivered.paths().filter(isList)).toEqual([
      expect.stringMatching(/^\/service-orders\/shipments\/tracking\?/),
      expect.stringMatching(/^\/service-orders\/shipments\/pending-approval\?/),
      expect.stringMatching(/^\/service-orders\/shipments\/history\?/),
    ]);
  });

  it('una guía que no creó con la API, o que no aparece en la cuenta', async () => {
    const pro = fakePro();
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    expect(await pro.service.trackOwn('user-1', { orderNumber: '11112222' })).toEqual({ kind: 'not-own' });
    expect(await pro.service.trackOwn('otro', { orderNumber: '11112222' })).toEqual({ kind: 'not-own' });
    await pro.service.createShipment('user-1', shipment());
    expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toEqual({ kind: 'not-listed', account: 'default' });
  });

  it('creada con una cuenta que después cambió por otra: no la busca en la nueva', async () => {
    const pro = fakePro({ lists: { transit: [{ serviceOrderIdEmpresarial: 999001, guideNumber: '87654321', status: 'en_transito' }] } });
    await pro.service.connect('user-1', { email: 'negocio1@b.pe', password: 'x' });
    await pro.service.createShipment('user-1', shipment());
    await pro.service.connect('user-1', { email: 'negocio2@b.pe', password: 'y' });
    expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'account-gone', ref: 'default' });
    expect(pro.paths().filter(isList)).toEqual([]);
    // Si vuelve esa cuenta (aunque con otro identificador, en Plataforma), se rastrea con ella.
    await pro.service.connect('user-1', { email: 'negocio1@b.pe', password: 'x' }, 'negocio-1', 20);
    expect(await pro.service.trackOwn('user-1', { orderNumber: '87654321' })).toMatchObject({ kind: 'found', tracking: { status: 'IN_TRANSIT' } });
  });

  it('si la sesión venció entra de nuevo una vez; si no puede, no reintenta el login en cada consulta', async () => {
    const pro = fakePro({ expireFirst: '/service-orders/shipments/tracking', lists: { transit: [{ serviceOrderIdEmpresarial: 999001, status: 'en_reparto' }] } });
    await pro.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await pro.service.createShipment('user-1', shipment());
    expect(await pro.service.trackOwn('user-1', { oseId: '999001' })).toMatchObject({ tracking: { status: 'OUT_FOR_DELIVERY' } });
    expect(pro.logins()).toBe(2);

    // Shalom cerró la sesión y no deja volver a entrar (captcha rechazado).
    const failing = fakePro();
    await failing.service.connect('user-1', { email: 'a@b.pe', password: 'x' });
    await failing.service.createShipment('user-1', shipment());
    const client = (failing.service as unknown as { client: { login: () => Promise<never>; call: (...a: any[]) => Promise<unknown> } }).client;
    const call = client.call;
    client.call = async (...args: any[]) => {
      if (String(args[2]).startsWith('/service-orders/shipments/')) throw new ShalomProSessionExpired();
      return call(...args);
    };
    let attempts = 0;
    client.login = async () => {
      attempts++;
      throw new UpstreamError('shalom-pro', 'Shalom Pro no aceptó el ingreso: Verificación de seguridad fallida.', { status: 400 });
    };
    expect(await failing.service.trackOwn('user-1', { oseId: '999001' })).toMatchObject({ kind: 'unavailable', account: 'default', message: expect.stringContaining('Verificación') });
    expect(await failing.service.trackOwn('user-1', { oseId: '999001' })).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('no dejó volver a entrar') });
    expect(attempts).toBe(1);
  });
});

describe('proAccountsLimit', () => {
  const key = (plans: ApiKeyRecord['plans']): ApiKeyRecord => ({ id: 'k', prefix: 'mk_', name: 'k', monthlyLimit: null, enabled: true, product: 'all', userId: 'user-1', plans });
  const now = new Date('2026-11-20T12:00:00Z');

  it('varias cuentas solo con Shalom Plataforma o Empresarial vigente', () => {
    expect(proAccountsLimit(key({ shalom: { plan: 'plataforma', monthlyLimit: null, expiresAt: null } }), now)).toBe(20);
    expect(proAccountsLimit(key({ shalom: { plan: 'plataforma', monthlyLimit: null, expiresAt: new Date('2026-11-01') } }), now)).toBe(1);
    expect(proAccountsLimit(key({ shalom: { plan: 'empresarial', monthlyLimit: null, expiresAt: null } }), now)).toBe(PRO_ACCOUNTS_LIMIT.empresarial);
    expect(proAccountsLimit(key({ shalom: { plan: 'empresarial', monthlyLimit: null, expiresAt: new Date('2026-12-20') } }), now)).toBe(PRO_ACCOUNTS_LIMIT.empresarial);
    expect(proAccountsLimit(key({ shalom: { plan: 'empresarial', monthlyLimit: null, expiresAt: new Date('2026-11-01') } }), now)).toBe(1);
    expect(proAccountsLimit(key({ shalom: { plan: 'basico', monthlyLimit: null, expiresAt: null } }), now)).toBe(1);
    expect(proAccountsLimit(key({ olva: { plan: 'empresarial', monthlyLimit: null, expiresAt: null } }), now)).toBe(1);
    expect(proAccountsLimit(key({}), now)).toBe(1);
  });

  it('Plataforma con bloques de 10 cuentas (plataforma-30/40/50) y qué ofrecer al llegar al tope', () => {
    for (const n of [30, 40, 50]) expect(proAccountsLimit(key({ shalom: { plan: `plataforma-${n}`, monthlyLimit: null, expiresAt: null } }), now)).toBe(n);
    expect(proAccountsLimit(key({ shalom: { plan: 'plataforma-30', monthlyLimit: null, expiresAt: new Date('2026-11-01') } }), now)).toBe(1);
    expect(proAccountsOfPlan('plataforma-5')).toBe(PRO_ACCOUNTS_LIMIT.plataforma);
    expect(proAccountsPerWindow(30)).toBe(38);
    expect(moreAccountsHint(20)).toMatch(/suma 10 cuentas más por S\/20 al mes \(hasta 50\).*Empresarial \(hasta 100\)/);
    expect(moreAccountsHint(40)).toMatch(/suma 10 cuentas más/);
    expect(moreAccountsHint(50)).toBe('pasa al plan Empresarial (hasta 100 cuentas)');
    expect(moreAccountsHint(100)).toBe('escríbenos para ampliarlo');
  });

  it('con 30 cuentas conecta la 21 a la 30 y en la 31 ofrece otro bloque', async () => {
    const pro = fakePro();
    const limit = proAccountsOfPlan('plataforma-30');
    for (let i = 1; i <= 30; i++) await pro.service.connect('user-1', { email: `n${i}@b.pe`, password: 'x' }, `tienda-${i}`, limit);
    await expect(pro.service.connect('user-1', { email: 'n31@b.pe', password: 'x' }, 'tienda-31', limit)).rejects.toThrow(/Ya tienes 30 cuentas.*suma 10 cuentas más/);
  });
});
