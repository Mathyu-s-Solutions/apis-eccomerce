import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { currentPeriod } from './period';
import { renewedExpiry } from './renewal';
import {
  freePlan,
  getBundle,
  getPlan,
  isProduct,
  PRODUCT_NAME,
  PRODUCTS,
  type PaymentItem,
  type Plan,
  type Product,
} from './plans';

/** Plan de un cliente en una API, como lo ve el panel. */
export interface AccountPlan {
  product: Product;
  plan: Plan;
  /** Cuota del plan (puede venir de un plan asignado a mano, distinto del catálogo). */
  monthlyLimit: number | null;
  expiresAt: Date | null;
  /** Su plan vigente es anual (renueva una vez al año). */
  annual: boolean;
  /** Tenía un plan pagado que ya venció (rige el gratis). */
  lapsed: boolean;
  used: number;
  /** Keys activas que llegan a esta API (las suyas y las de todas las APIs). */
  keys: number;
}

/**
 * Plan vigente de cada API: el de `subscriptions` si no venció; si no, el gratis.
 * Misma regla que el backend (backend/src/auth/plan-quota.ts).
 */
export async function getAccountPlans(userId: string, now = new Date()): Promise<AccountPlan[]> {
  const [subs, usage, keys] = await Promise.all([
    prisma.subscription.findMany({ where: { userId } }),
    prisma.planUsage.findMany({ where: { userId, period: currentPeriod(now) } }),
    prisma.apiKey.findMany({ where: { userId, enabled: true }, select: { product: true } }),
  ]);
  return PRODUCTS.map((product) => {
    const sub = subs.find((s) => s.product === product);
    const active = sub && (!sub.expiresAt || sub.expiresAt > now);
    const plan = active ? (getPlan(product, sub.plan) ?? customPlan(sub.plan, sub.monthlyLimit)) : freePlan(product);
    return {
      product,
      plan,
      monthlyLimit: active ? sub.monthlyLimit : plan.monthlyLimit,
      expiresAt: active ? sub.expiresAt : null,
      annual: active ? sub.annual : false,
      lapsed: !!sub && !active && sub.plan !== 'free',
      used: usage.find((u) => u.product === product)?.used ?? 0,
      keys: keys.filter((k) => k.product === product || k.product === 'all').length,
    };
  });
}

/** Un plan asignado a mano que no está en el catálogo. */
function customPlan(id: string, monthlyLimit: number | null): Plan {
  return { id, name: id.charAt(0).toUpperCase() + id.slice(1), pricedPen: 0, monthlyLimit, features: [] };
}

/** Lo que activa un pago: `items`, o el plan de los pagos de antes de los packs. */
export function paymentItems(payment: { product: string; plan: string; monthlyLimit: number | null; items: Prisma.JsonValue }): PaymentItem[] {
  if (Array.isArray(payment.items)) {
    return (payment.items as unknown as PaymentItem[]).filter((i) => isProduct(i?.product));
  }
  return isProduct(payment.product) ? [{ product: payment.product, plan: payment.plan, monthlyLimit: payment.monthlyLimit }] : [];
}

/** Pagó el plan anual (12 meses a precio anual). */
export function isAnnual(payment: { items?: Prisma.JsonValue }): boolean {
  return Array.isArray(payment.items) && payment.items.some((i) => (i as { annual?: unknown } | null)?.annual === true);
}

/** Es un cambio de plan a mitad del periodo (paga la diferencia y mantiene su vencimiento). */
export function isUpgrade(payment: { items?: Prisma.JsonValue }): boolean {
  return Array.isArray(payment.items) && payment.items.some((i) => !!(i as { expiresAt?: unknown } | null)?.expiresAt);
}

/**
 * Texto de lo que compra un pago: "Pack Couriers", "Shalom · Básico", "Shalom · Básico (anual)"
 * o "Cambio a Pack Plataforma".
 */
export function paymentLabel(payment: { product: string; plan: string; items?: Prisma.JsonValue }): string {
  const plan = getPlan(payment.product, payment.plan);
  const product = isProduct(payment.product) ? PRODUCT_NAME[payment.product] : payment.product;
  const base = payment.product === 'bundle' ? (getBundle(payment.plan)?.name ?? payment.plan) : `${product} · ${plan?.name ?? payment.plan}`;
  const label = isAnnual(payment) ? `${base} (anual)` : base;
  return isUpgrade(payment) ? `Cambio a ${label}` : label;
}

/**
 * Activa los planes de un pago aprobado. Cada uno vale un mes (o los `months` que
 * pagó: 12 en el plan anual) y se renueva el mismo día del mes: si es el mismo plan,
 * el vencimiento se corre esos meses (aunque haya vencido); si es otro, empieza hoy.
 * Ver renewal.ts. Un cambio de plan a mitad del periodo trae su vencimiento
 * (`expiresAt`, lib/upgrade.ts). El plan queda anual o mensual según el pago (`annual`).
 */
export async function grantPlans(
  tx: Prisma.TransactionClient,
  userId: string,
  items: PaymentItem[],
  now = new Date(),
): Promise<void> {
  for (const item of items) {
    const where = { userId_product: { userId, product: item.product } };
    const current = await tx.subscription.findUnique({ where });
    const expiresAt = item.expiresAt ? new Date(item.expiresAt) : renewedExpiry(current, item.plan, now, item.months ?? 1);
    // Mismo plan: conserva su cuota (el admin pudo ajustarla); otro plan, la del pago (catálogo).
    const monthlyLimit = current?.plan === item.plan ? current.monthlyLimit : item.monthlyLimit;
    const annual = item.annual === true;
    await tx.subscription.upsert({
      where,
      create: { userId, product: item.product, plan: item.plan, monthlyLimit, expiresAt, annual },
      update: { plan: item.plan, monthlyLimit, expiresAt, annual },
    });
  }
}
