import { type BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';

/** Algo que guarda en memoria lo que escribiría en la base y lo escribe de una vez. */
export interface DeferredWriter {
  name: string;
  /** Filas o cambios esperando. */
  pending(): number;
  /** Escribe lo pendiente. Lo que falle queda para la próxima. */
  flush(): Promise<void>;
  /** Con la base despierta (tick): relee lo que guarda en memoria. */
  refresh?(): Promise<void>;
}

/**
 * Minutos de cada hora en que el tick de la :00 tiene la base despierta: desde la :02, porque
 * antes rastrea las guías sin ella (~1,5 min), hasta la :07 (la base se apaga 5 min después de
 * su última consulta). Desde la :00 cualquier request de esos primeros minutos (un cliente que
 * reintenta en punto) la despertaba antes de que el tick la necesitara.
 */
const TICK_WINDOW_FROM_MIN = 2;
const TICK_WINDOW_TO_MIN = 7;
/** El turno de la :30 llega unos segundos tarde o temprano: de la :15 a la :45 es ese turno. */
const HALF_HOUR_FROM_MIN = 15;
const HALF_HOUR_TO_MIN = 45;
/** Lo que vence dentro de esto cuenta como vencido en el turno de la :30. */
const DUE_SLACK_MS = 60_000;
/** En la ventana del tick, una instancia escribe a lo más una vez cada tanto. */
const MIN_GAP_MS = 10 * 60_000;

/**
 * La base está despierta por el tick de la :00 (de la :02 a la :07). El de la :30 es liviano y
 * no la despierta (ver CronController), así que fuera de estos minutos no se cuenta con ella.
 */
export function inTickWindow(now: number): boolean {
  const m = new Date(now).getUTCMinutes();
  return m >= TICK_WINDOW_FROM_MIN && m < TICK_WINDOW_TO_MIN;
}

/** El turno de la :30 (el liviano). */
export function isHalfHourTick(now: number): boolean {
  const m = new Date(now).getUTCMinutes();
  return m >= HALF_HOUR_FROM_MIN && m < HALF_HOUR_TO_MIN;
}

/** Trabajo con la base (un comprobante de SUNAT por reintentar…) anotado fuera del tick. */
let notedDue: number | null = null;

/**
 * Anota que a esta hora vence algo que necesita la base, para que el turno liviano de la :30
 * lo haga (p. ej. un comprobante que SUNAT dejó pendiente después del tick de la :00).
 */
export function noteDbWorkDue(at: Date | null | undefined): void {
  if (!at) return;
  const t = at.getTime();
  if (notedDue === null || t < notedDue) notedDue = t;
}

/**
 * Escrituras diferidas para no despertar Neon en cada request.
 *
 * Neon (plan gratis, 100 CU-h al mes) apaga la base tras 5 min sin uso; un cliente que llama
 * cada 5 min la tenía despierta el 66% del tiempo y se agotó el mes. Por eso lo que se escribe
 * en cada request (cuota consumida, registro de requests, marcas de guías de Shalom) se junta
 * en memoria y se escribe cuando la base igual está despierta:
 *  - al empezar el tick completo (cada hora, a la :00), que la despierta de todos modos;
 *  - en cualquier request de la ventana del tick (de la :02 a la :07), para que la otra
 *    instancia (Cloud Run levanta hasta 2) también escriba mientras el tick tiene la base
 *    despierta;
 *  - al apagarse la instancia (SIGTERM: Cloud Run da 10 s).
 * Con la CPU limitada fuera de los requests no hay temporizadores: todo pasa dentro de uno.
 */
@Injectable()
export class DeferredWrites implements BeforeApplicationShutdown {
  private readonly logger = new Logger(DeferredWrites.name);
  private readonly writers: DeferredWriter[] = [];
  private running: Promise<void> | null = null;
  private lastFlush = 0;
  /** Lo próximo que vence con la base, según el último tick completo de esta instancia. */
  private plannedDue: number | null = null;

  register(writer: DeferredWriter): void {
    this.writers.push(writer);
  }

  pending(): number {
    return this.writers.reduce((n, w) => n + w.pending(), 0);
  }

  /**
   * Escribe todo lo pendiente y, con `refresh` (la base está despierta), relee lo que cada uno
   * guarda en memoria. Si ya está escribiendo, espera esa misma vuelta.
   */
  flush(opts: { refresh?: boolean; now?: number } = {}): Promise<void> {
    this.running ??= (async () => {
      this.lastFlush = opts.now ?? Date.now();
      for (const w of this.writers) {
        if (w.pending()) await w.flush().catch((err) => this.logger.warn(`No se escribió ${w.name}: ${String(err)}`));
        if (opts.refresh && w.refresh) await w.refresh().catch((err) => this.logger.warn(`No se releyó ${w.name}: ${String(err)}`));
      }
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Tras un request: si la base está despierta por el tick y hace rato que no, escribe y relee. */
  maybeFlush(now = Date.now()): Promise<void> | null {
    if (!inTickWindow(now) || now - this.lastFlush < MIN_GAP_MS || !this.writers.length) return null;
    return this.flush({ refresh: true, now });
  }

  /** Se engancha en main.ts. Empieza antes de responder: la CPU solo está asignada durante el request. */
  attach(fastify: FastifyInstance): void {
    fastify.addHook('onSend', async (_req, _reply, payload) => {
      void this.maybeFlush()?.catch(() => {});
      return payload;
    });
  }

  /**
   * El tick completo dice cuándo vence lo próximo que necesita la base (guías vigiladas,
   * webhooks por reintentar, comprobantes pendientes); `null` si no hay nada.
   */
  planDbWork(nextDue: Date | null): void {
    this.plannedDue = nextDue?.getTime() ?? null;
    notedDue = null;
  }

  /**
   * Para el turno de la :30: si vence algo que necesita la base. Una instancia que no corrió el
   * tick de la :00 (recién levantada) solo sabe lo que anotó: lo demás espera al de la :00.
   */
  dbWorkDue(now = Date.now()): boolean {
    return [this.plannedDue, notedDue].some((t) => t !== null && t <= now + DUE_SLACK_MS);
  }

  /** Al apagarse la instancia solo escribe: releer no sirve de nada y despertaría la base. */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.pending()) await this.flush();
  }
}
