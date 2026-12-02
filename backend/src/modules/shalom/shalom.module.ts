import { Module } from '@nestjs/common';
import { CaptchaModule } from '../../common/captcha/captcha.module';
import { SecretBox } from '../../common/crypto/secret-box';
import { ShalomController } from './shalom.controller';
import { ShalomService } from './shalom.service';
import { ShalomWebClient } from './shalom-web.client';
import { ShalomBrowserTracker } from './shalom-browser-tracker';
import { ShalomGuideCache } from './shalom-guide-cache';
import { ShalomTrackingAuth } from './shalom-tracking-auth';
import { ShalomProClient } from './pro/shalom-pro.client';
import { ShalomProController } from './pro/shalom-pro.controller';
import { ShalomProService } from './pro/shalom-pro.service';

@Module({
  imports: [CaptchaModule],
  controllers: [ShalomController, ShalomProController],
  providers: [
    ShalomService,
    ShalomWebClient,
    // Rastreo arbitrario con navegador sigiloso (patchright), cuando SHALOM_TRACKING_MODE=browser.
    ShalomBrowserTracker,
    ShalomGuideCache,
    // Sesión de Shalom Pro para rastrear (Shalom la exige desde el 30-nov-2026).
    ShalomTrackingAuth,
    // Guías con la cuenta de Shalom Pro del cliente (credenciales cifradas).
    SecretBox,
    ShalomProClient,
    ShalomProService,
  ],
  // El cliente web también lo usa el chequeo de la página de estado.
  // ShalomProService lo usa el cron para mantener vivas las sesiones.
  exports: [ShalomService, ShalomWebClient, ShalomProService],
})
export class ShalomModule {}
