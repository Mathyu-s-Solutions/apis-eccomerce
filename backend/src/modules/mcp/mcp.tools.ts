import { z } from 'zod';
import type { Product } from '../../auth/product.decorator';
import { SECURE_COLLECTION, SHALOM_DECLARATIONS, SHALOM_PACKAGES, type ShalomDeclaration } from '../shalom/dto/shalom-pro.dto';

/**
 * Herramientas del servidor MCP. Cada una es una llamada a un endpoint REST que ya existe:
 * corre con la misma API key, la misma cuota (@Cost), el mismo límite por minuto, la misma
 * validación y el mismo registro de requests que si el cliente lo llamara directo. Aquí solo
 * van el esquema que ve el modelo (con descripciones), cómo se arma la request y, a veces,
 * un recorte de la respuesta para no llenar el contexto del modelo.
 */

export interface RestCall {
  method: 'GET' | 'POST';
  /** Ruta completa, con /v1. */
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Cabeceras propias de la llamada (x-ruc, idempotency-key). */
  headers?: Record<string, string | undefined>;
}

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint: boolean;
}

export interface McpTool {
  name: string;
  product: Product;
  /** Nombre para mostrar (el cliente lo enseña en vez de `name`). */
  title: string;
  description: string;
  input: z.ZodType;
  annotations: ToolAnnotations;
  request: (args: never) => RestCall;
  /** Recorta o filtra la respuesta exitosa antes de pasársela al modelo. */
  transform?: (body: unknown, args: never) => unknown;
}

function tool<S extends z.ZodType>(t: {
  name: string;
  product: Product;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  request: (args: z.output<S>) => RestCall;
  transform?: (body: unknown, args: z.output<S>) => unknown;
}): McpTool {
  return t as unknown as McpTool;
}

/** Solo lee (rastreo, agencias, cotizaciones, consultas). */
const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
/** Crea algo real del lado del courier o de SUNAT. */
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

const optionalText = (description: string) => z.string().optional().describe(description);
const flag = (v: boolean | undefined) => (v === undefined ? undefined : v ? '1' : '0');

const norm = (s: unknown): string =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();

// ─── Agencias (Shalom y Olva) ──────────────────────────────────────────────────

const AGENCY_SEARCH = z.object({
  q: optionalText('Texto libre: nombre, dirección, distrito, provincia o departamento.'),
  department: optionalText('Departamento, p. ej. "AREQUIPA".'),
  province: optionalText('Provincia.'),
  district: optionalText('Distrito.'),
  lat: z.number().optional().describe('Latitud de un punto (con lng): ordena por cercanía y agrega distanceKm.'),
  lng: z.number().optional().describe('Longitud del punto (con lat).'),
  radiusKm: z.number().positive().max(1000).optional().describe('Con lat y lng: solo las agencias a esta distancia o menos.'),
  limit: z.number().int().min(1).max(50).optional().describe('Cuántas devolver (20 por defecto, hasta 50).'),
});

const bothOrNone = (a: { lat?: number; lng?: number }) => (a.lat === undefined) === (a.lng === undefined);
const LAT_LNG = { message: 'Manda lat y lng juntos.', path: ['lng'] };

const OLVA_AGENCY_SEARCH = AGENCY_SEARCH.refine(bothOrNone, LAT_LNG);
/** Solo Shalom informa qué agencias tienen servicio aéreo. */
const SHALOM_AGENCY_SEARCH = AGENCY_SEARCH.extend({
  air: z.boolean().optional().describe('true: solo agencias con servicio aéreo; false: solo sin él.'),
}).refine(bothOrNone, LAT_LNG);

function agencySearchQuery(a: { q?: string; department?: string; province?: string; district?: string; lat?: number; lng?: number; radiusKm?: number; air?: boolean; limit?: number }) {
  return {
    q: a.q,
    department: a.department,
    province: a.province,
    district: a.district,
    near: a.lat !== undefined && a.lng !== undefined ? `${a.lat},${a.lng}` : undefined,
    radiusKm: a.radiusKm,
    air: flag(a.air),
    limit: a.limit,
  };
}

// ─── Shalom ────────────────────────────────────────────────────────────────────

const shalomAgency = (role: string) => z.string().describe(`code de la agencia de ${role} (lo da shalom_search_agencies).`);
const DECLARATION_KEYS = Object.keys(SHALOM_DECLARATIONS) as [ShalomDeclaration, ...ShalomDeclaration[]];

const SHALOM_PARCEL = {
  origin: shalomAgency('origen'),
  destination: shalomAgency('destino'),
  air: z.boolean().optional().describe('true: envío aéreo (entre agencias con servicio aéreo).'),
  package: z
    .enum(SHALOM_PACKAGES)
    .describe('Tamaño: envelope (sobre), xxs, xs, s, m, l, o custom ("otra medida", para lo que no entra en el Paquete L: manda weightKg o las tres medidas).'),
  weightKg: z.number().positive().optional().describe('Solo con package "custom": peso en kg (hasta 500).'),
  lengthCm: z.number().positive().optional().describe('Solo con package "custom": largo en cm (hasta 150).'),
  widthCm: z.number().positive().optional().describe('Solo con package "custom": ancho en cm (hasta 150).'),
  heightCm: z.number().positive().optional().describe('Solo con package "custom": alto en cm (hasta 150).'),
  account: optionalText('Con varias cuentas de Shalom Pro conectadas: el identificador de la cuenta (lo da shalom_list_pro_accounts).'),
};

const SHALOM_TOOLS: McpTool[] = [
  tool({
    name: 'shalom_track',
    product: 'shalom',
    title: 'Rastrear guía de Shalom',
    description:
      'Estado de un envío de Shalom por número de guía y clave (los dos figuran en el comprobante del envío). Devuelve el estado normalizado ' +
      '(REGISTERED, IN_TRANSIT, AT_DESTINATION, OUT_FOR_DELIVERY o DELIVERED), el texto original de Shalom y el historial. ' +
      'Consume 1 consulta del plan. Puede tardar hasta un minuto. Si Shalom limita su rastreo responde un error con cuándo reintentar.',
    input: z.object({
      orderNumber: z.string().describe('Número de guía (6 a 12 dígitos).'),
      orderCode: z.string().describe('Clave de la guía (4 a 6 caracteres).'),
    }),
    annotations: READ,
    request: (a) => ({ method: 'POST', path: '/v1/shalom/track', body: a }),
  }),
  tool({
    name: 'shalom_search_agencies',
    product: 'shalom',
    title: 'Buscar agencias de Shalom',
    description:
      'Busca entre las más de 550 agencias de Shalom por texto, departamento, provincia o distrito, o las más cercanas a un punto (lat/lng). ' +
      'Cada agencia trae su code (para cotizar y crear guías), dirección, coordenadas, horario, si tiene servicio aéreo y hasta qué tamaño recibe (receiveLimit). ' +
      'Solo devuelve agencias que reciben envíos. Gratis.',
    input: SHALOM_AGENCY_SEARCH,
    annotations: READ,
    request: (a) => ({ method: 'GET', path: '/v1/shalom/agencies/search', query: agencySearchQuery(a) }),
  }),
  tool({
    name: 'shalom_quote',
    product: 'shalom',
    title: 'Cotizar envío de Shalom',
    description:
      'Tarifa de Shalom entre dos agencias, terrestre o aérea: el mínimo por carga, el precio de cada tamaño de caja (sobre, XXS a L) y el tiempo de llegada. ' +
      'No necesita cuenta de Shalom Pro. Para "otra medida" (peso y medidas libres) usa shalom_quote_shipment. Consume 1 consulta.',
    input: z.object({
      origin: shalomAgency('origen'),
      destination: shalomAgency('destino'),
      air: z.boolean().optional().describe('true: tarifa aérea.'),
      homeDelivery: z.boolean().optional().describe('true: suma el recargo por entregar a domicilio.'),
    }),
    annotations: READ,
    request: (a) => ({ method: 'POST', path: '/v1/shalom/quote', body: a }),
  }),
  tool({
    name: 'shalom_list_pro_accounts',
    product: 'shalom',
    title: 'Cuentas de Shalom Pro conectadas',
    description:
      'Las cuentas de Shalom Pro (pro.shalom.pe) conectadas a tu cuenta, con su identificador (account) y su titular, sin contraseñas. ' +
      'Con ellas se cotizan y crean guías. Las cuentas se conectan desde la API REST o el panel, no desde aquí. Gratis.',
    input: z.object({}),
    annotations: READ,
    request: () => ({ method: 'GET', path: '/v1/shalom/pro/accounts' }),
  }),
  tool({
    name: 'shalom_quote_shipment',
    product: 'shalom',
    title: 'Cotizar guía con Shalom Pro',
    description:
      'El flete que calcula Shalom Pro para un bulto, sin crear la guía: tamaños de caja o "otra medida" (custom, con peso y medidas). ' +
      'Necesita una cuenta de Shalom Pro conectada. Devuelve price, en soles. Consume 1 consulta.',
    input: z.object(SHALOM_PARCEL),
    annotations: READ,
    request: (a) => ({ method: 'POST', path: '/v1/shalom/shipments/quote', body: a }),
  }),
  tool({
    name: 'shalom_create_shipment',
    product: 'shalom',
    title: 'Crear guía de Shalom',
    description:
      'Crea una guía REAL de Shalom con la cuenta de Shalom Pro conectada (el remitente es el titular de esa cuenta), como el formulario "Envía ya" de pro.shalom.pe. ' +
      'Confirma los datos con el usuario antes de llamarla: no se deshace desde aquí. Algunas agencias solo reciben hasta cierto tamaño (receiveLimit en shalom_search_agencies). ' +
      'Devuelve orderNumber y orderCode (sirven para shalom_track), oseId, el precio y las rutas REST del rótulo y del ticket en PDF. Consume 1 consulta.',
    input: z.object({
      ...SHALOM_PARCEL,
      quantity: z.number().int().min(1).max(99).optional().describe('Cantidad de bultos (1 por defecto).'),
      payer: z.enum(['sender', 'recipient']).optional().describe('Quién paga el flete: sender (el remitente, al dejarlo en la agencia; por defecto) o recipient (el destinatario, al recogerlo).'),
      recipient: z
        .object({
          document: z.string().describe('DNI (8 dígitos), CE (9), RUC (11) o pasaporte (12).'),
          name: z.string().describe('Nombres, o la razón social si es RUC.'),
          paternalSurname: optionalText('Apellido paterno (obligatorio salvo RUC).'),
          maternalSurname: optionalText('Apellido materno (obligatorio salvo RUC).'),
          phone: z.string().describe('Celular de 9 dígitos (empieza con 9).'),
          email: optionalText('Correo del destinatario.'),
        })
        .describe('Quién recoge el envío.'),
      senderPhone: optionalText('Celular del remitente, si no es el de la cuenta de Shalom Pro.'),
      securityCode: optionalText('Clave de 4 dígitos para recoger (sin repetidos ni consecutivos). Si no la mandas, se genera.'),
      declaration: z
        .enum(DECLARATION_KEYS)
        .optional()
        .describe(
          `Declaración jurada de lo que se envía; obligatoria si ni el remitente ni el destinatario tienen RUC: ${DECLARATION_KEYS.map((k) => `${k} (${SHALOM_DECLARATIONS[k]})`).join(', ')}.`,
        ),
      collectAmount: z
        .number()
        .optional()
        .describe(
          `Cobro Seguro: lo que el destinatario paga por el producto al recoger, en soles (hasta ${SECURE_COLLECTION.maxPen}, 2 decimales). ` +
            `Shalom se lo deposita al titular de la cuenta en 48 h hábiles con ${SECURE_COLLECTION.commissionRate * 100}% de comisión. ` +
            `Solo con quantity 1 y hasta el Paquete L, y si la cuenta lo tiene activado (${SECURE_COLLECTION.activateUrl}). Omítelo si no se cobra el producto.`,
        ),
    }),
    annotations: WRITE,
    request: (a) => ({ method: 'POST', path: '/v1/shalom/shipments', body: a }),
  }),
];

// ─── Olva ──────────────────────────────────────────────────────────────────────

const olvaGuide = z.object({
  orderNumber: z.string().describe('Número de guía o remito (6 a 15 dígitos).'),
  orderCode: optionalText('Emisión: el año de la guía (2 a 4 dígitos, p. ej. "26").'),
});

const olvaPerson = (who: string) =>
  z
    .object({
      documentType: z.enum(['dni', 'ruc', 'ce', 'passport']).describe('Tipo de documento.'),
      document: z.string().describe('Número de documento (8 a 12 caracteres; RUC empieza con 10 o 20).'),
      firstNames: z.string().describe('Nombres, o la razón social si es RUC.'),
      lastName: optionalText('Apellidos (obligatorio salvo RUC).'),
      phone: z.string().describe('Celular de 9 dígitos (empieza con 9).'),
      email: who === 'sender' ? z.string().describe('Correo del remitente (obligatorio).') : optionalText('Correo del destinatario.'),
    })
    .describe(who === 'sender' ? 'Quién envía.' : 'Quién recibe.');

interface UbigeoRow {
  ubigeo: string;
  department: string;
  province: string;
  district: string;
}

/** Los ubigeos que coinciden con el texto: primero el distrito exacto y las capitales. */
export function findUbigeos(rows: unknown, q: string, limit: number): UbigeoRow[] {
  const list: UbigeoRow[] = (Array.isArray(rows) ? rows : []).map((r: Record<string, unknown>) => ({
    ubigeo: String(r.ubigeo_code ?? r.ubigeo ?? ''),
    department: String(r.department ?? ''),
    province: String(r.province ?? ''),
    district: String(r.district ?? ''),
  }));
  const words = norm(q).split(/[\s,]+/).filter(Boolean);
  if (!words.length) return [];
  const score = (u: UbigeoRow): number => {
    const district = norm(u.district);
    const full = norm(q);
    let s = 0;
    if (district === full) s += 4;
    else if (district.startsWith(words[0])) s += 2;
    if (district === norm(u.province)) s += 1;
    return s;
  };
  return list
    .filter((u) => u.ubigeo && words.every((w) => norm(`${u.district} ${u.province} ${u.department}`).includes(w)))
    .sort((a, b) => score(b) - score(a) || a.ubigeo.localeCompare(b.ubigeo))
    .slice(0, limit);
}

const OLVA_TOOLS: McpTool[] = [
  tool({
    name: 'olva_track',
    product: 'olva',
    title: 'Rastrear guía de Olva',
    description:
      'Estado de un envío de Olva Courier por número de guía y emisión. Devuelve el estado normalizado (REGISTERED, IN_TRANSIT, AT_DESTINATION, ' +
      'OUT_FOR_DELIVERY o DELIVERED) y el historial de eventos. Consume 1 consulta.',
    input: olvaGuide,
    annotations: READ,
    request: (a) => ({ method: 'POST', path: '/v1/olva/track', body: a }),
  }),
  tool({
    name: 'olva_track_batch',
    product: 'olva',
    title: 'Rastrear varias guías de Olva',
    description: 'Rastrea hasta 50 guías de Olva en una sola llamada (cuenta como 1 consulta). Mismo orden que orders; null en las que Olva no tiene.',
    input: z.object({ orders: z.array(olvaGuide).min(1).max(50).describe('Las guías a rastrear.') }),
    annotations: READ,
    request: (a) => ({ method: 'POST', path: '/v1/olva/track/batch', body: a }),
  }),
  tool({
    name: 'olva_search_agencies',
    product: 'olva',
    title: 'Buscar agencias de Olva',
    description:
      'Busca oficinas y tiendas de Olva Courier por texto, departamento, provincia o distrito, o las más cercanas a un punto (lat/lng), ' +
      'con dirección, coordenadas y horario. Gratis.',
    input: OLVA_AGENCY_SEARCH,
    annotations: READ,
    request: (a) => ({ method: 'GET', path: '/v1/olva/agencies/search', query: agencySearchQuery(a) }),
  }),
  tool({
    name: 'olva_find_ubigeo',
    product: 'olva',
    title: 'Buscar ubigeo (Olva)',
    description:
      'El ubigeo INEI de 6 dígitos de un distrito, por nombre (p. ej. "Miraflores Lima" o "Cayma"). Lo piden olva_quote y los envíos a domicilio. Gratis.',
    input: z.object({
      q: z.string().min(2).describe('Distrito, opcionalmente con provincia o departamento.'),
      limit: z.number().int().min(1).max(30).optional().describe('Cuántos devolver (10 por defecto).'),
    }),
    annotations: READ,
    request: () => ({ method: 'GET', path: '/v1/olva/locations/ubigeos' }),
    transform: (body, a) => findUbigeos(body, a.q, a.limit ?? 10),
  }),
  tool({
    name: 'olva_quote',
    product: 'olva',
    title: 'Cotizar envío de Olva',
    description:
      'Costo de un envío de Olva entre dos distritos (ubigeos de 6 dígitos, búscalos con olva_find_ubigeo), a oficina o a domicilio. ' +
      'Un paquete necesita las tres medidas. Consume 1 consulta.',
    input: z.object({
      origin: z.string().describe('Ubigeo de origen (6 dígitos), p. ej. 150101 (Lima).'),
      destination: z.string().describe('Ubigeo de destino (6 dígitos), p. ej. 040101 (Arequipa).'),
      type: z.enum(['envelope', 'package']).describe('envelope (sobre) o package (paquete).'),
      weightKg: z.number().positive().describe('Peso en kg.'),
      lengthCm: z.number().positive().optional().describe('Largo en cm (obligatorio para package).'),
      widthCm: z.number().positive().optional().describe('Ancho en cm (obligatorio para package).'),
      heightCm: z.number().positive().optional().describe('Alto en cm (obligatorio para package).'),
      delivery: z.enum(['office', 'home']).optional().describe('office: recojo en oficina (por defecto); home: entrega a domicilio.'),
    }),
    annotations: READ,
    request: (a) => ({
      method: 'POST',
      path: '/v1/olva/quote',
      body: {
        origin: a.origin,
        destination: a.destination,
        shipmentType: a.type === 'envelope' ? 1 : 2,
        weight: a.weightKg,
        length: a.lengthCm,
        width: a.widthCm,
        height: a.heightCm,
        deliveryType: a.delivery === 'home' ? 'D' : 'O',
      },
    }),
  }),
  tool({
    name: 'olva_shipment_origins',
    product: 'olva',
    title: 'Sedes de origen de Olva',
    description:
      'Desde qué sedes de Olva se puede registrar un envío (su id va en origin) y cómo se paga en cada una: store (en la tienda), ' +
      'destination (paga el destinatario) o pagoefectivo (código CIP). Gratis.',
    input: z.object({}),
    annotations: READ,
    request: () => ({ method: 'GET', path: '/v1/olva/shipments/origins' }),
  }),
  tool({
    name: 'olva_shipment_destinations',
    product: 'olva',
    title: 'Destinos de un envío de Olva',
    description:
      'Tiendas de recojo (type store, devuelve officeId) o distritos con entrega a domicilio (type home, devuelve ubigeo) disponibles desde una sede y forma de pago. Gratis.',
    input: z.object({
      origin: z.string().describe('id de la sede de origen (de olva_shipment_origins).'),
      type: z.enum(['store', 'home']).optional().describe('store: recojo en tienda (por defecto); home: a domicilio.'),
      payment: z.enum(['store', 'destination', 'pagoefectivo']).optional().describe('Forma de pago (pagoefectivo por defecto).'),
      q: optionalText('Texto libre.'),
      department: optionalText('Departamento.'),
      province: optionalText('Provincia.'),
      district: optionalText('Distrito.'),
      limit: z.number().int().min(1).max(100).optional().describe('Cuántos devolver (50 por defecto, hasta 100).'),
    }),
    annotations: READ,
    request: (a) => ({ method: 'GET', path: '/v1/olva/shipments/destinations', query: a }),
  }),
  tool({
    name: 'olva_shipment_categories',
    product: 'olva',
    title: 'Categorías de contenido (Olva)',
    description: 'Categorías de contenido de un paquete de Olva: su id va en package.categoryId de olva_create_shipment. Gratis.',
    input: z.object({}),
    annotations: READ,
    request: () => ({ method: 'GET', path: '/v1/olva/shipments/categories' }),
  }),
  tool({
    name: 'olva_create_shipment',
    product: 'olva',
    title: 'Registrar envío de Olva',
    description:
      'Registra un envío REAL de Olva como en registrodeenvios.olvacourier.com, sin cuenta de Olva: remitente, sede de origen, forma de pago, destinatario, ' +
      'destino (tienda o domicilio) y paquete. Confirma los datos con el usuario antes de llamarla. Devuelve el N° de registro, el tracking, el total, ' +
      'la ruta REST del rótulo en PDF y, con pagoefectivo, el código CIP y su enlace de pago. Después hay que dejar el paquete en una tienda de Olva. Consume 1 consulta.',
    input: z.object({
      origin: z.string().describe('id de la sede de origen (de olva_shipment_origins).'),
      payment: z.enum(['store', 'destination', 'pagoefectivo']).describe('store: pagas al dejarlo en la tienda; destination: paga el destinatario; pagoefectivo: pagas un código CIP antes de dejarlo.'),
      sender: olvaPerson('sender'),
      recipient: olvaPerson('recipient').extend({ contactName: optionalText('Persona de contacto si el destinatario es una empresa.') }),
      destination: z
        .object({
          type: z.enum(['store', 'home']).describe('store: recojo en tienda; home: a domicilio.'),
          officeId: optionalText('Con store: el officeId de la tienda (de olva_shipment_destinations).'),
          ubigeo: optionalText('Con home: ubigeo del distrito (6 dígitos).'),
          address: optionalText('Con home: dirección completa.'),
          reference: optionalText('Con home: referencia (al menos 5 caracteres).'),
        })
        .describe('A dónde va.'),
      package: z
        .object({
          weightKg: z.number().positive().describe('Peso en kg (hasta 200).'),
          lengthCm: z.number().positive().describe('Largo en cm.'),
          widthCm: z.number().positive().describe('Ancho en cm.'),
          heightCm: z.number().positive().describe('Alto en cm.'),
          categoryId: z.number().int().positive().describe('Contenido: el id de olva_shipment_categories.'),
          declaredValue: z.number().min(0).describe('Valor declarado en soles (hasta 500).'),
          fragile: z.boolean().optional().describe('Frágil.'),
          insurance: z.boolean().optional().describe('Seguro de Olva (solo en sedes que lo ofrecen).'),
        })
        .describe('El paquete.'),
      pin: optionalText('Con store: clave de 4 dígitos para recoger (sin patrones simples). Si no la mandas, se genera.'),
    }),
    annotations: WRITE,
    request: (a) => {
      const d = a.destination;
      const destination = d.type === 'store' ? { type: 'store', officeId: d.officeId } : { type: 'home', ubigeo: d.ubigeo, address: d.address, reference: d.reference };
      return { method: 'POST', path: '/v1/olva/shipments', body: { ...a, destination } };
    },
  }),
];

// ─── SUNAT ─────────────────────────────────────────────────────────────────────

const empresaRuc = optionalText('RUC de tu empresa emisora. Solo hace falta si tu cuenta tiene más de una (va en la cabecera x-ruc).');
const companyHeaders = (ruc: string | undefined) => ({ 'x-ruc': ruc });
/**
 * Un solo tipo por campo (sin `string | number`): Gemini y otros clientes rechazan los tipos
 * mezclados. Los montos van como texto, igual que en apisunat.pe.
 */
const amount = (description: string) => z.string().describe(`${description} Como texto, p. ej. "118.00".`);
const correlative = z.number().int().positive().describe('Número correlativo.');

const SALE_OR_DESPATCH = ['factura', 'boleta', 'nota_credito', 'nota_debito', 'guia_remision_remitente', 'guia_remision_transportista'] as const;
const CATALOG_KEYS = [
  'documentos',
  'tipos_de_documento_de_identidad',
  'unidades_de_medida',
  'tipos_de_afectacion_igv',
  'tipos_de_operacion',
  'tipos_de_nota_de_credito',
  'tipos_de_nota_de_debito',
  'descuentos',
  'detracciones',
  'medios_de_pago',
  'motivos_de_traslado',
  'modalidades_de_transporte',
] as const;

const SUNAT_TOOLS: McpTool[] = [
  tool({
    name: 'sunat_ruc',
    product: 'sunat',
    title: 'Consultar RUC',
    description:
      'Razón social, estado (ACTIVO…), condición (HABIDO…), domicilio fiscal y ubigeo de un RUC, desde el padrón que SUNAT publica cada día. ' +
      'De las personas naturales SUNAT no publica el domicilio. Gratis en los planes de pago; en el plan de prueba cuenta como 1 consulta.',
    input: z.object({ ruc: z.string().regex(/^\d{11}$/, 'ruc: 11 dígitos').describe('RUC de 11 dígitos.') }),
    annotations: READ,
    request: (a) => ({ method: 'GET', path: `/v1/sunat/ruc/${a.ruc}` }),
  }),
  tool({
    name: 'sunat_dni',
    product: 'sunat',
    title: 'Consultar DNI (con RUC)',
    description:
      'Nombre completo, RUC, estado y condición de una persona por su DNI, si alguna vez tuvo RUC (sale del padrón de SUNAT; no es una consulta a RENIEC). ' +
      'Gratis en los planes de pago; en el plan de prueba cuenta como 1 consulta.',
    input: z.object({ dni: z.string().regex(/^\d{8}$/, 'dni: 8 dígitos').describe('DNI de 8 dígitos.') }),
    annotations: READ,
    request: (a) => ({ method: 'GET', path: `/v1/sunat/dni/${a.dni}` }),
  }),
  tool({
    name: 'sunat_exchange_rate',
    product: 'sunat',
    title: 'Tipo de cambio SBS',
    description:
      'Tipo de cambio de compra y venta del dólar y el euro que publica la SBS para una fecha (sin fecha, el último). En fines de semana y feriados, el del último día hábil. Gratis.',
    input: z.object({ date: optionalText('Fecha AAAA-MM-DD.') }),
    annotations: READ,
    request: (a) => ({ method: 'GET', path: '/v1/sunat/exchange-rate', query: { date: a.date } }),
  }),
  tool({
    name: 'sunat_check_document_validity',
    product: 'sunat',
    title: 'Validez de un comprobante',
    description:
      'Si un comprobante de cualquier emisor existe en SUNAT y está aceptado o anulado, más el estado y la condición del RUC emisor (consulta integrada oficial). ' +
      'Usa las credenciales de API de SUNAT de tu empresa (cárgalas en el panel). Gratis en los planes de pago; en el de prueba cuenta como 1 consulta.',
    input: z.object({
      ruc_emisor: z.string().describe('RUC de quien emitió el comprobante.'),
      documento: z.string().describe('factura, boleta, nota_credito, nota_debito, liquidacion_de_compra, recibo_honorarios (o su código: 01, 03, 07…).'),
      serie: z.string().describe('Serie, p. ej. F001.'),
      numero: correlative,
      fecha_de_emision: z.string().describe('Fecha de emisión AAAA-MM-DD.'),
      total: amount('Importe total (obligatorio para comprobantes electrónicos).').optional(),
      empresa_ruc: empresaRuc,
    }),
    annotations: READ,
    request: ({ empresa_ruc, ...body }) => ({ method: 'POST', path: '/v1/sunat/cpe/validez', body, headers: companyHeaders(empresa_ruc) }),
  }),
  tool({
    name: 'sunat_list_companies',
    product: 'sunat',
    title: 'Empresas emisoras',
    description: 'Las empresas emisoras de tu cuenta (RUC, razón social, ambiente beta o produccion y qué les falta para producción), sin credenciales. Gratis.',
    input: z.object({}),
    annotations: READ,
    request: () => ({ method: 'GET', path: '/v1/sunat/companies' }),
  }),
  tool({
    name: 'sunat_list_documents',
    product: 'sunat',
    title: 'Comprobantes emitidos',
    description: 'Los comprobantes que emitió tu empresa con la API, del más reciente al más antiguo, con su estado y enlaces al XML, CDR y PDF. Gratis.',
    input: z.object({
      documento: z.enum([...SALE_OR_DESPATCH, 'resumen_diario', 'comunicacion_baja']).optional().describe('Tipo de comprobante.'),
      serie: optionalText('Serie, p. ej. F001.'),
      estado: z.enum(['PENDIENTE', 'ACEPTADO', 'RECHAZADO', 'ANULADO']).optional().describe('Estado en SUNAT.'),
      desde: optionalText('Emitidos desde esta fecha (AAAA-MM-DD).'),
      hasta: optionalText('Emitidos hasta esta fecha (AAAA-MM-DD).'),
      cliente: optionalText('Documento del cliente (RUC o DNI).'),
      page: z.number().int().min(1).optional().describe('Página (1 por defecto).'),
      per_page: z.number().int().min(1).max(50).optional().describe('Por página (20 por defecto, hasta 50).'),
      empresa_ruc: empresaRuc,
    }),
    annotations: READ,
    request: ({ empresa_ruc, ...query }) => ({ method: 'GET', path: '/v1/sunat/documents', query, headers: companyHeaders(empresa_ruc) }),
  }),
  tool({
    name: 'sunat_document_status',
    product: 'sunat',
    title: 'Estado de un comprobante',
    description: 'Estado en SUNAT de un comprobante emitido con la API, con los enlaces al XML firmado, el CDR y el PDF. Si quedó PENDIENTE, le vuelve a preguntar a SUNAT. Gratis.',
    input: z.object({
      documento: z.enum([...SALE_OR_DESPATCH, 'resumen_diario', 'comunicacion_baja']).describe('Tipo de comprobante.'),
      serie: z.string().describe('Serie (F001, B001, T001; RC-AAAAMMDD o RA-AAAAMMDD para resúmenes y bajas).'),
      numero: correlative,
      empresa_ruc: empresaRuc,
    }),
    annotations: READ,
    request: ({ empresa_ruc, ...body }) => ({ method: 'POST', path: '/v1/sunat/status', body, headers: companyHeaders(empresa_ruc) }),
  }),
  tool({
    name: 'sunat_issue_document',
    product: 'sunat',
    title: 'Emitir comprobante electrónico',
    description:
      'Emite una factura, boleta, nota de crédito o de débito (o una guía de remisión) ante SUNAT: calcula los totales, firma el XML UBL 2.1, lo envía y devuelve el estado ' +
      'con los enlaces al XML, el CDR y el PDF. Usa el JSON de apisunat.pe. Si la empresa está en produccion el comprobante es REAL y tiene valor tributario: ' +
      'confirma los datos con el usuario antes de llamarla (en beta es de prueba y no consume cuota). Campos avanzados que también acepta: fecha_de_vencimiento, ' +
      'cuotas, detraccion, anticipos, descuentos, documento_afectado, nota_credito_codigo_tipo y nota_credito_motivo (y los de nota de débito), enviar_en_resumen, ' +
      'y los de la guía de remisión. Los códigos (unidades, afectación del IGV, tipos de nota…) están en sunat_catalogs.',
    input: z
      .object({
        documento: z.enum(SALE_OR_DESPATCH).describe('Tipo de comprobante.'),
        serie: z.string().describe('Serie de 4 caracteres: F… factura y sus notas, B… boleta y sus notas, T… o V… guías.'),
        numero: correlative.optional().describe('Sin número, el siguiente de la serie.'),
        fecha_de_emision: optionalText('AAAA-MM-DD (hoy por defecto).'),
        moneda: z.enum(['PEN', 'USD', 'EUR']).optional().describe('PEN por defecto.'),
        cliente_tipo_de_documento: optionalText('Catálogo 06: 6 = RUC, 1 = DNI, 4 = carné de extranjería, 0 = sin documento.'),
        cliente_numero_de_documento: optionalText('Documento del cliente.'),
        cliente_denominacion: optionalText('Razón social o nombre del cliente.'),
        cliente_direccion: optionalText('Dirección del cliente.'),
        cliente_email: optionalText('Correo del cliente.'),
        items: z
          .array(
            z
              .object({
                descripcion: z.string().describe('Descripción del producto o servicio.'),
                cantidad: amount('Cantidad.'),
                valor_unitario: amount('Precio unitario SIN IGV (o usa precio_unitario).').optional(),
                precio_unitario: amount('Precio unitario CON IGV (o usa valor_unitario).').optional(),
                unidad_de_medida: optionalText('NIU (unidad, por defecto), ZZ (servicio), KGM…'),
                codigo_tipo_afectacion_igv: optionalText('10 gravado (por defecto), 20 exonerado, 30 inafecto…'),
              })
              .passthrough(),
          )
          .optional()
          .describe('Ítems del comprobante.'),
        total: amount('Total esperado: si no cuadra con el cálculo, no se emite.').optional(),
        observacion: optionalText('Observación que sale en el PDF.'),
        empresa_ruc: empresaRuc,
        idempotency_key: optionalText('Clave única del pedido: repetir la llamada con la misma clave devuelve el mismo comprobante sin emitir otro.'),
      })
      .passthrough(),
    annotations: WRITE,
    request: ({ empresa_ruc, idempotency_key, ...body }) => ({
      method: 'POST',
      path: '/v1/sunat/documents',
      body,
      headers: { ...companyHeaders(empresa_ruc), 'idempotency-key': idempotency_key },
    }),
  }),
  tool({
    name: 'sunat_void_document',
    product: 'sunat',
    title: 'Anular comprobante (baja)',
    description:
      'Comunica a SUNAT la baja (anulación) de una factura o nota aceptada; una boleta se anula sola con un resumen diario. No tiene vuelta atrás: ' +
      'confirma con el usuario antes de llamarla. Si la empresa está en produccion consume 1 comprobante.',
    input: z.object({
      documento: z.enum(['factura', 'boleta', 'nota_credito', 'nota_debito']).describe('Tipo del comprobante a anular.'),
      serie: z.string().describe('Serie del comprobante.'),
      numero: correlative,
      motivo: optionalText('Motivo de la baja ("ANULACIÓN DE OPERACIÓN" por defecto).'),
      fecha_de_emision: optionalText('AAAA-MM-DD, solo si el comprobante no se emitió con esta API.'),
      empresa_ruc: empresaRuc,
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    request: ({ empresa_ruc, motivo, ...doc }) => ({
      method: 'POST',
      path: '/v1/sunat/voided',
      body: { ...(motivo ? { motivo } : {}), documento_afectado: doc },
      headers: companyHeaders(empresa_ruc),
    }),
  }),
  tool({
    name: 'sunat_sire_report',
    product: 'sunat',
    title: 'Reporte SIRE de compras o ventas',
    description:
      'La propuesta del SIRE de SUNAT para un periodo: compras (RCE, lo que tus proveedores emitieron a tu RUC) o ventas (RVIE, lo que emitió tu RUC), paginada. ' +
      'Necesita las credenciales de API y el usuario SOL de la empresa. Gratis en los planes de pago; en el de prueba cuenta como 1 consulta.',
    input: z.object({
      registro: z.enum(['compras', 'ventas']).describe('compras (RCE) o ventas (RVIE).'),
      period: z.string().describe('Periodo AAAAMM, p. ej. 202611.'),
      page: z.number().int().min(1).optional().describe('Página (1 por defecto).'),
      per_page: z.number().int().min(1).max(100).optional().describe('Por página (50 por defecto, hasta 100).'),
      start_date: optionalText('Desde (AAAA-MM-DD).'),
      end_date: optionalText('Hasta (AAAA-MM-DD).'),
      document_type: optionalText('01 factura, 03 boleta, 07 nota de crédito, 08 nota de débito.'),
      document_ruc: optionalText('RUC del proveedor (compras) o documento del cliente (ventas).'),
      empresa_ruc: empresaRuc,
    }),
    annotations: READ,
    request: ({ registro, empresa_ruc, ...query }) => ({
      method: 'GET',
      path: registro === 'compras' ? '/v1/sunat/rce' : '/v1/sunat/rvie',
      query,
      headers: companyHeaders(empresa_ruc),
    }),
  }),
  tool({
    name: 'sunat_catalogs',
    product: 'sunat',
    title: 'Catálogos de SUNAT',
    description:
      'Los códigos de SUNAT que usa la API: unidades de medida, tipos de afectación del IGV, tipos de operación, de nota de crédito y débito, detracciones, ' +
      'medios de pago, motivos de traslado… Pide uno con catalogo para no traerlos todos. Gratis.',
    input: z.object({ catalogo: z.enum(CATALOG_KEYS).optional().describe('Solo este catálogo.') }),
    annotations: READ,
    request: () => ({ method: 'GET', path: '/v1/sunat/catalogs' }),
    transform: (body, a) => {
      const payload = (body as { payload?: Record<string, unknown> } | null)?.payload;
      return a.catalogo && payload ? { [a.catalogo]: payload[a.catalogo] } : body;
    },
  }),
];

export const MCP_TOOLS: McpTool[] = [...SHALOM_TOOLS, ...OLVA_TOOLS, ...SUNAT_TOOLS];

/** Las herramientas de un servidor: el de una API o el de todas (`undefined`). */
export function toolsFor(product: Product | undefined): McpTool[] {
  return product ? MCP_TOOLS.filter((t) => t.product === product) : MCP_TOOLS;
}
