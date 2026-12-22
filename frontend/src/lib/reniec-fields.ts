/**
 * Cómo se muestran los campos del padrón RENIEC en el panel de admin. El backend
 * manda las columnas crudas (`fields`, en el orden de scripts/reniec-build.mjs); aquí
 * se les pone etiqueta y formato. Si algún campo del txt cambia de orden o quieres
 * renombrar algo, se ajusta en este archivo (no hace falta tocar el backend).
 */

/** Orden de las columnas del padrón, igual que en el manifest (`fields`). */
export const RENIEC_FIELD_ORDER = [
  'dni',
  'ap_pat',
  'ap_mat',
  'nombres',
  'fecha_nac',
  'fch_inscripcion',
  'fch_emision',
  'fch_caducidad',
  'ubigeo_nac',
  'ubigeo_dir',
  'direccion',
  'sexo',
  'est_civil',
  'dig_ruc',
  'madre',
  'padre',
] as const;

export type ReniecFieldKey = (typeof RENIEC_FIELD_ORDER)[number];

export const RENIEC_FIELD_LABEL: Record<ReniecFieldKey, string> = {
  dni: 'DNI',
  ap_pat: 'Apellido paterno',
  ap_mat: 'Apellido materno',
  nombres: 'Nombres',
  fecha_nac: 'Fecha de nacimiento',
  fch_inscripcion: 'Fecha de inscripción',
  fch_emision: 'Fecha de emisión del DNI',
  fch_caducidad: 'Caducidad del DNI',
  ubigeo_nac: 'Ubigeo de nacimiento',
  ubigeo_dir: 'Lugar de domicilio',
  direccion: 'Dirección',
  sexo: 'Sexo',
  est_civil: 'Estado civil',
  dig_ruc: 'Dígito verificador del RUC',
  madre: 'Madre',
  padre: 'Padre',
};

/** Valor crudo de un campo por su clave (devuelve '' si el índice no viene). */
export function fieldValue(fields: string[], key: ReniecFieldKey): string {
  return fields[RENIEC_FIELD_ORDER.indexOf(key)] ?? '';
}

export function sexoLabel(raw: string): string {
  if (raw === '1') return 'Masculino';
  if (raw === '2') return 'Femenino';
  return raw || '—';
}

/** Edad en años a partir de una fecha DD/MM/AAAA; null si no se puede leer. */
export function ageFromDdmmyyyy(value: string): number | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const birth = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const beforeBirthday = now.getMonth() < birth.getMonth() || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate());
  if (beforeBirthday) age--;
  return age >= 0 && age < 130 ? age : null;
}
