import { Module } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { CAPTCHA_PROVIDER, NoneCaptchaProvider } from './captcha.provider';
import { PlaywrightCaptchaProvider } from './playwright-captcha.provider';
import { RemoteCaptchaProvider } from './remote-captcha.provider';

/**
 * Captcha compartido por Shalom y Olva: un solo Chromium para los dos. El
 * proveedor sale de SHALOM_CAPTCHA_PROVIDER (none | playwright | remote).
 *
 * remote: delega a captcha-service.mjs corriendo en otra VM (p. ej. Oracle Cloud Free Tier).
 */
@Module({
  providers: [
    NoneCaptchaProvider,
    PlaywrightCaptchaProvider,
    RemoteCaptchaProvider,
    {
      provide: CAPTCHA_PROVIDER,
      inject: [CONFIG_TOKEN, NoneCaptchaProvider, PlaywrightCaptchaProvider, RemoteCaptchaProvider],
      useFactory: (config: AppConfig, none: NoneCaptchaProvider, playwright: PlaywrightCaptchaProvider, remote: RemoteCaptchaProvider) => {
        if (config.shalom.captchaProvider === 'playwright') return playwright;
        if (config.shalom.captchaProvider === 'remote') return remote;
        return none;
      },
    },
  ],
  exports: [CAPTCHA_PROVIDER],
})
export class CaptchaModule {}
