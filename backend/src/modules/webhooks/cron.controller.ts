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
import { DeferredWrites, isHalfHourTick } from '../../prisma/deferred-writes';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * En el tick de la :00 se revisan también las guías que vencen antes del de la :30 (las de cada
 * 1-2 h quedan en la :00 desde entonces). Las de cada 30 min las rastrea el de la :30 desde la
 * memoria (planAhead), sin la base.
 */
const PULL_FORWARD_MS = 31 * 60_000;
/** Lo que deja en memoria el tick de la :00: lo que vence hasta lo que adelantará el siguiente. */
const PLAN_AHEAD_MS = 60 * 60_000 + PULL_FORWARD_MS;
/** El turno de la :30 rastrea lo que venció o vence en este margen. */
const HALF_HOUR_DUE_MS = 2 * 60_000;

/**
 * Worker: lo llama Cloud Scheduler cada 30 minutos (a la :00 y :30) con `x-cron-secret` (job `tracking-tick`).
 * Cada tick que toca la base la despierta, y Neon (plan gratis) la deja encendida 5 min
 * después de la última consulta. Por eso solo el de la :00 usa la base, y lo más corto posible:
 *  - :00: primero lo que no la usa: el proxy de Shalom, el navegador de rastreo y las guías que
 *    vencen, rastreadas desde la memoria que dejó el tick anterior (antes eran ~1,5 min de base
 *    despierta mientras se esperaba a Shalom). Después, con la base: escribe lo que las requests
 *    juntaron en memoria (cuota, registro de requests, guías de Shalom, fechas de las guías
 *    revisadas: ver DeferredWrites) y relee las keys; guarda las guías que cambiaron y revisa
 *    las que no estaban en memoria, manda los webhooks pendientes, reintenta los comprobantes
 *    que SUNAT dejó sin responder, manda los avisos por correo (cuota, webhook caído,
 *    certificado de SUNAT por vencer, consumo de Neon), corre los chequeos de la página de
 *    estado y poda el registro de requests. Al final deja en memoria lo que vence hasta el
 *    siguiente y anota cuándo vence lo demás. Una instancia sin memoria (recién levantada) lo
 *    hace todo con la base, como antes.
 *  - :30: lo que no usa la base (proxy de Shalom, navegador de rastreo, sesiones de Shalom Pro
 *    en memoria, chequeos de estado, que se guardan a la :00 salvo que algo cambie) y rastrea
 *    desde la memoria las guías de cada 30 min: solo si una cambió despierta la base para avisar.
 *    Si vence algo más (otra guía, un webhook por reintentar, un comprobante pendiente), hace
 *    el trabajo con la base como antes.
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
    private readonly prisma: PrismaService,
  ) {}

  @Post('tick')
  @HttpCode(HttpStatus.OK)
  async tick(@Headers('x-cron-secret') secret?: string) {
    const expected = this.config.cron.secret;
    if (!expected) throw new NotFoundException();
    const a = Buffer.from(secret ?? '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException();

    if (isHalfHourTick(Date.now())) return this.halfHour();

    // Primero el proxy de Shalom: si el principal se quedó sin saldo, el pre-calentado y el rastreo
    // de este tick ya salen por el de respaldo. No lanza.
    const proxies = await this.shalom.checkProxies();
    // Pre-calienta el navegador de rastreo (modo navegador): lo deja logueado para que el próximo
    // /track no arranque en frío. En paralelo con el resto; se espera al final. No lanza.
    const warmup = this.shalom.warmupTracking().catch(() => undefined);
    const now = new Date();
    const dueBy = new Date(now.getTime() + PULL_FORWARD_MS);
    // Las guías que vencen, desde la memoria del tick anterior: esperar a Shalom no tiene la base
    // despierta. Lo que cambió se guarda más abajo, ya con la base.
    const early = this.subs.planned ? await this.subs.checkRemembered(dueBy, { defer: true, now }) : null;

    // Desde aquí, con la base. Lo juntado en memoria desde el último tick, y relee las keys
    // (revocadas, planes nuevos).
    await this.deferred.flush({ refresh: true });
    // En paralelo con el resto (esperas a servicios externos: ~25 s, hasta ~1.5 min si el
    // rastreo de Shalom no responde). Avisa al admin si algo se cayó o volvió. No lanza.
    const status = this.status.runChecks();
    const settled = early ? await this.subs.settleRemembered() : null;
    // Las que no estaban en memoria (o fallaron desde ella): con la base, como antes.
    const polled = await this.subs.pollDue(100, 5, now, dueBy);
    const tracking = early
      ? { checked: early.checked + polled.checked, changed: (settled?.changed ?? 0) + polled.changed, errors: early.errors + (settled?.errors ?? 0) + polled.errors, fromMemory: early.checked }
      : polled;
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
    await this.planDbWork(now);
    await warmup;
    return { tracking, deliveries, sunat, notifications, requestLog, neon, status: await status, keepAlive, proxies };
  }

  /** El turno de la :30: sin base, salvo que venza algo que la necesita. */
  private async halfHour() {
    const proxies = await this.shalom.checkProxies();
    const warmup = this.shalom.warmupTracking().catch(() => undefined);
    const due = this.deferred.dbWorkDue();
    // Con trabajo que vence, la base se despierta igual: ahí los chequeos se guardan al toque.
    const status = this.status.runChecks({ light: !due });
    const keepAlive = await this.shalomPro.keepAliveCached().catch(() => null);
    let work = {};
    if (due) {
      await this.deferred.flush({ refresh: true });
      const tracking = await this.subs.pollDue();
      const deliveries = await this.webhooks.dispatchDue();
      const sunat = await this.sunat.pollDue();
      await this.planDbWork(new Date());
      work = { tracking, deliveries, sunat };
    } else {
      const tracking = await this.subs.checkRemembered(new Date(Date.now() + HALF_HOUR_DUE_MS));
      // Hubo cambios: la base ya se despertó para guardarlos; los avisos salen ahora.
      const deliveries = tracking.changed ? await this.webhooks.dispatchDue() : undefined;
      work = { tracking, deliveries };
    }
    await warmup;
    return { halfHour: true, usedDb: due, ...work, status: await status, keepAlive, proxies };
  }

  /**
   * Deja en memoria las guías que los turnos que vienen rastrean sin la base (la :30, y la :00
   * antes de despertarla), y anota cuándo vence lo próximo que sí la necesita. No lanza.
   */
  private async planDbWork(now: Date): Promise<void> {
    if (!this.prisma.enabled) return;
    try {
      const [subs, deliveries, documents] = await Promise.all([
        this.subs.planAhead(new Date(now.getTime() + PLAN_AHEAD_MS)),
        this.prisma.webhookDelivery.aggregate({ where: { status: 'pending' }, _min: { nextAttemptAt: true } }),
        this.prisma.sunatDocument.aggregate({ where: { status: 'PENDIENTE', nextCheckAt: { not: null } }, _min: { nextCheckAt: true } }),
      ]);
      const times = [subs, deliveries._min.nextAttemptAt, documents._min.nextCheckAt].filter((d): d is Date => !!d);
      this.deferred.planDbWork(times.length ? new Date(Math.min(...times.map((d) => d.getTime()))) : null);
    } catch {
      // Sin plan, el turno de la :30 no usa la base: lo que venza espera al de la :00.
      this.deferred.planDbWork(null);
    }
  }
}
