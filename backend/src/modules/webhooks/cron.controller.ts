import { timingSafeEqual } from 'node:crypto';
import { Controller, Headers, HttpCode, HttpStatus, Inject, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { Public } from '../../auth/public.decorator';
import { ShalomProService } from '../shalom/pro/shalom-pro.service';
import { ShalomService } from '../shalom/shalom.service';
import { TrackingSubscriptionsService } from './tracking-subscriptions.service';
import { WebhooksService } from './webhooks.service';
import { DocumentsService } from '../sunat/documents.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StatusService } from '../status/status.service';
import { NeonUsageMonitor } from '../status/neon-usage';
import { RequestLogService } from '../../common/request-log/request-log.service';
import { DeferredWrites } from '../../prisma/deferred-writes';

/**
 * Worker: lo llama Cloud Scheduler cada 30 minutos (a la :00 y :30) con `x-cron-secret` (job `tracking-tick`).
 * No más seguido: cada tick despierta Neon, que en el plan gratis sigue encendido 5 min
 * después; cada 10 min se comía las 100 CU-h del mes.
 * Primero escribe lo que las requests juntaron en memoria (cuota, registro de requests, guías
 * de Shalom: ver DeferredWrites), que espera a que el tick despierte la base. Después revisa
 * las guías que tocan, manda los webhooks pendientes, reintenta los comprobantes que SUNAT
 * dejó sin responder, manda los avisos por correo (cuota, webhook caído, certificado de SUNAT
 * por vencer, consumo de Neon), corre los chequeos de la página de estado y poda el registro
 * de requests.
 */
@ApiExcludeController()
@Public()
@Controller('internal/cron')
export class CronController {
  constructor(
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    private readonly subs: TrackingSubscriptionsService,
    private readonly webhooks: WebhooksService,
    private readonly sunat: DocumentsService,
    private readonly notifications: NotificationsService,
    private readonly status: StatusService,
    private readonly requestLog: RequestLogService,
    private readonly deferred: DeferredWrites,
    private readonly neon: NeonUsageMonitor,
    private readonly shalomPro: ShalomProService,
    private readonly shalom: ShalomService,
  ) {}

  @Post('tick')
  @HttpCode(HttpStatus.OK)
  async tick(@Headers('x-cron-secret') secret?: string) {
    const expected = this.config.cron.secret;
    if (!expected) throw new NotFoundException();
    const a = Buffer.from(secret ?? '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException();

    // Lo juntado en memoria desde el último tick, y relee las keys (revocadas, planes nuevos).
    await this.deferred.flush({ refresh: true });
    // Primero el proxy de Shalom: si el principal se quedó sin saldo, el pre-calentado y el rastreo
    // de este tick ya salen por el de respaldo. No lanza.
    const proxies = await this.shalom.checkProxies();
    // Pre-calienta el navegador de rastreo (modo navegador): lo deja logueado para que el próximo
    // /track no arranque en frío. En paralelo con el resto; se espera al final. No lanza.
    const warmup = this.shalom.warmupTracking().catch(() => undefined);
    // En paralelo con el resto (esperas a servicios externos: ~25 s, hasta ~1.5 min si el
    // rastreo de Shalom no responde). Avisa al admin si algo se cayó o volvió. No lanza.
    const status = this.status.runChecks();
    const tracking = await this.subs.pollDue();
    const deliveries = await this.webhooks.dispatchDue();
    const sunat = await this.sunat.pollDue();
    // Después de los webhooks: las entregas que murieron en este tick ya cuentan.
    const notifications = await this.notifications.runDue();
    // El registro de requests del panel de admin guarda 30 días.
    const requestLog = await this.requestLog.prune().catch(() => -1);
    // Aviso al admin si Neon va a agotar las horas del mes. No lanza.
    const neon = await this.neon.check();
    // Mantiene vivas las sesiones de Shalom Pro (rolling session ~1 h). No lanza.
    const keepAlive = await this.shalomPro.keepAliveSessions().catch(() => null);
    await warmup;
    return { tracking, deliveries, sunat, notifications, requestLog, neon, status: await status, keepAlive, proxies };
  }
}
