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

/** Minutos de cada media hora en que el tick (a la :00 y :30) tiene la base despierta. */
const TICK_WINDOW_MIN = 5;
/** En la ventana del tick, una instancia escribe a lo más una vez cada tanto. */
const MIN_GAP_MS = 10 * 60_000;

export function inTickWindow(now: number): boolean {
  return new Date(now).getUTCMinutes() % 30 < TICK_WINDOW_MIN;
}

/**
 * Escrituras diferidas para no despertar Neon en cada request.
 *
 * Neon (plan gratis, 100 CU-h al mes) apaga la base tras 5 min sin uso; un cliente que llama
 * cada 5 min la tenía despierta el 66% del tiempo y se agotó el mes. Por eso lo que se escribe
 * en cada request (cuota consumida, registro de requests, marcas de guías de Shalom) se junta
 * en memoria y se escribe cuando la base igual está despierta:
 *  - al empezar el tick (cada 30 min, a la :00 y :30), que la despierta de todos modos;
 *  - en cualquier request de los primeros minutos de cada media hora, para que la otra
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

  /** Al apagarse la instancia solo escribe: releer no sirve de nada y despertaría la base. */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.pending()) await this.flush();
  }
}
