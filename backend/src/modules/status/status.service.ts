import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { ShalomWebClient } from '../shalom/shalom-web.client';
import { ShalomService, type LookupBy } from '../shalom/shalom.service';
import { ExchangeRateService } from '../sunat/consultas/exchange-rate.service';
import { PadronService } from '../sunat/consultas/padron.service';
import { limaNow } from '../sunat/core/time';
import { BILL_SERVICE_URL } from '../sunat/transport/bill-service';
import { SCOPES, SECURITY } from '../sunat/transport/sunat-rest';
import { ProbeError, runProbe, type CheckResult, type Probe } from './probe';
import { StatusAlerts, type AlertsSummary } from './status-alerts';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** Días de historial de la página (y uno más, para que el primer día del gráfico esté completo). */
const RETENTION_DAYS = 91;
/** RUC de la propia SUNAT: siempre está en el padrón. */
const PROBE_RUC = '20131312955';
/** Un padrón más viejo que esto: SUNAT no publicó uno nuevo o falló el workflow padron-ruc. */
const PADRON_MAX_AGE_DAYS = 7;
/** Una cotización más vieja que esto (un feriado largo con fin de semana llega a 5): el BCRP no publica o no se le puede leer. */
const EXCHANGE_MAX_AGE_DAYS = 5;
const NIL_CLIENT = '00000000-0000-0000-0000-000000000000';
/** Sin ninguna guía conocida, se busca una que no existe (prueba el captcha y la búsqueda). */
const NO_GUIDE: LookupBy = { orderNumber: '99999999', orderCode: 'ZZZZ' };
/** Un rastreo completo de un cliente en estos minutos cuenta como chequeo del rastreo. */
const TRACKED_RECENTLY_MS = 5 * 60_000;
/**
 * Modo navegador (pasivo): el chequeo del rastreo no hace una búsqueda propia para no gastar
 * DataImpulse. Se marca "up" si se rastreó una guía completa en esta ventana —algo más que un
 * turno completo del worker (1 h: a la :30 las suscripciones solo se revisan si vence alguna),
 * para que el rastreo de suscripciones del tick anterior cuente—.
 */
const PASSIVE_TRACKED_MS = 65 * 60_000;
/** Chequeos que leen o escriben la base: no corren en el turno liviano de la :30. */
const NEEDS_DB = new Set(['api', 'sunat-exchange']);

export type StatusSummary =
  | { skipped: 'sin base de datos' }
  | { failed: true }
  | { checked: number; down: string[]; degraded: string[]; alerts: AlertsSummary }
  | { checked: number; down: string[]; degraded: string[]; deferred: number };

function get(url: string | URL, signal: AbortSignal, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, { signal, headers: { 'user-agent': UA, ...headers } });
}

function expectOk(res: Response): void {
  if (!res.ok) throw new ProbeError(`HTTP ${res.status}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function json(res: Response): Promise<any> {
  return res.json().catch(() => null);
}

/** El WSDL del servicio SOAP de comprobantes: si lo entrega, el servicio está arriba. */
async function wsdl(url: string, signal: AbortSignal): Promise<void> {
  const res = await get(`${url}?wsdl`, signal);
  expectOk(res);
  if (!(await res.text()).includes('definitions')) throw new ProbeError('Respuesta inesperada');
}

const shiftDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Página de estado del portal: cada 30 minutos (desde el worker) prueba la API y cada servicio
 * del que depende con una consulta real y liviana, sin captcha ni cuota, y guarda el resultado
 * en `status_checks` (90 días). El portal lee esa tabla directo de la base, así la página sigue
 * respondiendo aunque la API esté caída.
 */
@Injectable()
export class StatusService {
  private readonly logger = new Logger(StatusService.name);
  /** Chequeos del turno liviano que esperan al tick completo para guardarse. */
  private pending: Array<CheckResult & { checkedAt: Date }> = [];
  /** Último estado conocido de cada componente (para saber si algo cambió sin leer la base). */
  private readonly last = new Map<string, CheckResult['status']>();

  constructor(
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly shalomWeb: ShalomWebClient,
    private readonly shalom: ShalomService,
    private readonly padron: PadronService,
    private readonly alerts: StatusAlerts,
    private readonly exchange: ExchangeRateService,
  ) {}

  /**
   * Corre todos los chequeos, los guarda y avisa al admin si algo se cayó o volvió. Nunca lanza.
   *
   * `light` (turno de la :30): sin los chequeos que usan la base, y sin guardar nada si todo
   * sigue como estaba: los resultados esperan en memoria al tick completo de la :00, que los
   * guarda con su hora. Si algo cambió (se cayó, se puso lento o volvió) se guarda y se avisa
   * al toque, aunque eso despierte la base.
   */
  async runChecks(opts: { light?: boolean } = {}): Promise<StatusSummary> {
    if (!this.prisma.enabled) return { skipped: 'sin base de datos' };
    try {
      const checkedAt = new Date();
      // El último error de cada chequeo: va en la alerta al admin, nunca a la página.
      const errors = new Map<string, unknown>();
      const probes = opts.light ? this.probes().filter((p) => !NEEDS_DB.has(p.id)) : this.probes();
      const results = await Promise.all(
        probes.map((p) =>
          runProbe(p, {
            onError: (probe, err) => {
              errors.set(probe.id, err);
              this.logger.warn(`Chequeo de estado ${probe.id} falló: ${String(err)}`);
            },
          }),
        ),
      );
      const ids = (status: CheckResult['status']) => results.filter((r) => r.status === status).map((r) => r.component);
      // Sin saber cómo estaba (instancia nueva), "up" no es noticia.
      const changed = results.some((r) => (this.last.get(r.component) ?? 'up') !== r.status);
      for (const r of results) this.last.set(r.component, r.status);
      if (opts.light && !changed) {
        this.pending.push(...results.map((r) => ({ ...r, checkedAt })));
        return { checked: results.length, down: ids('down'), degraded: ids('degraded'), deferred: this.pending.length };
      }
      const earlier = this.pending;
      this.pending = [];
      try {
        await this.prisma.statusCheck.createMany({ data: [...earlier, ...results.map((r) => ({ ...r, checkedAt }))], skipDuplicates: true });
      } catch (e) {
        // Lo del turno liviano vuelve a esperar (sin crecer sin fin si la base no responde).
        this.pending = [...earlier, ...this.pending].slice(-200);
        throw e;
      }
      await this.prisma.statusCheck.deleteMany({ where: { checkedAt: { lt: new Date(Date.now() - RETENTION_DAYS * 86_400_000) } } });
      const alerts = await this.alerts.notify(results, errors, checkedAt);
      return { checked: results.length, down: ids('down'), degraded: ids('degraded'), alerts };
    } catch (e) {
      this.logger.error(`No se pudieron guardar los chequeos de estado: ${String(e)}`);
      return { failed: true };
    }
  }

  /** Los ids deben coincidir con COMPONENTS de frontend/src/lib/status.ts. */
  probes(): Probe[] {
    const { olva, shalom } = this.config;
    const probes: Probe[] = [
      {
        // El worker corre dentro de la API: si este chequeo se guarda, la API y la base responden.
        id: 'api',
        slowMs: 2_000,
        run: async () => {
          await this.prisma.$queryRaw`SELECT 1`;
        },
      },
      {
        // Abre sesión en shalom.com.pe y pide la versión del catálogo de agencias: el mismo
        // proxy cifrado que usan el rastreo, las agencias y la cotización (sin captcha).
        id: 'shalom-web',
        run: async () => {
          await this.shalomWeb.post('agencias/version', {});
        },
      },
      {
        // El primer paso del login de Shalom Pro (Laravel Sanctum), sin credenciales.
        id: 'shalom-pro',
        run: async (signal) => expectOk(await get(`${shalom.proBase.replace(/\/+$/, '')}/sanctum/csrf-cookie`, signal)),
      },
      {
        // Una guía que no existe: si el servicio y la apikey pública funcionan, Olva responde
        // 404 "Información no encontrada" (con una apikey vencida sería 403). Un `success: false`
        // con otro código es un error de su sistema (su base trabada), aunque venga con HTTP 200.
        id: 'olva-tracking',
        run: async (signal) => {
          const url = new URL(`${olva.trackingBase}/webservice/rest/getTrackingInformation`);
          url.search = new URLSearchParams({ tracking: '1', emision: '26', apikey: olva.trackingApiKey, details: '1' }).toString();
          const res = await get(url, signal, { origin: 'https://tracking.olvaexpress.pe', referer: 'https://tracking.olvaexpress.pe/' });
          const body = await json(res);
          if (res.status === 404 && Number(body?.code) === 404) return;
          if (body?.success === false) {
            throw new ProbeError('Olva respondió con un error de su sistema', { cause: new Error(String(body.msg ?? '').slice(0, 300)) });
          }
          if (res.status === 200) return;
          throw new ProbeError(`HTTP ${res.status}`);
        },
      },
      {
        // Cotiza un sobre Lima → Lima en el WordPress de olvacourier.com (el mismo de las agencias).
        id: 'olva-web',
        slowMs: 8_000,
        run: async (signal) => {
          const form = new FormData();
          const fields = { action: 'olva_calculate_shipping', partner_rate: 'false', ubigeo_code_origin: '150101', ubigeo_code_destiny: '150101', delivery_type: 'D', shipment_type: '1', weight: '0.5', length: '', width: '', height: '' };
          for (const [k, v] of Object.entries(fields)) form.append(k, v);
          const res = await fetch(`${olva.wpBase}/wp-admin/admin-ajax.php`, {
            method: 'POST',
            body: form,
            signal,
            headers: { 'user-agent': UA, origin: olva.wpBase, referer: `${olva.wpBase}/cotizar/`, accept: 'application/json, text/plain, */*' },
          });
          expectOk(res);
          const body = await json(res);
          if (body?.success !== true || !body?.data?.amount) throw new ProbeError('Respuesta inesperada');
        },
      },
      { id: 'sunat-cpe', run: (signal) => wsdl(BILL_SERVICE_URL.produccion, signal) },
      { id: 'sunat-beta', run: (signal) => wsdl(BILL_SERVICE_URL.beta, signal) },
      {
        // Servidor de tokens de las APIs REST (guías, validez, SIRE): a un cliente que no existe
        // le responde 400 con `error`. Un 5xx o algo que no es JSON es una caída.
        id: 'sunat-api',
        run: async (signal) => {
          const res = await fetch(`${SECURITY}/clientesextranet/${NIL_CLIENT}/oauth2/token/`, {
            method: 'POST',
            signal,
            headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'client_credentials', scope: SCOPES.contribuyentes, client_id: NIL_CLIENT, client_secret: 'status' }).toString(),
          });
          if (res.status >= 500) throw new ProbeError(`HTTP ${res.status}`);
          if (typeof (await json(res))?.error !== 'string') throw new ProbeError('Respuesta inesperada');
        },
      },
      {
        // Lo que recibe un cliente en GET /v1/sunat/exchange-rate: la cotización del BCRP o, si
        // el BCRP no responde (su firewall rechaza a ratos con 403 las IP de Google Cloud), la
        // última guardada. Pedirla al BCRP directo dejaba la página en rojo por esos 403 aunque
        // los clientes recibían la cotización. De paso deja guardada la de hoy para los clientes.
        id: 'sunat-exchange',
        // El servicio reintenta el BCRP 3 veces (15 s cada una) antes de usar lo guardado.
        timeoutMs: 30_000,
        slowMs: 10_000,
        run: async () => {
          const rates = await this.exchange.rates().catch((e: unknown) => {
            throw new ProbeError('No se pudo leer la cotización del BCRP', { cause: e instanceof Error && e.cause !== undefined ? e.cause : e });
          });
          if (!rates.USD) throw new ProbeError('El BCRP no trajo la cotización del dólar');
          const today = limaNow().date;
          if (rates.USD.date < shiftDays(today, -EXCHANGE_MAX_AGE_DAYS)) return { degraded: `Cotización al ${rates.USD.date}` };
        },
      },
    ];

    if (shalom.trackingMode === 'browser') {
      // Modo navegador: el chequeo es PASIVO para no gastar DataImpulse en una búsqueda hecha
      // solo para /status. Se marca "up" si se rastreó una guía completa en el último turno (un
      // cliente, o el tick de suscripciones, que ya pagan ese rastreo); si no, no se registra el
      // chequeo y /status lo muestra en gris ("sin datos recientes"). Nunca busca por su cuenta.
      if (this.shalom.trackedRecently(PASSIVE_TRACKED_MS)) {
        probes.push({ id: 'shalom-tracking', run: async () => {} });
      }
    } else if (shalom.captchaProvider !== 'none') {
      probes.push({
        // El rastreo completo de una guía real (captcha, rastrea/buscar y rastrea/estados en la
        // misma sesión), sin cachés. shalom-web solo prueba la sesión: siguió en verde los días
        // de nov-2026 en que Shalom cambió el rastreo y fallaban todas las guías.
        id: 'shalom-tracking',
        // En una instancia nueva, la primera vez abre Chromium para el captcha.
        timeoutMs: 45_000,
        slowMs: 30_000,
        run: async () => {
          // Un cliente rastreó una guía completa hace poco: eso ya lo prueba, y no se le
          // quita a nadie un turno de Shalom (admite ~20 búsquedas por minuto).
          if (this.shalom.trackedRecently(TRACKED_RECENTLY_MS)) return;
          // Unos días después de entregada, Shalom ya no muestra una guía (ni por ose_id): si
          // la última encontrada ya no aparece, se prueba la anterior antes de darlo por caído.
          const guides = await this.trackingGuides();
          for (const guide of guides.length ? guides : [NO_GUIDE]) {
            if (await this.shalom.probe(guide, 25_000)) return;
          }
          if (guides.length) throw new ProbeError('No encontró guías que existen');
        },
      });
    }

    if (this.config.sunat.padronUrl) {
      probes.push({
        id: 'sunat-padron',
        run: async () => {
          if (!(await this.padron.ruc(PROBE_RUC))) throw new ProbeError('No encontró un RUC conocido');
          // Un RUC al azar lee un bloque que casi nunca está en memoria: prueba la lectura del bucket.
          await this.padron.ruc(`20${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`);
          const { version } = await this.padron.info();
          const ageDays = (Date.parse(`${limaNow().date}T12:00:00Z`) - Date.parse(`${version}T12:00:00Z`)) / 86_400_000;
          if (ageDays > PADRON_MAX_AGE_DAYS) return { degraded: `Padrón de SUNAT al ${version}` };
        },
      });
    }
    return probes;
  }

  /**
   * Las guías con las que se prueba el rastreo de Shalom (solo modo captcha legacy; el modo
   * navegador no busca por su cuenta): SHALOM_STATUS_GUIDE o, sin ella, las dos que Shalom
   * encontró más recientemente en los últimos 30 días (solo su ose_id; de ellas no se guarda
   * ni se muestra nada).
   */
  private async trackingGuides(): Promise<LookupBy[]> {
    const configured = this.config.shalom.statusGuide;
    if (configured) {
      const [number, code] = configured.split(':');
      return [code ? { orderNumber: number, orderCode: code } : { oseId: number }];
    }
    const rows = await this.prisma.shalomGuide.findMany({
      where: { lastUsedAt: { gte: new Date(Date.now() - 30 * 86_400_000) }, goneAt: null },
      orderBy: { lastUsedAt: 'desc' },
      select: { oseId: true },
      take: 2,
    });
    return rows.map((r) => ({ oseId: r.oseId }));
  }
}
