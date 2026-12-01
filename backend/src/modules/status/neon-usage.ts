import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { PrismaService } from '../../prisma/prisma.service';
import { emailLayout, escapeHtml, limaDate, p } from '../notifications/email-layout';
import { Mailer } from '../notifications/mailer';

const DAY = 86_400_000;
/** Antes de esto la proyección del mes salta mucho (un día de pruebas, un deploy). */
const MIN_ELAPSED_FOR_PACE = 3 * DAY;

/** Avisos de consumo; cada uno se manda una vez por periodo. */
export type NeonUsageLevel = 'pace' | 'p70' | 'p90';

export interface NeonUsage {
  usedHours: number;
  quotaHours: number;
  /** A este ritmo, lo que se habrá usado al final del periodo. */
  projectedHours: number;
  periodStart: Date;
  periodEnd: Date;
  /** Cuándo se agotaría a este ritmo (null: alcanza). */
  runsOutAt: Date | null;
}

/** Lo que dice el proyecto de Neon (`GET /projects/{id}`) sobre el periodo en curso. */
interface NeonProject {
  compute_time_seconds?: number;
  consumption_period_start?: string;
  consumption_period_end?: string;
}

export function usageFrom(project: NeonProject, quotaHours: number, now: Date): NeonUsage | null {
  if (typeof project.compute_time_seconds !== 'number' || !project.consumption_period_start || !project.consumption_period_end) return null;
  const periodStart = new Date(project.consumption_period_start);
  const periodEnd = new Date(project.consumption_period_end);
  // Recién empezado el mes Neon sigue mostrando el periodo anterior un rato (sus métricas se
  // atrasan): ese ya terminó y no hay nada que avisar.
  if (now.getTime() >= periodEnd.getTime()) return null;
  const usedHours = project.compute_time_seconds / 3600;
  const elapsed = Math.max(now.getTime() - periodStart.getTime(), 1);
  const rate = usedHours / elapsed; // CU-h por ms
  const projectedHours = rate * (periodEnd.getTime() - periodStart.getTime());
  const runsOut = rate > 0 ? periodStart.getTime() + quotaHours / rate : Infinity;
  return { usedHours, quotaHours, projectedHours, periodStart, periodEnd, runsOutAt: runsOut < periodEnd.getTime() ? new Date(runsOut) : null };
}

/** Los avisos que tocan con este consumo. */
export function levelsFor(u: NeonUsage, now: Date): NeonUsageLevel[] {
  const levels: NeonUsageLevel[] = [];
  if (u.usedHours >= 0.9 * u.quotaHours) levels.push('p90');
  else if (u.usedHours >= 0.7 * u.quotaHours) levels.push('p70');
  if (u.runsOutAt && now.getTime() - u.periodStart.getTime() >= MIN_ELAPSED_FOR_PACE) levels.push('pace');
  return levels;
}

/**
 * Consumo de cómputo de Neon. En el plan gratis, al agotar las CU-hora del mes Neon suspende la
 * base y la API entera responde 500 hasta el mes siguiente (pasó el 30/11/2026). El tick lo
 * revisa y avisa al admin con días de margen: al 70%, al 90% y si al ritmo actual no alcanza.
 * Cada aviso sale una vez por periodo (clave en `sent_emails`).
 */
@Injectable()
export class NeonUsageMonitor {
  private readonly logger = new Logger(NeonUsageMonitor.name);

  constructor(
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly mailer: Mailer,
  ) {}

  get enabled(): boolean {
    const { apiKey, projectId } = this.config.neon;
    return !!apiKey && !!projectId && this.prisma.enabled;
  }

  /** Nunca lanza. */
  async check(now = new Date()): Promise<{ usedHours: number; projectedHours: number; alerted: NeonUsageLevel[] } | null> {
    if (!this.enabled) return null;
    try {
      const usage = await this.fetchUsage(now);
      if (!usage) return null;
      const alerted: NeonUsageLevel[] = [];
      const to = this.config.email.adminEmails;
      if (this.mailer.enabled && to.length) {
        const period = usage.periodStart.toISOString().slice(0, 10);
        const claimed: NeonUsageLevel[] = [];
        for (const level of levelsFor(usage, now)) if (await this.claim(`neon-usage:${period}:${level}`)) claimed.push(level);
        if (claimed.length) {
          if (await this.mailer.send({ to, ...this.email(usage, claimed) })) alerted.push(...claimed);
          else await this.prisma.sentEmail.deleteMany({ where: { key: { in: claimed.map((l) => `neon-usage:${period}:${l}`) } } });
        }
      }
      return { usedHours: round(usage.usedHours), projectedHours: round(usage.projectedHours), alerted };
    } catch (err) {
      this.logger.warn(`No se pudo revisar el consumo de Neon: ${String(err)}`);
      return null;
    }
  }

  private async fetchUsage(now: Date): Promise<NeonUsage | null> {
    const { apiKey, projectId, computeQuotaHours } = this.config.neon;
    const res = await fetch(`https://console.neon.tech/api/v2/projects/${encodeURIComponent(projectId!)}`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Neon respondió ${res.status}`);
    const body = (await res.json()) as { project?: NeonProject };
    return usageFrom(body.project ?? {}, computeQuotaHours, now);
  }

  private email(u: NeonUsage, levels: NeonUsageLevel[]): { subject: string; html: string } {
    const used = `${round(u.usedHours)} de ${u.quotaHours} CU-h`;
    const subject = `⚠️ Neon: ${used} del mes${u.runsOutAt ? `; a este ritmo se agota el ${limaDate(u.runsOutAt)}` : ''}`;
    const lines = [
      p(`La base de producción lleva <b>${escapeHtml(used)}</b> de cómputo en el periodo que termina el ${escapeHtml(limaDate(u.periodEnd))}.`),
      p(
        u.runsOutAt
          ? `A este ritmo terminaría el mes en <b>${round(u.projectedHours)} CU-h</b> y se agotaría el <b>${escapeHtml(limaDate(u.runsOutAt))}</b>. Cuando se agota, Neon suspende la base y la API responde 500 en todos los endpoints hasta el mes siguiente.`
          : `A este ritmo terminaría el mes en ${round(u.projectedHours)} CU-h: alcanza, pero con poco margen.`,
      ),
      p(
        'Para evitar el corte: transferir el proyecto a la organización de Neon que está en el plan Launch (se paga por uso, sin cortes), ' +
          'o bajar lo que despierta la base (el tick, los clientes que consultan muy seguido).',
        true,
      ),
    ];
    if (levels.includes('p90')) lines.unshift(p('<b>Queda menos del 10%.</b>'));
    return { subject, html: emailLayout({ title: subject.replace('⚠️ ', ''), body: lines.join('') }) };
  }

  private async claim(key: string): Promise<boolean> {
    const { count } = await this.prisma.sentEmail.createMany({ data: [{ key }], skipDuplicates: true });
    return count === 1;
  }
}

const round = (n: number) => Math.round(n * 10) / 10;
