import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { UpstreamError } from '../errors/upstream.error';
import { CaptchaProvider, type CaptchaSite } from './captcha.provider';

/**
 * Delega la generación de tokens reCAPTCHA a un servicio externo
 * (captcha-service.mjs corriendo en otra VM / red).
 *
 * Configurar con:
 *   SHALOM_CAPTCHA_PROVIDER=remote
 *   SHALOM_CAPTCHA_REMOTE_URL=http://<ip>:3001
 *   SHALOM_CAPTCHA_REMOTE_SECRET=<secreto>
 */
@Injectable()
export class RemoteCaptchaProvider extends CaptchaProvider {
  private readonly logger = new Logger(RemoteCaptchaProvider.name);

  constructor(@Inject(CONFIG_TOKEN) private readonly config: AppConfig) {
    super();
  }

  async getToken(action: string, site: CaptchaSite = 'web'): Promise<string> {
    const { remoteUrl, remoteSecret } = this.config.shalom.captcha;
    if (!remoteUrl) {
      throw new UpstreamError('shalom-captcha', 'SHALOM_CAPTCHA_REMOTE_URL no configurado', { status: 503 });
    }
    try {
      const res = await fetch(`${remoteUrl}/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(remoteSecret ? { 'x-secret': remoteSecret } : {}),
        },
        body: JSON.stringify({ action, site }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(`HTTP ${res.status}: ${body.error ?? 'error remoto'}`);
      }
      const { token } = await res.json() as { token?: string };
      if (!token) throw new Error('token vacío en respuesta remota');
      this.logger.debug(`Token remoto OK (${site}/${action})`);
      return token;
    } catch (err) {
      throw new UpstreamError(
        site === 'olva' ? 'olva-captcha' : 'shalom-captcha',
        `Captcha remoto falló (${action}): ${String(err)}`,
        { status: 502, cause: err },
      );
    }
  }
}
