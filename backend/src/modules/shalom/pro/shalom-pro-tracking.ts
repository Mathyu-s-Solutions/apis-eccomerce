import { mapStatusByKeywords, ShipmentStatus, type TrackingEvent, type TrackingResult } from '../../../common/courier/tracking.model';
import { layers } from './shalom-pro.client';

/**
 * Rastreo de una guía con la cuenta de Shalom Pro que la creó: lo que muestra pro.shalom.pe en
 * "Rastreo" e "Historial" (sus listas de envíos), sin captcha. Sirve cuando el rastreo público
 * de shalom.com.pe no responde (desde el 30-nov-2026 pide login y rechaza las consultas desde
 * servidores). Solo da la etapa del envío, no cada movimiento con su hora.
 *
 * Rutas (leídas del bundle de pro.shalom.pe el 2-dic-2026; ver docs/investigacion-upstreams.md §1.2):
 * - GET /service-orders/shipments/pending-approval: registradas, sin dejar aún en la agencia.
 * - GET /service-orders/shipments/tracking: en origen / en tránsito / en destino / en reparto.
 * - GET /service-orders/shipments/history: entregadas.
 * Todas responden `{ success, message, data: { items, meta: { current_page, last_page } } }`.
 */
export type ProList = 'pending' | 'transit' | 'history';

export const PRO_LISTS: Record<ProList, { path: string; params: Record<string, string>; maxPages: number }> = {
  // En tránsito primero: es donde están casi todas las guías que se vigilan.
  transit: { path: '/service-orders/shipments/tracking', params: { order_by: 'desc', per_page: '50' }, maxPages: 10 },
  pending: { path: '/service-orders/shipments/pending-approval', params: { per_page: '50' }, maxPages: 10 },
  // Las entregadas son muchas: solo las más recientes (las que una suscripción puede estar vigilando).
  history: { path: '/service-orders/shipments/history', params: { per_page: '50' }, maxPages: 4 },
};

export const PRO_LIST_ORDER: ProList[] = ['transit', 'pending', 'history'];

type Item = Record<string, any>;

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const first = (item: Item, keys: string[]): string => {
  for (const k of keys) {
    const v = str(item[k]);
    if (v) return v;
  }
  return '';
};

/** Los envíos de una página de la lista (`data.items`, `data.data` o el arreglo mismo). */
export function proItems(body: unknown): Item[] {
  for (const layer of layers(body)) {
    if (Array.isArray(layer.items)) return layer.items as Item[];
    if (Array.isArray(layer.data)) return layer.data as Item[];
  }
  return Array.isArray(body) ? (body as Item[]) : [];
}

/** Última página según `meta` (1 si no viene). */
export function proLastPage(body: unknown): number {
  for (const layer of layers(body)) {
    const last = Number(layer.meta?.last_page);
    if (last > 0) return last;
  }
  return 1;
}

const OSE_KEYS = ['serviceOrderIdEmpresarial', 'service_order_id_empresarial', 'ose_id'];
const GUIDE_KEYS = ['guideNumber', 'service_order_guia_empresarial', 'guia'];

/** El envío de la lista que es esta guía (por ose_id o número de guía). */
export function findProItem(items: Item[], guide: { oseId: string; orderNumber: string }): Item | undefined {
  return items.find((i) => first(i, OSE_KEYS) === guide.oseId || (!!guide.orderNumber && first(i, GUIDE_KEYS) === guide.orderNumber));
}

/** Etapas de la lista "en tránsito" de Shalom Pro. */
const STAGES: Record<string, { status: ShipmentStatus; description: string }> = {
  en_origen: { status: ShipmentStatus.REGISTERED, description: 'En la agencia de origen.' },
  en_transito: { status: ShipmentStatus.IN_TRANSIT, description: 'En tránsito hacia la agencia de destino.' },
  en_destino: { status: ShipmentStatus.AT_DESTINATION, description: 'En la agencia de destino.' },
  en_reparto: { status: ShipmentStatus.OUT_FOR_DELIVERY, description: 'En reparto a domicilio.' },
};

const yes = (v: unknown): boolean => v === true || v === 1 || v === '1';

/**
 * El seguimiento normalizado a partir de un envío de las listas de Shalom Pro. Un solo evento: la
 * etapa actual (Shalom Pro no da los anteriores ni su hora). `source: 'shalom-pro'` lo dice.
 */
export function mapProTracking(trackingNumber: string, list: ProList, item: Item): TrackingResult {
  const created = first(item, ['createdAt', 'created_at', 'dateReceptionOfEmpresarial', 'shippingDate', 'shipping_date']);
  const updated = first(item, ['updatedAt', 'updated_at', 'statusDate', 'status_date']);
  const raw = first(item, ['status', 'shipping_status']).toLowerCase();
  let event: TrackingEvent;
  if (list === 'history' || yes(item.packageDelivered) || yes(item.package_delivered)) {
    const at = first(item, ['deliveredAt', 'delivered_at', 'deliveryDate', 'delivery_date', 'fecha_entrega']) || updated;
    event = { status: ShipmentStatus.DELIVERED, rawStatus: 'entregado', description: 'Entregado.', ...(at ? { at } : {}) };
  } else if (yes(item.wasDeletedOfEmpresarial) || yes(item.wasDeniedOfEmpresarial)) {
    event = { status: ShipmentStatus.INCIDENT, rawStatus: 'anulado', description: 'Shalom Pro la muestra anulada o rechazada.' };
  } else if (list === 'pending') {
    event = {
      status: ShipmentStatus.REGISTERED,
      rawStatus: 'registrado',
      description: 'Registrada en Shalom Pro: falta dejar el paquete en la agencia de origen.',
      ...(created ? { at: created } : {}),
    };
  } else {
    // Sin hora: no se sabe si la fecha que trae la lista cambia sin que cambie la etapa, y el
    // aviso del webhook sale cuando cambia la etapa o la hora del último evento.
    const stage = STAGES[raw];
    event = stage
      ? { status: stage.status, rawStatus: raw, description: stage.description }
      : { status: mapStatusByKeywords(raw.replace(/_/g, ' ')), rawStatus: raw || undefined };
  }
  const delivered = event.status === ShipmentStatus.DELIVERED;
  const destination = item.destination && typeof item.destination === 'object' ? first(item.destination, ['name', 'ubigeo']) : '';
  return {
    carrier: 'shalom',
    trackingNumber,
    status: event.status,
    delivered,
    deliveredAt: delivered ? (event.at ?? null) : null,
    transitTime: null,
    destination: destination || first(item, ['destination_city']) || null,
    events: [event],
    source: 'shalom-pro',
    raw: { list, status: raw || null },
  };
}
