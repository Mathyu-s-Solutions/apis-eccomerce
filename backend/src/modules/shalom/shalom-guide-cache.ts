import { scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DeferredWrites } from '../../prisma/deferred-writes';

const HOUR = 60 * 60 * 1000;
/** Las marcas de guías que Shalom nunca encontró se borran pasado este tiempo. */
const MISSING_KEEP_MS = 24 * HOUR;
/**
 * Lo que una guía vale en memoria antes de releerla de la base (otra instancia pudo cambiarla).
 * El tick completo (cada hora) relee las que se siguen consultando, así que esto solo cuenta en
 * una instancia que no recibe el tick. Una guía que nadie consulta en este tiempo se olvida.
 */
const MEMORY_TTL_MS = 6 * HOUR;
const REFRESH_CHUNK = 500;
const MAX_MEMORY = 20_000;
/**
 * El tick carga en memoria las guías de la base (las más usadas primero, hasta este tope). Si
 * cupieron todas, una guía que no está en memoria tampoco está en la base: hasta el próximo tick
 * no se pregunta a la base por ella (era lo que la despertaba con cada guía nueva).
 */
const PRELOAD_MAX = 10_000;
/** La carga completa vale hasta el próximo tick (cada hora), con margen si uno se atrasa. */
const PRELOAD_VALID_MS = 75 * 60_000;

const scryptAsync = promisify(scrypt) as (input: string, salt: string, keylen: number, options: { N: number }) => Promise<Buffer>;

/**
 * Hash de guía + clave. Lento a propósito (scrypt, ~30 ms): con la guía (8
 * dígitos) y la clave (4 caracteres) un hash rápido se adivinaría por fuerza
 * bruta si se filtrara la tabla, y con la clave se retira el paquete.
 */
export async function guideKey(orderNumber: string, orderCode: string): Promise<string> {
  const input = `${orderNumber.trim()}:${orderCode.trim().toUpperCase()}`;
  return (await scryptAsync(input, 'mathyu-apis/shalom-guide/v1', 32, { N: 16384 })).toString('hex');
}

export interface CachedGuide {
  oseId: string;
  transitTime: string | null;
  /** Desde cuándo Shalom ya no la muestra (la encontró antes y ahora no). */
  goneAt?: Date | null;
}

/** Lo que se sabe de una guía. */
export interface GuideState {
  /** null: Shalom nunca la encontró (o nadie la buscó). */
  guide: CachedGuide | null;
  /** Última vez que se buscó sin que Shalom la encontrara (nunca la había encontrado). */
  missingAt: Date | null;
  /** Cuándo se leyó de la base (o se supo en esta instancia). */
  seenAt: number;
  /** Última consulta en esta instancia. */
  usedAt?: number;
}

/** Cambios de una guía aún sin escribir. */
interface GuideWrite {
  create?: { oseId: string; transitTime: string | null };
  lastUsedAt?: Date;
  goneAt?: Date | null;
}

/**
 * Guías de Shalom ya encontradas → su ose_id. Así cada guía resuelve un solo
 * captcha (lo caro de la API): las consultas siguientes van sin captcha.
 *
 * En memoria primero y en Postgres (compartido entre instancias) detrás: una guía se lee de
 * la base solo la primera vez, y lo que cambia (encontrada, ya no aparece, nunca apareció) se
 * escribe en el tick (DeferredWrites). Así un cliente que consulta las mismas guías cada pocos
 * minutos no despierta Neon en cada consulta. Sin BD, solo memoria.
 */
@Injectable()
export class ShalomGuideCache {
  private readonly states = new Map<string, GuideState>();
  private readonly guideWrites = new Map<string, GuideWrite>();
  /** Marcas de "nunca la encontró": fecha = guardar, null = borrar (ya la encontró). */
  private readonly missingWrites = new Map<string, Date | null>();
  /** Cuándo el tick cargó todas las guías de la base (null: no las cargó o no cupieron). */
  private preloadedAt: number | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() deferred?: DeferredWrites,
  ) {
    if (prisma.enabled) {
      deferred?.register({
        name: 'guías de Shalom',
        pending: () => this.guideWrites.size + this.missingWrites.size,
        flush: () => this.flush(),
        refresh: () => this.refresh(),
      });
    }
  }

  async find(key: string): Promise<CachedGuide | null> {
    return (await this.state(key)).guide;
  }

  /** Cuándo se buscó por última vez esta guía sin que Shalom la encontrara (nunca la encontró). */
  async missingSince(key: string): Promise<Date | null> {
    return (await this.state(key)).missingAt;
  }

  /** Lo que se sabe de la guía sin ir a la base (undefined: no está en memoria). */
  peek(key: string): GuideState | undefined {
    const hit = this.states.get(key);
    if (!hit || !this.fresh(key, hit)) return undefined;
    hit.usedAt = Date.now();
    return hit;
  }

  /**
   * Shalom la volvió a encontrar (lastUsedAt). No se marca al consultarla: unos días después
   * de entregada Shalom ya no la muestra, y /status prueba con la última marcada.
   */
  touch(key: string): void {
    const guide = this.states.get(key)?.guide;
    if (guide) guide.goneAt = null;
    this.write(key, { lastUsedAt: new Date(), goneAt: null });
  }

  /** Shalom la encontró antes y ahora no: unos días después de entregada la quita del rastreo. */
  markGone(key: string): void {
    const now = new Date();
    const guide = this.states.get(key)?.guide;
    if (guide) guide.goneAt = now;
    this.write(key, { goneAt: now });
  }

  async save(key: string, guide: CachedGuide): Promise<void> {
    this.remember(key, { guide: { oseId: guide.oseId, transitTime: guide.transitTime, goneAt: null }, missingAt: null, seenAt: Date.now() });
    this.write(key, { create: { oseId: guide.oseId, transitTime: guide.transitTime }, lastUsedAt: new Date(), goneAt: null });
    if (this.prisma.enabled) this.missingWrites.set(key, null);
  }

  /** Shalom no la encontró (y nunca la había encontrado). */
  markMissing(key: string): void {
    const now = new Date();
    const state = this.states.get(key);
    if (state) state.missingAt = now;
    else this.remember(key, { guide: null, missingAt: now, seenAt: Date.now() });
    if (this.prisma.enabled) this.missingWrites.set(key, now);
  }

  /** Escribe en la base lo que cambió (lo llama DeferredWrites). Lo que falle queda para la próxima. */
  async flush(): Promise<void> {
    const guides = [...this.guideWrites];
    this.guideWrites.clear();
    for (let i = 0; i < guides.length; i++) {
      const [keyHash, w] = guides[i];
      try {
        if (w.create) {
          const data = { oseId: w.create.oseId, transitTime: w.create.transitTime, lastUsedAt: w.lastUsedAt, goneAt: w.goneAt ?? null };
          await this.prisma.shalomGuide.upsert({ where: { keyHash }, create: { keyHash, ...data }, update: data });
        } else {
          // Si no está en la base (la guardó otra instancia que aún no escribe), no hay nada que marcar.
          await this.prisma.shalomGuide.updateMany({ where: { keyHash }, data: { lastUsedAt: w.lastUsedAt, goneAt: w.goneAt } });
        }
      } catch (err) {
        // Esta y las que faltaban vuelven a la cola; lo más nuevo gana sobre lo que no se escribió.
        for (const [k, pending] of guides.slice(i)) this.guideWrites.set(k, { ...pending, ...this.guideWrites.get(k) });
        throw err;
      }
    }

    const missing = [...this.missingWrites];
    this.missingWrites.clear();
    const found = missing.filter(([, at]) => at === null).map(([k]) => k);
    try {
      if (found.length) await this.prisma.shalomMissingGuide.deleteMany({ where: { keyHash: { in: found } } });
      for (const [keyHash, checkedAt] of missing) {
        if (checkedAt) await this.prisma.shalomMissingGuide.upsert({ where: { keyHash }, create: { keyHash, checkedAt }, update: { checkedAt } });
      }
    } catch (err) {
      for (const [k, at] of missing) if (!this.missingWrites.has(k)) this.missingWrites.set(k, at);
      throw err;
    }
  }

  /**
   * Con la base despierta (tick): borra las marcas de más de un día, olvida las guías que nadie
   * consultó en MEMORY_TTL_MS y carga en memoria las guías de la base y sus marcas. Así una
   * consulta no despierta la base para refrescar una guía que ya conocía, y si cupieron todas,
   * tampoco para una guía nueva (no está en la base): solo va a Shalom.
   */
  async refresh(now = Date.now()): Promise<void> {
    await this.prisma.shalomMissingGuide.deleteMany({ where: { checkedAt: { lt: new Date(now - MISSING_KEEP_MS) } } });
    for (const [key, state] of this.states) {
      if (this.guideWrites.has(key) || this.missingWrites.has(key)) continue;
      if (now - (state.usedAt ?? state.seenAt) >= MEMORY_TTL_MS) this.states.delete(key);
    }
    const [rows, marks] = await Promise.all([
      this.prisma.shalomGuide.findMany({
        select: { keyHash: true, oseId: true, transitTime: true, goneAt: true },
        orderBy: { lastUsedAt: 'desc' },
        take: PRELOAD_MAX,
      }),
      this.prisma.shalomMissingGuide.findMany({ select: { keyHash: true, checkedAt: true } }),
    ]);
    const complete = rows.length < PRELOAD_MAX;
    const guides = new Map(rows.map((r) => [r.keyHash, r]));
    const missing = new Map(marks.map((m) => [m.keyHash, m.checkedAt]));
    const apply = (key: string, row: { oseId: string; transitTime: string | null; goneAt: Date | null } | undefined) => {
      // Lo que cambió en memoria mientras se leía gana (se escribe en el próximo tick).
      if (this.guideWrites.has(key) || this.missingWrites.has(key)) return;
      const state = this.states.get(key);
      const guide = row ? { oseId: row.oseId, transitTime: row.transitTime, goneAt: row.goneAt } : null;
      const missingAt = missing.get(key) ?? null;
      if (state) Object.assign(state, { guide, missingAt, seenAt: now });
      else if (this.states.size < MAX_MEMORY) this.states.set(key, { guide, missingAt, seenAt: now });
    };
    for (const [key, row] of guides) apply(key, row);
    for (const key of missing.keys()) if (!guides.has(key)) apply(key, undefined);

    // Las que siguen en uso y no vinieron en la carga: si cupieron todas, ya no están en la base;
    // si no, se releen como antes.
    const reread = [...this.states.keys()].filter(
      (k) => !guides.has(k) && !missing.has(k) && !this.guideWrites.has(k) && !this.missingWrites.has(k),
    );
    if (complete) {
      for (const key of reread) apply(key, undefined);
    } else {
      for (let i = 0; i < reread.length; i += REFRESH_CHUNK) {
        const chunk = reread.slice(i, i + REFRESH_CHUNK);
        const [more, moreMarks] = await Promise.all([
          this.prisma.shalomGuide.findMany({ where: { keyHash: { in: chunk } } }),
          this.prisma.shalomMissingGuide.findMany({ where: { keyHash: { in: chunk } } }),
        ]);
        for (const m of moreMarks) missing.set(m.keyHash, m.checkedAt);
        const found = new Map(more.map((r) => [r.keyHash, r]));
        for (const key of chunk) apply(key, found.get(key));
      }
    }
    this.preloadedAt = complete ? now : null;
  }

  // ─── Internos ─────────────────────────────────────────────────────────────

  private async state(key: string): Promise<GuideState> {
    const hit = this.states.get(key);
    if (hit && this.fresh(key, hit)) {
      hit.usedAt = Date.now();
      return hit;
    }
    const now = Date.now();
    if (!this.prisma.enabled) return hit ?? { guide: null, missingAt: null, seenAt: now };
    // El tick cargó todas las guías hace poco: la que no está en memoria tampoco está en la base.
    if (!hit && this.preloadedAt !== null && now - this.preloadedAt < PRELOAD_VALID_MS) {
      const state: GuideState = { guide: null, missingAt: null, seenAt: now, usedAt: now };
      this.remember(key, state);
      return state;
    }
    const [row, missing] = await Promise.all([
      this.prisma.shalomGuide.findUnique({ where: { keyHash: key } }),
      this.prisma.shalomMissingGuide.findUnique({ where: { keyHash: key } }),
    ]);
    const state: GuideState = {
      guide: row ? { oseId: row.oseId, transitTime: row.transitTime, goneAt: row.goneAt } : null,
      missingAt: missing?.checkedAt ?? null,
      seenAt: now,
      usedAt: now,
    };
    this.remember(key, state);
    return state;
  }

  /** En memoria sigue valiendo: sin BD siempre; con BD hasta MEMORY_TTL_MS, o mientras tenga cambios sin escribir. */
  private fresh(key: string, state: GuideState, now = Date.now()): boolean {
    return !this.prisma.enabled || now - state.seenAt < MEMORY_TTL_MS || this.guideWrites.has(key) || this.missingWrites.has(key);
  }

  private remember(key: string, state: GuideState): void {
    this.states.delete(key);
    if (this.states.size >= MAX_MEMORY) {
      for (const k of this.states.keys()) {
        if (!this.guideWrites.has(k) && !this.missingWrites.has(k)) {
          this.states.delete(k);
          break;
        }
      }
    }
    this.states.set(key, state);
  }

  private write(key: string, w: GuideWrite): void {
    if (!this.prisma.enabled) return;
    this.guideWrites.set(key, { ...this.guideWrites.get(key), ...w });
  }
}
