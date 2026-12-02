import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CAPTCHA_PROVIDER, type CaptchaProvider } from '../../common/captcha/captcha.provider';
import { SecretBox } from '../../common/crypto/secret-box';
import { UpstreamError } from '../../common/errors/upstream.error';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_PRO_ACCOUNT } from './dto/shalom-pro.dto';
import { ShalomAuthError, type ShalomPost, ShalomWebClient } from './shalom-web.client';

/** Cuenta de la plataforma (SHALOM_TRACKING_EMAIL/PASSWORD). */
export const PLATFORM = 'platform';
/** Un cliente sin cuenta de Shalom Pro (o con una que no entra) no se vuelve a mirar en la base por este tiempo. */
const SKIP_MS = 6 * 60 * 60_000;
/** El token se renueva un poco antes de vencer. */
const MARGIN_MS = 2 * 60_000;
/** Si Shalom no dice cuánto dura el token. */
const DEFAULT_TTL_S = 3600;

interface Credentials {
  key: string;
  email: string;
  password: string;
}

/**
 * Shalom rechazó el captcha del login ("Verificación de seguridad fallida."), no la cuenta: con
 * la de la plataforma pasaría lo mismo, y la del cliente sigue sirviendo.
 */
const captchaRejected = (err: unknown): boolean => err instanceof Error && /verificaci[oó]n de seguridad/i.test(err.message);

/**
 * Sesión de Shalom Pro para rastrear.
 *
 * Desde el 30-nov-2026 Shalom exige iniciar sesión con una cuenta de Shalom Pro para rastrear
 * ("Inicia sesión para rastrear tu envío"): rastrea/buscar y rastrea/estados llevan
 * `X-Auth-Token` (el access_token de POST /api/v1/web/pro/login, con un captcha de action
 * rastrea_login); sin él, nginx responde 403.
 *
 * Cada cliente rastrea con su cuenta de Shalom Pro conectada (la de crear guías, que ya está
 * guardada cifrada), como pide Shalom; si no tiene, o la suya no entra, con la cuenta de la
 * plataforma, que también usan la página de estado y los clientes que solo rastrean. Los tokens
 * quedan en memoria: la base solo se lee al iniciar sesión.
 */
@Injectable()
export class ShalomTrackingAuth {
  private readonly logger = new Logger(ShalomTrackingAuth.name);
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();
  private readonly logins = new Map<string, Promise<string>>();
  /** Clientes cuya cuenta no se usa (no tienen, o no entra) → hasta cuándo. */
  private readonly skip = new Map<string, number>();

  constructor(
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    private readonly web: ShalomWebClient,
    @Inject(CAPTCHA_PROVIDER) private readonly captcha: CaptchaProvider,
    private readonly prisma: PrismaService,
    @Optional() private readonly secrets?: SecretBox,
  ) {}

  /** Si se rastrea con sesión (SHALOM_TRACKING_LOGIN). Apagado, el rastreo va sin login. */
  get enabled(): boolean {
    return this.config.shalom.tracking.login;
  }

  /** Token para rastrear en nombre de `userId` (o de la plataforma). `fresh`: se acaba de iniciar sesión. */
  async token(userId?: string, now = Date.now()): Promise<{ key: string; token: string; fresh: boolean }> {
    const userKey = userId ? `user:${userId}` : null;
    if (userKey) {
      const hit = this.cached(userKey, now);
      if (hit) return { key: userKey, token: hit, fresh: false };
      if ((this.skip.get(userId!) ?? 0) <= now) {
        const creds = await this.clientCredentials(userId!);
        if (!creds) this.skip.set(userId!, now + SKIP_MS);
        else {
          try {
            return { key: userKey, token: await this.login(creds), fresh: true };
          } catch (err) {
            // Su cuenta no entra (cambió la contraseña): rastrea con la de la plataforma.
            if (!(err instanceof ShalomAuthError) && !(err instanceof UpstreamError && err.getStatus() === 400)) throw err;
            this.logger.warn(`La cuenta de Shalom Pro del cliente ${userId} no inició sesión para rastrear: ${err.message}`);
            this.skip.set(userId!, now + SKIP_MS);
          }
        }
      }
    }
    const platform = this.platformCredentials();
    if (!platform) {
      throw new UpstreamError(
        'shalom',
        'Shalom ahora pide iniciar sesión con una cuenta de Shalom Pro para rastrear guías: conecta la tuya con PUT /v1/shalom/pro/account.',
        { status: 503 },
      );
    }
    const cached = this.cached(PLATFORM, now);
    return cached ? { key: PLATFORM, token: cached, fresh: false } : { key: PLATFORM, token: await this.login(platform), fresh: true };
  }

  /**
   * Inicia sesión dentro de la sesión de rastreo aislada (`isolated`), con el mismo `post` (mismo
   * `sessionKey`) que usará el rastreo. Devuelve `{ 'x-auth-token': token }` para inyectar en las
   * llamadas de esa sesión. Como `token()`: con la cuenta del cliente; si no tiene, o la suya no
   * entra (cambió la contraseña), con la de la plataforma. Un cliente sin cuenta, o con una que no
   * entra, no se vuelve a mirar en la base por SKIP_MS.
   */
  async loginInSession(post: ShalomPost, userId?: string, now = Date.now()): Promise<Record<string, string>> {
    if (userId && (this.skip.get(userId) ?? 0) <= now) {
      // Si la base no responde, rastrea con la de la plataforma sin marcarlo (se vuelve a mirar).
      const creds = await this.clientCredentials(userId).catch(() => undefined);
      if (creds === null) this.skip.set(userId, now + SKIP_MS);
      if (creds) {
        try {
          return await this.loginWith(post, creds);
        } catch (err) {
          if (!(err instanceof ShalomAuthError) && !(err instanceof UpstreamError && err.getStatus() === 400)) throw err;
          // Fue el captcha: sin probar la de la plataforma (otro captcha, mismo rechazo) ni dejar
          // de usar la del cliente por SKIP_MS. El rastreo se pausa (ver ShalomService.lookup).
          if (captchaRejected(err)) throw err;
          this.logger.warn(`La cuenta de Shalom Pro del cliente ${userId} no inició sesión para rastrear: ${err.message}`);
          this.skip.set(userId, now + SKIP_MS);
        }
      }
    }
    const platform = this.platformCredentials();
    if (!platform) {
      throw new UpstreamError(
        'shalom',
        'Shalom ahora pide iniciar sesión con una cuenta de Shalom Pro para rastrear guías: conecta la tuya con PUT /v1/shalom/pro/account.',
        { status: 503 },
      );
    }
    return this.loginWith(post, platform);
  }

  private async loginWith(post: ShalomPost, creds: Credentials): Promise<Record<string, string>> {
    // 'pro' → Surfsky navega a pro.shalom.pe/login (la página real del login) para un score mayor.
    const recaptcha = await this.captcha.getToken('rastrea_login', 'pro');
    const res = await post<{ data?: { token?: { access_token?: string; expires_in?: number } } }>('pro/login', {
      email: creds.email,
      password: creds.password,
      recaptcha_token: recaptcha,
    });
    const token = res?.data?.token?.access_token;
    if (!token) throw new UpstreamError('shalom', 'Shalom no devolvió la sesión para rastrear', { status: 502 });
    this.logger.log(`Login de rastreo OK para ${creds.key}`);
    return { 'x-auth-token': token };
  }

  /** Shalom rechazó el token: el próximo rastreo vuelve a iniciar sesión. */
  invalidate(key: string): void {
    this.tokens.delete(key);
  }

  /** El cliente conectó o quitó su cuenta de Shalom Pro: se vuelve a mirar. */
  forget(userId: string): void {
    this.skip.delete(userId);
    this.tokens.delete(`user:${userId}`);
  }

  private cached(key: string, now: number): string | null {
    const hit = this.tokens.get(key);
    return hit && hit.expiresAt - MARGIN_MS > now ? hit.token : null;
  }

  /** Inicia sesión (una a la vez por cuenta). */
  private login(creds: Credentials): Promise<string> {
    const pending = this.logins.get(creds.key);
    if (pending) return pending;
    const run = (async () => {
      const recaptcha = await this.captcha.getToken('rastrea_login');
      const res = await this.web.post<{ data?: { token?: { access_token?: string; expires_in?: number } } }>('pro/login', {
        email: creds.email,
        password: creds.password,
        recaptcha_token: recaptcha,
      });
      const t = res?.data?.token;
      if (!t?.access_token) throw new UpstreamError('shalom', 'Shalom no devolvió la sesión para rastrear', { status: 502 });
      this.tokens.set(creds.key, { token: t.access_token, expiresAt: Date.now() + (t.expires_in || DEFAULT_TTL_S) * 1000 });
      return t.access_token;
    })().finally(() => this.logins.delete(creds.key));
    this.logins.set(creds.key, run);
    return run;
  }

  /** La cuenta de Shalom Pro del cliente: la principal o, si no, la primera que conectó. */
  private async clientCredentials(userId: string): Promise<Credentials | null> {
    if (!this.prisma.enabled || !this.secrets?.available) return null;
    const accounts = await this.prisma.shalomProAccount.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
    const account = accounts.find((a) => a.ref === DEFAULT_PRO_ACCOUNT) ?? accounts[0];
    if (!account) return null;
    return { key: `user:${userId}`, email: account.email, password: this.secrets.open(account.password) };
  }

  private platformCredentials(): Credentials | null {
    const { email, password } = this.config.shalom.tracking;
    return email && password ? { key: PLATFORM, email, password } : null;
  }
}
