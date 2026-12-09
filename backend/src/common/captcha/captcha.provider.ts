import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';

/**
 * Resuelve un token de reCAPTCHA (v3 o Enterprise) para una `action` de Shalom u Olva.
 * Implementaciones futuras: pool de navegadores Playwright con IP peruana,
 * o un servicio externo de resolución. Ver docs/investigacion-upstreams.md §5.
 */
export abstract class CaptchaProvider {
  /**
   * `site`: dónde se genera el token. El token v3 lleva el dominio donde se
   * resolvió, así que el login de Shalom Pro se resuelve en pro.shalom.pe.
   */
  abstract getToken(action: string, site?: CaptchaSite): Promise<string>;
}

/**
 * web = shalom.com.pe (rastreo, tarifas); pro = pro.shalom.pe (login de Shalom Pro);
 * olva = registrodeenvios.olvacourier.com (reCAPTCHA Enterprise del registro de envíos).
 */
export type CaptchaSite = 'web' | 'pro' | 'olva';

export const CAPTCHA_PROVIDER = Symbol('CAPTCHA_PROVIDER');

/**
 * Proveedor por defecto: no resuelve captcha. Las operaciones que lo requieren
 * (rastreo y tarifas de Shalom, login de Shalom Pro, registro de Olva) devuelven 503 hasta
 * configurar un proveedor real. El mensaje lo lee el cliente de la API: la variable a
 * configurar solo va al log.
 */
@Injectable()
export class NoneCaptchaProvider extends CaptchaProvider {
  private readonly logger = new Logger(NoneCaptchaProvider.name);

  getToken(action: string, site: CaptchaSite = 'web'): Promise<string> {
    this.logger.warn(`Se pidió un reCAPTCHA (${site}, action="${action}") con SHALOM_CAPTCHA_PROVIDER=none`);
    throw new HttpException(
      {
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'Captcha Not Configured',
        message: `Esta operación no está disponible por ahora: ${site === 'olva' ? 'Olva' : 'Shalom'} pide resolver un reCAPTCHA que la API no resuelve en este momento.`,
      },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
