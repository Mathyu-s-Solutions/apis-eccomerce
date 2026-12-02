import { Module } from '@nestjs/common';
import { SecretBox } from '../../common/crypto/secret-box';
import { ShalomModule } from '../shalom/shalom.module';
import { OlvaModule } from '../olva/olva.module';
import { SunatModule } from '../sunat/sunat.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StatusModule } from '../status/status.module';
import { CronController } from './cron.controller';
import { OlvaSubscriptionsController, ShalomSubscriptionsController } from './subscriptions.controllers';
import { TrackingSubscriptionsService } from './tracking-subscriptions.service';
import { WebhookSender } from './webhook-sender';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';

@Module({
  imports: [ShalomModule, OlvaModule, SunatModule, NotificationsModule, StatusModule],
  controllers: [WebhooksController, ShalomSubscriptionsController, OlvaSubscriptionsController, CronController],
  // SecretBox: para guardar cifrada la clave de las guías de Shalom vigiladas (y rastrearlas por navegador).
  providers: [WebhooksService, TrackingSubscriptionsService, WebhookSender, SecretBox],
})
export class WebhooksModule {}
