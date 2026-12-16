import { z } from 'zod';

/** `VAR=` vacío en el .env cuenta como no definida. */
const optionalUrl = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.string().url().optional(),
);

/** Esquema de variables de entorno. Falla el arranque si algo es inválido. */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  // Si está definida, Auth persiste en Postgres (Prisma). Si no, store en memoria.
  DATABASE_URL: optionalUrl,
  // Solo la usa la CLI de Prisma para migraciones; aquí se valida si existe.
  DIRECT_DATABASE_URL: optionalUrl,

  DEV_API_KEY: z.string().optional(),
  // Secreto del worker (Cloud Scheduler → POST /v1/internal/cron/tick). Sin él, el worker no corre.
  CRON_SECRET: z.string().min(24).optional(),
  DEV_API_KEY_MONTHLY_LIMIT: z.coerce.number().int().positive().default(100000),
  API_KEYS: z.string().optional(),

  HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  HTTP_RETRIES: z.coerce.number().int().min(0).max(5).default(2),

  OLVA_WP_BASE: z.string().url().default('https://www.olvacourier.com'),
  OLVA_TRACKING_BASE: z.string().url().default('https://reports.olvaexpress.pe'),
  // Registro de envíos de Olva (flujo de invitado de registrodeenvios.olvacourier.com).
  OLVA_REGISTRO_API: z.string().url().default('https://service-registro-envios-prod.olvacourier.com'),
  OLVA_REGISTRO_WEB: z.string().url().default('https://registrodeenvios.olvacourier.com'),
  OLVA_RECAPTCHA_SITEKEY: z.string().default('6Lfa4NosAAAAADgRBeI_fElqt1l4bmxfDCLX2Typ'),
  OLVA_TRACKING_APIKEY: z
    .string()
    .default(
      'a82e5d192fae9bbfee43a964024498e87dfecb884b67c7e95865a3bb07b607dd',
    ),

  SHALOM_WEB_BASE: z.string().url().default('https://shalom.com.pe'),
  // Portal Shalom Pro: con la cuenta del cliente se crean guías a su nombre.
  SHALOM_PRO_BASE: z.string().url().default('https://pro.shalom.pe'),
  SHALOM_RECAPTCHA_SITEKEY: z
    .string()
    .default('6LeGp5EtAAAAADF5427odqjDKEoxPudnerojGTt2'),
  SHALOM_CAPTCHA_PROVIDER: z.enum(['none', 'playwright', 'remote']).default('none'),
  // URL del servicio remoto de captcha (captcha-service.mjs). Solo para SHALOM_CAPTCHA_PROVIDER=remote.
  SHALOM_CAPTCHA_REMOTE_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),
  SHALOM_CAPTCHA_REMOTE_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // Proxy HTTP para Playwright (captcha local). Ej: http://user:pass@proxy.packetstream.io:31112
  SHALOM_CAPTCHA_PROXY_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // Proxy HTTP/SOCKS para los requests del web client (fetch a Shalom). Ej: http://user:pass@gw.dataimpulse.com:823
  SHALOM_WEB_PROXY_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // Cómo pide el proveedor de SHALOM_WEB_PROXY_URL una sesión fija con IP de Perú: plantilla del
  // usuario con {user} y {sid}. DataImpulse: '{user}__cr.pe__sid.{sid}' (por defecto).
  // Geonode: '{user}-country-pe-lifetime-30-session-{sid}' (con el puerto sticky, 10000-10900).
  SHALOM_WEB_PROXY_STICKY: z.preprocess((v) => (v === '' ? undefined : v), z.string().default('{user}__cr.pe__sid.{sid}')),
  // Proxy de respaldo: se usa solo cuando el principal lo rechaza (p. ej. DataImpulse sin saldo,
  // 407 TRAFFIC_EXHAUSTED); se vuelve al principal cuando da servicio otra vez. Ver proxy-pool.ts.
  SHALOM_WEB_PROXY_FALLBACK_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  SHALOM_WEB_PROXY_FALLBACK_STICKY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  SHALOM_CAPTCHA_HEADLESS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  SHALOM_CAPTCHA_POOL_SIZE: z.coerce.number().int().min(1).max(8).default(1),
  SHALOM_CAPTCHA_NAV_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  SHALOM_CAPTCHA_TOKEN_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
  SHALOM_CAPTCHA_PAGE_TTL_MS: z.coerce.number().int().positive().default(600000),
  // Búsquedas de guías por minuto que se le hacen a Shalom (por instancia). Shalom corta
  // 60 s a la IP que pasa de ~20 por minuto: se va más lento, con margen.
  SHALOM_TRACK_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(15),
  // Guía con la que la página de estado prueba el rastreo de Shalom: "numero:clave" o un
  // ose_id. Sin ella, se usa la última guía que alguien rastreó.
  // Cuenta de Shalom Pro de la plataforma para rastrear (desde el 30-nov-2026 Shalom pide login):
  // la usan los clientes sin cuenta de Shalom Pro conectada y la página de estado.
  // Rastrear con sesión de Shalom Pro (ShalomTrackingAuth). Apagado: el 1-dic Shalom también
  // rechazaba el captcha del login. Encenderlo solo cuando la prueba
  // scripts/probes/shalom-tracking-login-probe.mjs pase.
  SHALOM_TRACKING_LOGIN: z.preprocess((v) => v === 'true' || v === '1', z.boolean()).default(false),
  // 'browser': rastreo arbitrario con patchright headless por la IP peruana (pasa el reCAPTCHA v3).
  // 'api' (defecto): fetch + token de servicio (hoy bloqueado por el captcha). Las guías creadas por
  // la API se rastrean antes con la cuenta Pro en ambos modos.
  SHALOM_TRACKING_MODE: z.enum(['api', 'browser']).default('api'),
  SHALOM_TRACKING_EMAIL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  SHALOM_TRACKING_PASSWORD: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  SHALOM_STATUS_GUIDE: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^\d+(:\w+)?$/).optional()),

  // Llave con la que se cifran en la BD las claves SOL y los certificados de los
  // clientes (AES-256-GCM). Sin ella no se pueden guardar credenciales: solo beta.
  SUNAT_SECRETS_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
  // URL pública de esta API, para los enlaces de descarga (XML, CDR, PDF).
  // Sin ella se usa el host de cada request.
  PUBLIC_API_URL: optionalUrl,
  SUNAT_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  // Índice del padrón reducido del RUC (lo genera scripts/padron-build.mjs):
  // gs://bucket/prefijo en producción, o una carpeta local. Sin ella no hay consulta RUC/DNI.
  PADRON_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // Índice del padrón RENIEC (lo genera scripts/reniec-build.mjs):
  // r2://bucket/prefijo (Cloudflare R2) o gs://bucket/prefijo. Con él, /sunat/dni/:dni devuelve
  // el nombre de cualquier persona con DNI, no solo quienes tienen RUC en SUNAT.
  RENIEC_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // Credenciales de Cloudflare R2 (necesarias cuando alguna URL comienza con r2://).
  R2_ACCOUNT_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  R2_ACCESS_KEY_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  R2_SECRET_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // Secreto con el que el portal (frontend/) llama a /v1/internal/portal/*. Sin él, esas rutas no existen.
  PORTAL_API_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(24).optional()),

  // Avisos por correo del worker (cuota, webhook caído, certificado de SUNAT) con Resend.
  // Sin la key no se manda nada.
  RESEND_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  EMAIL_FROM: z.string().min(3).default("Mathyu's APIs <avisos@mathyusolutions.com>"),
  // A dónde llegan las respuestas de los clientes.
  EMAIL_REPLY_TO: z.string().email().default('mathyusolutions@gmail.com'),
  // Panel de los clientes, para los enlaces de los correos.
  PANEL_URL: z.string().url().default('https://apis.mathyusolutions.com'),
  // Quiénes reciben las alertas de la página de estado (un servicio caído y cuando vuelve),
  // separados por ";". Sin ella, EMAIL_REPLY_TO.
  ADMIN_EMAILS: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),

  // Aviso al admin antes de que Neon agote las horas de cómputo del mes (la API se cae sin la
  // base). Sin NEON_API_KEY no se revisa. Una API key de Neon con acceso al proyecto.
  NEON_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  NEON_PROJECT_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // CU-hora del mes en el plan de Neon (Free: 100 por proyecto).
  NEON_COMPUTE_QUOTA_HOURS: z.coerce.number().positive().default(100),

  // WhatsApp (API de WhatsApp Cloud, app de Meta de Mathyu's Solutions como Tech Provider).
  // Clave secreta de la app de Meta: firma cada webhook (X-Hub-Signature-256). Sin ella el webhook no existe.
  WHATSAPP_APP_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(16).optional()),
  // Lo que Meta manda al verificar la URL del webhook (hub.verify_token). Lo elegimos nosotros.
  WHATSAPP_VERIFY_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(16).optional()),
  WHATSAPP_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v27.0'),
  // Cuánto calla el bot en un chat después de que alguien del negocio responde desde la app.
  WHATSAPP_HANDOFF_MINUTES: z.coerce.number().int().min(5).max(7 * 24 * 60).default(360),
  // Llaves de la plataforma para la IA (Anthropic y OpenAI); un número puede traer la suya.
  ANTHROPIC_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  OPENAI_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Configuración de entorno inválida:\n${details}`);
  }
  return parsed.data;
}
