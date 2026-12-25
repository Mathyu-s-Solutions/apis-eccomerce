// Atribución de registro (UTM) — compartido por cliente y servidor.
// Sin datos personales: solo UTM, ruta de llegada y dominio de referencia.

export const ATTR_COOKIE = "mx_signup_attr";
export const ATTR_STORAGE_KEY = "mx_signup_attr";
export const ATTR_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 días

export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
export type UtmKey = (typeof UTM_KEYS)[number];

export type SignupAttribution = Partial<Record<UtmKey, string>> & {
  landing_path?: string; // p. ej. "/register"
  referrer_host?: string; // p. ej. "mathyusolutions.com" (solo dominio, nunca la URL completa)
  captured_at?: string; // ISO 8601
};

const SAFE_VALUE = /^[a-z0-9._\-]{1,100}$/;

/** Normaliza un valor UTM: minúsculas, espacios→guion, solo [a-z0-9._-], máx. 100. */
export function cleanValue(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 100);
  return SAFE_VALUE.test(v) ? v : undefined;
}

/** Lee las UTM de un query string. Devuelve null si no hay ninguna UTM válida. */
export function fromSearch(search: string, extra?: { path?: string; referrer?: string; now?: Date }): SignupAttribution | null {
  const params = new URLSearchParams(search);
  const out: SignupAttribution = {};
  for (const k of UTM_KEYS) {
    const v = cleanValue(params.get(k));
    if (v) out[k] = v;
  }
  if (!UTM_KEYS.some((k) => out[k])) return null;
  if (extra?.path) out.landing_path = extra.path.split("?")[0].slice(0, 200);
  if (extra?.referrer) {
    try {
      out.referrer_host = new URL(extra.referrer).hostname.slice(0, 100);
    } catch {
      /* referrer inválido: se ignora */
    }
  }
  out.captured_at = (extra?.now ?? new Date()).toISOString();
  return out;
}

/** Valida/limpia un objeto que llega del cliente (cookie o body). Nunca confía en la entrada. */
export function sanitize(input: unknown): SignupAttribution | null {
  if (!input || typeof input !== "object") return null;
  const src = input as Record<string, unknown>;
  const out: SignupAttribution = {};
  for (const k of UTM_KEYS) {
    const v = cleanValue(src[k]);
    if (v) out[k] = v;
  }
  if (!UTM_KEYS.some((k) => out[k])) return null;
  if (typeof src.landing_path === "string" && /^\/[\w\-/.]{0,199}$/.test(src.landing_path)) out.landing_path = src.landing_path;
  if (typeof src.referrer_host === "string" && /^[a-z0-9.\-]{1,100}$/i.test(src.referrer_host)) out.referrer_host = src.referrer_host.toLowerCase();
  if (typeof src.captured_at === "string" && !Number.isNaN(Date.parse(src.captured_at))) out.captured_at = new Date(src.captured_at).toISOString();
  return out;
}

/** Decodifica el valor de la cookie (JSON url-encoded). */
export function parseCookieValue(value: string | undefined): SignupAttribution | null {
  if (!value) return null;
  try {
    return sanitize(JSON.parse(decodeURIComponent(value)));
  } catch {
    return null;
  }
}

export function serializeCookieValue(attr: SignupAttribution): string {
  return encodeURIComponent(JSON.stringify(attr));
}
