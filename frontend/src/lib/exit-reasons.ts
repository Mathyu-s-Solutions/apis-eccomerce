/**
 * Motivos de la encuesta de salida (lib/exit-survey.ts): los botones del correo,
 * la página /encuesta y el admin. El id va en el enlace y en `exit_surveys.reason`:
 * cambia solo la etiqueta, no el id, para no perder las respuestas anteriores.
 */
export const EXIT_REASONS = [
  { id: 'caro', label: 'Me pareció caro' },
  { id: 'no-lo-necesito', label: 'Ya no lo necesito' },
  { id: 'no-funciono', label: 'Algo no funcionó bien' },
  { id: 'otra-opcion', label: 'Me cambié a otra opción' },
  { id: 'otro', label: 'Otro motivo' },
] as const;

export type ExitReason = (typeof EXIT_REASONS)[number]['id'];

export function isExitReason(value: unknown): value is ExitReason {
  return EXIT_REASONS.some((r) => r.id === value);
}

export function exitReasonLabel(id: string): string {
  return EXIT_REASONS.find((r) => r.id === id)?.label ?? id;
}
