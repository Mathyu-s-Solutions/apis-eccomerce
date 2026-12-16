import type { Env } from './env.validation';

/**
 * Config tipada y namespaced que consume la app. Se construye desde el entorno
 * ya validado por `validateEnv`.
 */
export interface AppConfig {
  nodeEnv: Env['NODE_ENV'];
  port: number;
  logLevel: Env['LOG_LEVEL'];
  http: {
    timeoutMs: number;
    retries: number;
  };
  cron: {
    secret?: string;
  };
  portal: {
    secret?: string;
  };
  email: {
    resendApiKey?: string;
    from: string;
    replyTo: string;
    panelUrl: string;
    /** Alertas de la página de estado. */
    adminEmails: string[];
  };
  auth: {
    databaseUrl?: string;
    devApiKey?: string;
    devApiKeyMonthlyLimit: number;
    apiKeysJson?: string;
  };
  olva: {
    wpBase: string;
    trackingBase: string;
    trackingApiKey: string;
    registroApi: string;
    registroWeb: string;
    recaptchaSiteKey: string;
  };
  publicUrl?: string;
  /** Consumo de Neon (aviso antes de agotar el mes). */
  neon: {
    apiKey?: string;
    projectId?: string;
    computeQuotaHours: number;
  };
  sunat: {
    secretsKey?: string;
    timeoutMs: number;
    padronUrl?: string;
    reniecUrl?: string;
  };
  /** Bot de WhatsApp (API de WhatsApp Cloud). */
  whatsapp: {
    appSecret?: string;
    verifyToken?: string;
    graphVersion: string;
    handoffMinutes: number;
    anthropicApiKey?: string;
    openaiApiKey?: string;
  };
  r2?: {
    accountId: string;
    accessKeyId: string;
    secretKey: string;
  };
  shalom: {
    webBase: string;
    proBase: string;
    recaptchaSiteKey: string;
    captchaProvider: Env['SHALOM_CAPTCHA_PROVIDER'];
    /** Guía de la página de estado: "numero:clave" o un ose_id. */
    statusGuide?: string;
    /** Búsquedas de guías por minuto a Shalom (por instancia). */
    trackPerMinute: number;
    /** Proxy HTTP para los requests del web client (fetch a Shalom). Ej: DataImpulse. */
    webProxyUrl?: string;
    /** Plantilla del usuario del proxy para una sesión fija con IP de Perú (ver sticky-proxy.ts). */
    webProxySticky?: string;
    /** Proxy de respaldo (y su plantilla) cuando el principal no da servicio (ver proxy-pool.ts). */
    webProxyFallbackUrl?: string;
    webProxyFallbackSticky?: string;
    /** Cuenta de Shalom Pro de la plataforma para rastrear (ver ShalomTrackingAuth). */
    tracking: { login: boolean; email?: string; password?: string };
    /** Cómo rastrea el público arbitrario: 'browser' (patchright) o 'api' (fetch + token). */
    trackingMode: Env['SHALOM_TRACKING_MODE'];
    captcha: {
      headless: boolean;
      poolSize: number;
      navTimeoutMs: number;
      tokenTimeoutMs: number;
      pageTtlMs: number;
      remoteUrl?: string;
      remoteSecret?: string;
      proxyUrl?: string;
    };
  };
}

export function buildConfig(env: Env): AppConfig {
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    http: {
      timeoutMs: env.HTTP_TIMEOUT_MS,
      retries: env.HTTP_RETRIES,
    },
    cron: {
      secret: env.CRON_SECRET,
    },
    portal: {
      secret: env.PORTAL_API_SECRET,
    },
    email: {
      resendApiKey: env.RESEND_API_KEY,
      from: env.EMAIL_FROM,
      replyTo: env.EMAIL_REPLY_TO,
      panelUrl: env.PANEL_URL.replace(/\/+$/, ''),
      // ";" y no ",": en `gcloud run deploy --set-env-vars` la coma separa variables.
      adminEmails: (env.ADMIN_EMAILS ?? env.EMAIL_REPLY_TO).split(';').map((e) => e.trim()).filter(Boolean),
    },
    auth: {
      databaseUrl: env.DATABASE_URL,
      devApiKey: env.DEV_API_KEY,
      devApiKeyMonthlyLimit: env.DEV_API_KEY_MONTHLY_LIMIT,
      apiKeysJson: env.API_KEYS,
    },
    olva: {
      wpBase: env.OLVA_WP_BASE,
      trackingBase: env.OLVA_TRACKING_BASE,
      trackingApiKey: env.OLVA_TRACKING_APIKEY,
      registroApi: env.OLVA_REGISTRO_API,
      registroWeb: env.OLVA_REGISTRO_WEB,
      recaptchaSiteKey: env.OLVA_RECAPTCHA_SITEKEY,
    },
    publicUrl: env.PUBLIC_API_URL?.replace(/\/+$/, ''),
    neon: {
      apiKey: env.NEON_API_KEY?.trim(),
      projectId: env.NEON_PROJECT_ID,
      computeQuotaHours: env.NEON_COMPUTE_QUOTA_HOURS,
    },
    sunat: {
      secretsKey: env.SUNAT_SECRETS_KEY,
      timeoutMs: env.SUNAT_TIMEOUT_MS,
      padronUrl: env.PADRON_URL,
      reniecUrl: env.RENIEC_URL,
    },
    whatsapp: {
      appSecret: env.WHATSAPP_APP_SECRET,
      verifyToken: env.WHATSAPP_VERIFY_TOKEN,
      graphVersion: env.WHATSAPP_GRAPH_VERSION,
      handoffMinutes: env.WHATSAPP_HANDOFF_MINUTES,
      anthropicApiKey: env.ANTHROPIC_API_KEY?.trim(),
      openaiApiKey: env.OPENAI_API_KEY?.trim(),
    },
    r2: env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_KEY
      ? { accountId: env.R2_ACCOUNT_ID, accessKeyId: env.R2_ACCESS_KEY_ID, secretKey: env.R2_SECRET_KEY }
      : undefined,
    shalom: {
      webBase: env.SHALOM_WEB_BASE,
      proBase: env.SHALOM_PRO_BASE,
      recaptchaSiteKey: env.SHALOM_RECAPTCHA_SITEKEY,
      captchaProvider: env.SHALOM_CAPTCHA_PROVIDER,
      statusGuide: env.SHALOM_STATUS_GUIDE,
      trackPerMinute: env.SHALOM_TRACK_PER_MINUTE,
      webProxyUrl: env.SHALOM_WEB_PROXY_URL,
      webProxySticky: env.SHALOM_WEB_PROXY_STICKY,
      webProxyFallbackUrl: env.SHALOM_WEB_PROXY_FALLBACK_URL,
      webProxyFallbackSticky: env.SHALOM_WEB_PROXY_FALLBACK_STICKY,
      tracking: { login: env.SHALOM_TRACKING_LOGIN, email: env.SHALOM_TRACKING_EMAIL?.trim(), password: env.SHALOM_TRACKING_PASSWORD },
      trackingMode: env.SHALOM_TRACKING_MODE,
      captcha: {
        headless: env.SHALOM_CAPTCHA_HEADLESS,
        poolSize: env.SHALOM_CAPTCHA_POOL_SIZE,
        navTimeoutMs: env.SHALOM_CAPTCHA_NAV_TIMEOUT_MS,
        tokenTimeoutMs: env.SHALOM_CAPTCHA_TOKEN_TIMEOUT_MS,
        pageTtlMs: env.SHALOM_CAPTCHA_PAGE_TTL_MS,
        remoteUrl: env.SHALOM_CAPTCHA_REMOTE_URL,
        remoteSecret: env.SHALOM_CAPTCHA_REMOTE_SECRET,
        proxyUrl: env.SHALOM_CAPTCHA_PROXY_URL,
      },
    },
  };
}

export const CONFIG_TOKEN = 'APP_CONFIG';
