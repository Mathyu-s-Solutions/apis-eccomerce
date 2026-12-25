import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DeferredWrites } from '../prisma/deferred-writes';
import {
  type ApiKeyRecord,
  ApiKeyStore,
  type ApiKeyUsage,
  currentPeriod,
  toUsage,
} from './api-key.store';
import { hashApiKey } from './api-key.hash';
import { quotaScope, type QuotaScope } from './plan-quota';
import { PRODUCTS, type Product } from './product.decorator';
import { QuotaExceededError } from './quota-exceeded.error';

/** Lo que vale una key en memoria si ningún tick la refresca (scheduler caído, otra instancia). */
export const KEY_MAX_AGE_MS = 2 * 60 * 60_000;
const MAX_CACHED_KEYS = 10_000;
/** Un contador que no se puede escribir tantas veces seguidas se descarta (key o cliente borrados). */
const MAX_WRITE_FAILURES = 3;
/**
 * Lo que vale en memoria que la base dijo "sin cuota" (429) antes de volver a preguntarle aunque
 * esté dormida: lo mismo que una key en memoria, por si esta instancia no recibe el tick. El tick
 * relee el contador con la base despierta y, si sigue sin cuota, lo vuelve a contar desde ahí.
 */
export const OVER_MAX_AGE_MS = KEY_MAX_AGE_MS;

/** Con menos saldo que esto, la cuota se cobra en la base: exacta aunque haya 2 instancias. */
export function exactMargin(limit: number): number {
  return Math.max(10, Math.ceil(limit * 0.05));
}

const KEY_INCLUDE = { user: { select: { subscriptions: true } } } as const;

type KeyRow = {
  id: string;
  keyHash: string;
  prefix: string;
  name: string;
  monthlyLimit: number | null;
  enabled: boolean;
  product: string;
  userId: string | null;
  user: { subscriptions: Array<{ product: string; plan: string; monthlyLimit: number | null; expiresAt: Date | null }> } | null;
};

function toRecord(row: KeyRow | null): ApiKeyRecord | null {
  if (!row || !row.enabled) return null;
  const plans: ApiKeyRecord['plans'] = {};
  for (const s of row.user?.subscriptions ?? []) {
    if ((PRODUCTS as readonly string[]).includes(s.product)) {
      plans[s.product as Product] = { plan: s.plan, monthlyLimit: s.monthlyLimit, expiresAt: s.expiresAt };
    }
  }
  return {
    id: row.id,
    prefix: row.prefix,
    name: row.name,
    monthlyLimit: row.monthlyLimit,
    enabled: row.enabled,
    product: row.product,
    userId: row.userId,
    plans,
  };
}

/** Consumo de un plan (plan_usage) o de una key sin dueño (usage_counters) en un periodo. */
interface Counter {
  table: 'plan' | 'key';
  /** user_id (plan) o api_key_id (key). */
  owner: string;
  product: string;
  period: string;
  /** Lo que dice la base desde la última lectura o escritura (null: aún no se leyó). */
  base: number | null;
  /** Lo consumido en esta instancia que aún no está en la base (puede ser negativo: devoluciones). */
  pending: number;
  failures: number;
  /** La base dijo que no alcanza (429) con este límite, a esta hora (ms). Ver `knownOver`. */
  over: { limit: number; at: number } | null;
  /** Serializa lo que lee o escribe la base para este contador. */
  lock: Promise<unknown>;
}

/**
 * Store en Postgres (Neon) vía Prisma, sin ir a la base en cada request.
 *
 * Neon se apaga tras 5 min sin uso y cobra el tiempo encendido; un cliente que llamaba cada
 * 5 min la tenía despierta el 66% del tiempo. Por eso:
 *  - Las keys se guardan en memoria y se refrescan cuando la base está despierta por el tick
 *    completo (cada hora, a la :00). Una key revocada sigue sirviendo hasta el próximo tick; un plan recién
 *    activado se ve antes de responder 403 o el primer 429, porque se relee la key (tras ese
 *    429, cuando el tick relee las keys: ver `knownOver`).
 *  - La cuota se cuenta en memoria y se escribe en el tick (DeferredWrites). Cerca del límite
 *    (exactMargin) se cobra en la base como antes, con la sentencia atómica
 *    `... WHERE used + n <= limit RETURNING used`: si dos requests compiten por la última
 *    unidad, solo una pasa, aunque sean de instancias distintas.
 *  - Sin cuota (la base ya respondió 429), los reintentos se rechazan en memoria; el tick relee
 *    el contador y las keys: un cliente con el plan vencido que reintentaba cada 5 min la tuvo
 *    encendida día y noche (20-dic). Ver `knownOver`.
 *
 * Keys con dueño: la cuota es la del plan del cliente para esa API (`plan_usage`, compartida
 * por todas sus keys); `usage_counters` sigue contando por key para mostrar el consumo de cada
 * una en el portal.
 */
/** El consumo que leyó el tick vale hasta el próximo (cada hora), con margen si uno se atrasa. */
const USAGE_SNAPSHOT_VALID_MS = 75 * 60_000;

@Injectable()
export class PrismaApiKeyStore extends ApiKeyStore {
  private readonly logger = new Logger(PrismaApiKeyStore.name);
  private readonly keys = new Map<string, { record: ApiKeyRecord | null; loadedAt: number }>();
  private readonly counters = new Map<string, Counter>();
  /** Consumo por key (informativo) de las keys con dueño, aún sin escribir: `apiKeyId|period` → n. */
  private readonly keyCounts = new Map<string, number>();
  private readonly keyFailures = new Map<string, number>();
  /**
   * El consumo del mes de todos los planes y keys, leído en el tick (`counter id` → usado). Un
   * contador que la instancia todavía no tenía toma su base de aquí en vez de leer la base de
   * datos: si no aparece, no se consumió nada este mes. Vale hasta el próximo tick.
   */
  private usageSnapshot: { period: string; at: number; used: Map<string, number> } | null = null;
  /** Reloj (los tests lo fijan). */
  now: () => number = () => Date.now();

  // A propósito NO siembra DEV_API_KEY: una key de desarrollo guardada en la BD
  // compartida quedaría válida en producción. Las keys reales se crean con
  // `pnpm key:create`. DEV_API_KEY solo aplica al store en memoria.
  constructor(
    private readonly prisma: PrismaService,
    @Optional() deferred?: DeferredWrites,
  ) {
    super();
    if (prisma.enabled) deferred?.register({
      name: 'cuota de las API keys',
      pending: () => this.pending(),
      flush: () => this.flush(),
      refresh: () => this.refresh(),
    });
  }

  async findByKey(rawKey: string, opts: { fresh?: boolean } = {}): Promise<ApiKeyRecord | null> {
    const keyHash = hashApiKey(rawKey);
    const hit = this.keys.get(keyHash);
    if (!opts.fresh && hit && Date.now() - hit.loadedAt < KEY_MAX_AGE_MS) return hit.record;
    const record = toRecord(await this.prisma.apiKey.findUnique({ where: { keyHash }, include: KEY_INCLUDE }));
    this.remember(keyHash, record);
    return record;
  }

  override async refreshRecord(record: ApiKeyRecord): Promise<ApiKeyRecord> {
    return (await this.reload(record.id)) ?? record;
  }

  async usage(record: ApiKeyRecord, product?: Product): Promise<ApiKeyUsage> {
    const period = currentPeriod();
    const scope = quotaScope(record, product);
    const c = this.counter(scope, record, period);
    await this.ensureBase(c);
    return toUsage(scope.limit, period, c.base! + c.pending, scope.kind === 'plan' ? scope.plan : undefined);
  }

  async consume(record: ApiKeyRecord, units: number, product?: Product): Promise<ApiKeyUsage> {
    const period = currentPeriod();
    const scope = quotaScope(record, product);
    const c = this.counter(scope, record, period);
    // Ya sin cuota: el mismo 429 que dio la base, sin despertarla.
    if (this.knownOver(c, scope.limit, units)) throw new QuotaExceededError(scope.limit!, period);
    await this.ensureBase(c);
    const plan = scope.kind === 'plan' ? scope.plan : undefined;

    // Lejos del límite: en memoria, sin despertar la base.
    if (scope.limit === null || scope.limit - (c.base! + c.pending) - units >= exactMargin(scope.limit)) {
      c.pending += units;
      if (scope.kind === 'plan') this.countKey(record.id, period, units);
      return toUsage(scope.limit, period, c.base! + c.pending, plan);
    }

    try {
      return await this.consumeExact(c, scope, record, units, period);
    } catch (err) {
      if (!(err instanceof QuotaExceededError)) throw err;
      // La key en memoria puede tener el plan de antes (p. ej. se lo activaron hace un rato).
      const fresh = await this.reload(record.id);
      const freshScope = fresh && quotaScope(fresh, product);
      if (!fresh || !freshScope || freshScope.limit === scope.limit || (freshScope.limit !== null && scope.limit !== null && freshScope.limit < scope.limit)) {
        // Hasta que cambie algo, los reintentos se rechazan sin ir a la base.
        if (scope.limit !== null) c.over = { limit: scope.limit, at: this.now() };
        throw err;
      }
      return this.consume(fresh, units, product);
    }
  }

  async refund(record: ApiKeyRecord, units: number, product?: Product): Promise<void> {
    const period = currentPeriod();
    const scope = quotaScope(record, product);
    this.counter(scope, record, period).pending -= units;
    if (scope.kind === 'plan') this.countKey(record.id, period, -units);
  }

  /** Cambios de cuota aún sin escribir. */
  pending(): number {
    let n = 0;
    for (const c of this.counters.values()) if (c.pending) n++;
    for (const v of this.keyCounts.values()) if (v) n++;
    return n;
  }

  /** Escribe la cuota consumida en esta instancia (lo llama DeferredWrites). */
  async flush(): Promise<void> {
    for (const [id, c] of this.counters) {
      if (!c.pending) continue;
      await this.withLock(c, () => this.writeCounter(c)).catch((err) => {
        c.failures++;
        this.logger.warn(`No se escribió la cuota ${id} (${c.failures}): ${String(err)}`);
        if (c.failures >= MAX_WRITE_FAILURES) this.counters.delete(id);
      });
    }
    for (const [id, units] of [...this.keyCounts]) {
      if (!units) continue;
      const [apiKeyId, period] = id.split('|');
      // Lo que se consuma mientras se escribe queda para la próxima.
      this.keyCounts.set(id, (this.keyCounts.get(id) ?? 0) - units);
      try {
        await this.addToKeyCounter(apiKeyId, period, units);
        this.keyFailures.delete(id);
      } catch (err) {
        const failures = (this.keyFailures.get(id) ?? 0) + 1;
        this.logger.warn(`No se escribió el consumo de la key ${apiKeyId} (${failures}): ${String(err)}`);
        if (failures < MAX_WRITE_FAILURES) {
          this.keyFailures.set(id, failures);
          this.keyCounts.set(id, (this.keyCounts.get(id) ?? 0) + units);
        } else {
          this.keyFailures.delete(id);
        }
      }
      if (this.keyCounts.get(id) === 0) this.keyCounts.delete(id);
    }
  }

  /**
   * Con la base despierta (tick): relee las keys en memoria (revocadas, planes nuevos) y lo
   * que otras instancias consumieron de cada plan.
   */
  async refresh(): Promise<void> {
    const now = Date.now();
    const hashes = [...this.keys.keys()];
    for (let i = 0; i < hashes.length; i += 500) {
      const chunk = hashes.slice(i, i + 500);
      const rows = await this.prisma.apiKey.findMany({ where: { keyHash: { in: chunk } }, include: KEY_INCLUDE });
      const byHash = new Map(rows.map((r) => [r.keyHash, r]));
      for (const h of chunk) this.keys.set(h, { record: toRecord(byHash.get(h) ?? null), loadedAt: now });
    }
    // Las keys activas que esta instancia todavía no vio: el primer request de cada cliente (tras
    // un despliegue o un arranque en frío) despertaba la base solo para leer su key (21-dic).
    const room = MAX_CACHED_KEYS - this.keys.size;
    if (room > 0) {
      const unseen = await this.prisma.apiKey.findMany({
        where: { enabled: true, keyHash: { notIn: [...this.keys.keys()] } },
        include: KEY_INCLUDE,
        orderBy: { createdAt: 'desc' },
        take: room,
      });
      for (const row of unseen) this.keys.set(row.keyHash, { record: toRecord(row), loadedAt: now });
    }
    const period = currentPeriod();
    // El consumo del mes de todos: así el primer request de un cliente en esta instancia no
    // despierta la base para leer cuánto le queda.
    const [plans, keyCounters] = await Promise.all([
      this.prisma.planUsage.findMany({ where: { period }, select: { userId: true, product: true, used: true } }),
      this.prisma.usageCounter.findMany({ where: { period }, select: { apiKeyId: true, used: true } }),
    ]);
    const used = new Map<string, number>();
    for (const r of plans) used.set(`plan|${r.userId}|${r.product}|${period}`, r.used);
    for (const r of keyCounters) used.set(`key|${r.apiKeyId}||${period}`, r.used);
    this.usageSnapshot = { period, at: now, used };
    for (const [id, c] of this.counters) {
      if (c.period !== period && !c.pending) {
        this.counters.delete(id);
        continue;
      }
      if (c.base !== null && !c.pending) {
        await this.withLock(c, async () => void (c.base = used.get(id) ?? 0));
        // Recién leído de la base: si sigue sin cuota, los reintentos siguen sin despertarla otro
        // rato (si el plan cambió, el límite ya no coincide y `knownOver` vuelve a preguntar).
        if (c.over) c.over.at = this.now();
      }
    }
  }

  // ─── Internos ─────────────────────────────────────────────────────────────

  /**
   * Se sabe sin ir a la base que este cobro no alcanza: la base ya respondió 429 a este contador
   * con este mismo límite, hace menos de OVER_MAX_AGE_MS, y lo que dice la memoria (la base de
   * entonces, o la que releyó el tick, más lo de esta instancia) sigue sin dejar espacio.
   *
   * Tampoco se le pregunta en la ventana del tick: un cliente que reintenta cada 5 min en punto
   * cae a la :05, cuando el tick ya terminó con la base, y la tenía despierta 3 min más cada hora
   * (21-dic). Un plan nuevo se ve cuando el tick relee las keys (a lo más 1 h): el límite cambia y
   * deja de coincidir.
   */
  private knownOver(c: Counter, limit: number | null, units: number): boolean {
    if (!c.over || limit === null || c.base === null || c.over.limit !== limit) return false;
    if (this.now() - c.over.at >= OVER_MAX_AGE_MS) return false;
    return c.base + c.pending + units > limit;
  }

  private remember(keyHash: string, record: ApiKeyRecord | null): void {
    this.keys.delete(keyHash);
    if (this.keys.size >= MAX_CACHED_KEYS) this.keys.delete(this.keys.keys().next().value!);
    this.keys.set(keyHash, { record, loadedAt: Date.now() });
  }

  /** Relee una key por su id y actualiza la memoria. */
  private async reload(id: string): Promise<ApiKeyRecord | null> {
    const row = await this.prisma.apiKey.findUnique({ where: { id }, include: KEY_INCLUDE });
    if (!row) return null;
    const record = toRecord(row);
    this.remember(row.keyHash, record);
    return record;
  }

  private counter(scope: QuotaScope, record: ApiKeyRecord, period: string): Counter {
    const table = scope.kind;
    const owner = scope.kind === 'plan' ? scope.userId : record.id;
    const product = scope.kind === 'plan' ? scope.product : '';
    const id = `${table}|${owner}|${product}|${period}`;
    let c = this.counters.get(id);
    if (!c) this.counters.set(id, (c = { table, owner, product, period, base: null, pending: 0, failures: 0, over: null, lock: Promise.resolve() }));
    return c;
  }

  private withLock<T>(c: Counter, fn: () => Promise<T>): Promise<T> {
    const run = c.lock.then(fn, fn);
    c.lock = run.catch(() => {});
    return run;
  }

  private async ensureBase(c: Counter): Promise<void> {
    if (c.base !== null) return;
    await this.withLock(c, async () => {
      if (c.base !== null) return;
      const snap = this.usageSnapshot;
      if (snap && snap.period === c.period && Date.now() - snap.at < USAGE_SNAPSHOT_VALID_MS) {
        c.base = snap.used.get(this.counterId(c)) ?? 0;
        return;
      }
      c.base = await this.readCounter(c);
    });
  }

  private counterId(c: Counter): string {
    return `${c.table}|${c.owner}|${c.product}|${c.period}`;
  }

  private async readCounter(c: Counter): Promise<number> {
    if (c.table === 'plan') {
      const row = await this.prisma.planUsage.findUnique({
        where: { userId_product_period: { userId: c.owner, product: c.product, period: c.period } },
      });
      return row?.used ?? 0;
    }
    const row = await this.prisma.usageCounter.findUnique({
      where: { apiKeyId_period: { apiKeyId: c.owner, period: c.period } },
    });
    return row?.used ?? 0;
  }

  /** Escribe lo pendiente del contador (dentro de su lock). */
  private async writeCounter(c: Counter): Promise<void> {
    const delta = c.pending;
    if (!delta) return;
    const rows =
      c.table === 'plan'
        ? await this.prisma.$queryRaw<Array<{ used: number }>>`
            INSERT INTO "plan_usage" ("user_id", "product", "period", "used")
            VALUES (${c.owner}::text, ${c.product}::text, ${c.period}::text, GREATEST(${delta}::int, 0))
            ON CONFLICT ("user_id", "product", "period") DO UPDATE
               SET "used" = GREATEST("plan_usage"."used" + ${delta}::int, 0)
            RETURNING "used"`
        : await this.prisma.$queryRaw<Array<{ used: number }>>`
            INSERT INTO "usage_counters" ("id", "api_key_id", "period", "used")
            VALUES (${randomUUID()}::text, ${c.owner}::text, ${c.period}::text, GREATEST(${delta}::int, 0))
            ON CONFLICT ("api_key_id", "period") DO UPDATE
               SET "used" = GREATEST("usage_counters"."used" + ${delta}::int, 0)
            RETURNING "used"`;
    c.pending -= delta;
    c.base = rows[0].used;
    c.failures = 0;
  }

  /** Cobro exacto en la base (cerca del límite): primero lo pendiente, después la sentencia atómica. */
  private consumeExact(c: Counter, scope: QuotaScope, record: ApiKeyRecord, units: number, period: string): Promise<ApiKeyUsage> {
    return this.withLock(c, async () => {
      await this.writeCounter(c);
      const limit = scope.limit;
      const rows =
        scope.kind === 'plan'
          ? await this.prisma.$queryRaw<Array<{ used: number }>>`
              INSERT INTO "plan_usage" ("user_id", "product", "period", "used")
              SELECT ${scope.userId}::text, ${scope.product}::text, ${period}::text, ${units}::int
               WHERE ${limit}::int IS NULL OR ${units}::int <= ${limit}::int
              ON CONFLICT ("user_id", "product", "period") DO UPDATE
                 SET "used" = "plan_usage"."used" + EXCLUDED."used"
               WHERE ${limit}::int IS NULL OR "plan_usage"."used" + EXCLUDED."used" <= ${limit}::int
              RETURNING "used"`
          : await this.prisma.$queryRaw<Array<{ used: number }>>`
              INSERT INTO "usage_counters" ("id", "api_key_id", "period", "used")
              SELECT ${randomUUID()}::text, ${record.id}::text, ${period}::text, ${units}::int
               WHERE ${limit}::int IS NULL OR ${units}::int <= ${limit}::int
              ON CONFLICT ("api_key_id", "period") DO UPDATE
                 SET "used" = "usage_counters"."used" + EXCLUDED."used"
               WHERE ${limit}::int IS NULL OR "usage_counters"."used" + EXCLUDED."used" <= ${limit}::int
              RETURNING "used"`;
      if (rows.length === 0) {
        // Lo que había en la base ya está al día: se ve al leerlo de nuevo.
        c.base = await this.readCounter(c);
        throw new QuotaExceededError(limit ?? 0, period);
      }
      c.base = rows[0].used;
      c.over = null;
      if (scope.kind === 'plan') this.countKey(record.id, period, units);
      return toUsage(limit, period, c.base + c.pending, scope.kind === 'plan' ? scope.plan : undefined);
    });
  }

  /** Consumo de cada key (solo informativo cuando la cuota es del plan): en memoria hasta el tick. */
  private countKey(apiKeyId: string, period: string, units: number): void {
    const id = `${apiKeyId}|${period}`;
    this.keyCounts.set(id, (this.keyCounts.get(id) ?? 0) + units);
  }

  private async addToKeyCounter(apiKeyId: string, period: string, units: number): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "usage_counters" ("id", "api_key_id", "period", "used")
      VALUES (${randomUUID()}::text, ${apiKeyId}::text, ${period}::text, GREATEST(${units}::int, 0))
      ON CONFLICT ("api_key_id", "period") DO UPDATE
         SET "used" = GREATEST("usage_counters"."used" + ${units}::int, 0)`;
  }
}
