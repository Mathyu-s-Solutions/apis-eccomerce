import type { TrackingResult } from './tracking.model';

export interface TrackQuery {
  orderNumber: string;
  orderCode?: string;
}

export const WEEK_DAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type WeekDay = (typeof WEEK_DAYS)[number];

/** Horario de un día en hora de Lima ("08:00"). `null` = cerrado ese día. */
export interface DaySchedule {
  open: string | null;
  close: string | null;
}
export type WeekSchedule = Record<WeekDay, DaySchedule>;

export interface Agency {
  code: string;
  name: string;
  department?: string;
  province?: string;
  district?: string;
  address?: string;
  /** Ubigeo del INEI (6 dígitos). */
  ubigeo?: string;
  latitude?: number;
  longitude?: number;
  /** Horario por día; `null` si el courier no lo informa. */
  schedule: WeekSchedule | null;
  /** `false` = la agencia solo despacha: no se puede elegir como destino. */
  receivesShipments: boolean;
  /** Acepta envíos aéreos (solo Shalom lo informa). */
  airService?: boolean;
  /** Se puede despachar desde aquí (solo Shalom lo informa: algunas solo reciben). */
  sendsShipments?: boolean;
  /** Lo más grande que la agencia recibe (solo Shalom lo informa); `null` si no lo dice. */
  receiveLimit?: AgencyLimit | null;
  /** Lo más grande que se despacha desde la agencia (solo Shalom lo informa); `null` si no lo dice. */
  sendLimit?: AgencyLimit | null;
  raw?: unknown;
}

/** Tamaño de caja de Shalom, de menor a mayor. */
export const BOX_SIZES = ['envelope', 'xxs', 'xs', 's', 'm', 'l'] as const;
export type BoxSize = (typeof BOX_SIZES)[number];

/**
 * Hasta dónde llega una agencia, como lo publica Shalom: por tamaño de caja ("HASTA PAQUETE M")
 * o por peso y volumen de cada bulto ("HASTA 75 KG / 0.5 M3"). Lo que no aplica va en `null`.
 */
export interface AgencyLimit {
  /** El texto de Shalom, tal cual. */
  label: string;
  /** La caja más grande (`m` o `l`); con límite por caja no se puede "otra medida". */
  maxPackage: BoxSize | null;
  maxWeightKg: number | null;
  maxVolumeM3: number | null;
}

/**
 * Departamento, provincia o distrito. `id` es el ubigeo del INEI: 2 dígitos el
 * departamento, 4 la provincia y 6 el distrito (iguales en Shalom y Olva).
 */
export interface Place {
  id: string;
  name: string;
}

/**
 * Contrato común de un courier. Cada adaptador (Shalom, Olva) lo implementa.
 * Mantener esta frontera estable es lo que nos deja, más adelante, extraer un
 * módulo a su propio servicio sin reescribir a los consumidores.
 */
export interface CourierAdapter {
  readonly carrier: 'shalom' | 'olva';
  /** `null` = el courier no tiene esa guía. */
  track(query: TrackQuery): Promise<TrackingResult | null>;
  agencies(filter?: { q?: string; department?: string; province?: string; district?: string }): Promise<Agency[]>;
  departments(): Promise<Place[]>;
  /** `null` = no existe ese departamento. */
  provinces(department: string): Promise<Place[] | null>;
  /** `null` = no existe esa provincia en ese departamento. */
  districts(department: string, province: string): Promise<Place[] | null>;
}
