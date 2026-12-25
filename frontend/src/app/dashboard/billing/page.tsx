import { requireUser } from '@/lib/current-user';
import { prisma } from '@/lib/db';
import { ANNUAL_MONTHS, BUNDLES, PLANS, PRODUCT_NAME, PRODUCTS, annualOfferLabel, bundleListPrice, getPlan, isAnnualCycle, isProduct, purchaseOf } from '@/lib/plans';
import { renewedExpiry } from '@/lib/renewal';
import { getAccountPlans } from '@/lib/subscriptions';
import { upgradeQuote, upgradeTotal } from '@/lib/upgrade';
import { formatDate, formatSoles } from '@/lib/utils';
import { Badge, Card } from '@/components/ui/primitives';
import { PaymentForm, type PaymentChoice, type PaymentOption } from '@/components/dashboard/payment-form';
import { PaymentHistory } from '@/components/dashboard/payment-history';

type Sub = { product: string; plan: string; expiresAt: Date | null; annual: boolean };

/**
 * Lo que se puede pagar: los packs y el plan de pago de cada API, cada uno por mes o
 * por año (plan anual). Si ya tiene un plan y elige uno mayor, paga hoy la diferencia
 * por el tiempo que le queda (lib/upgrade.ts, la misma cuenta que hace /api/payments).
 */
function choices(subs: Sub[], now: Date): PaymentChoice[] {
  const bundles = BUNDLES.map((b) => {
    const list = bundleListPrice(b);
    return choice(`bundle:${b.id}`, 'Packs', `${b.name}: ${b.items.map((i) => PRODUCT_NAME[i.product]).join(' + ')}`, list > b.pricedPen ? ` (ahorras ${formatSoles(list - b.pricedPen)})` : '', subs, now);
  });
  const plans = PRODUCTS.flatMap((product) =>
    PLANS[product]
      .filter((p) => p.pricedPen > 0)
      .map((p) => choice(`plan:${product}:${p.id}`, PRODUCT_NAME[product], `${PRODUCT_NAME[product]} ${p.name}`, '', subs, now)),
  );
  return [...bundles, ...plans];
}

function choice(value: string, group: string, name: string, savings: string, subs: Sub[], now: Date): PaymentChoice {
  const purchase = purchaseOf(value)!;
  const { pricedPen, annualPen } = purchase;
  // La cuota se reinicia cada mes también en el plan anual: se lo decimos si el plan tiene cuota.
  const monthlyQuota = purchase.items.some((i) => getPlan(i.product, i.plan)?.monthlyLimit != null);
  // Hasta cuándo queda con un pago de `months` meses (la API que vence primero), como en grantPlans.
  const until = (months: number) => {
    const dates = purchase.items.map((i) => renewedExpiry(subs.find((s) => s.product === i.product) ?? null, i.plan, now, months));
    const first = dates.filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
    return first ? formatDate(first) : undefined;
  };

  const quote = upgradeQuote(subs, purchase, now);
  if (!quote) {
    return {
      value,
      group,
      monthlyQuota,
      monthly: { label: `${name} — ${formatSoles(pricedPen)}/mes${savings}`, amountPen: pricedPen, until: until(1) },
      annual: { label: `${name} — ${formatSoles(annualPen)} al año (${annualOfferLabel()})`, amountPen: annualPen, until: until(ANNUAL_MONTHS) },
    };
  }
  // Cambio a un plan mayor: la diferencia y, con el plan anual, un año más desde su vencimiento.
  const upgrade: PaymentOption['upgrade'] = { days: quote.days, current: formatDate(quote.expiresAt), diffPen: quote.amountPen, annual: quote.annual, monthlyPen: pricedPen, annualPen };
  const yearly = upgradeTotal(quote, purchase, 1, true);
  const then = quote.annual ? `luego ${formatSoles(annualPen)} al año` : `luego ${formatSoles(pricedPen)}/mes`;
  return {
    value,
    group,
    monthlyQuota,
    monthly: { label: `${name} — ${formatSoles(quote.amountPen)} hoy (cambio de plan), ${then}`, amountPen: quote.amountPen, until: formatDate(quote.expiresAt), upgrade },
    annual: { label: `${name} — ${formatSoles(yearly.amountPen)} hoy (cambio de plan y un año más)`, amountPen: yearly.amountPen, until: formatDate(yearly.expiresAt), upgrade },
  };
}

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ product?: string; plan?: string; bundle?: string; ciclo?: string }>;
}) {
  const user = await requireUser();
  const { product, plan, bundle, ciclo } = await searchParams;
  const now = new Date();
  // Sus planes tal como están (también los vencidos: al renovar conserva su día de corte).
  const [accountPlans, subs] = await Promise.all([
    getAccountPlans(user.id, now),
    prisma.subscription.findMany({ where: { userId: user.id }, select: { product: true, plan: true, expiresAt: true, annual: true } }),
  ]);
  const all = choices(subs, now);

  // Lo que viene elegido desde una landing o el resumen: un pack, un plan, o la API.
  const wanted = bundle
    ? `bundle:${bundle}`
    : isProduct(product)
      ? `plan:${product}:${plan ?? PLANS[product].find((p) => p.highlight)?.id ?? ''}`
      : '';
  const initial = all.find((c) => c.value === wanted)?.value ?? all[0].value;
  // Anual si lo pide el enlace (?ciclo=anual, p. ej. el de los avisos de vencimiento) o si ya tiene ese plan anual.
  const initialAnnual = isAnnualCycle(ciclo) || (ciclo !== 'mensual' && (purchaseOf(initial)?.items.every((i) => accountPlans.some((p) => p.product === i.product && p.plan.id === i.plan && p.annual)) ?? false));

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Pagos y planes</h1>
        <p className="mt-1 text-[var(--muted)]">
          Cada API tiene su plan y su precio. Paga con Yape o Plin: validamos tu comprobante y el plan queda activo hasta el mismo día del mes siguiente,
          o con el plan anual, un solo pago por 12 meses con {annualOfferLabel()}. Si ya tienes un plan y pasas a uno mayor, pagas solo la diferencia por el tiempo que te queda.
        </p>
      </div>

      <Card className="divide-y divide-[var(--border)]">
        {accountPlans.map((p) => (
          <div key={p.product} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-sm">
            <span className="font-medium">{PRODUCT_NAME[p.product]}</span>
            <span className="flex items-center gap-2 text-[var(--muted)]">
              <Badge tone={p.plan.id === 'free' ? 'neutral' : 'accent'}>{p.plan.name}</Badge>
              {p.annual && <Badge tone="neutral">Anual</Badge>}
              {p.plan.id === 'free' ? (p.lapsed ? 'venció' : 'gratis') : p.expiresAt ? `hasta el ${formatDate(p.expiresAt)}` : 'sin vencimiento'}
            </span>
          </div>
        ))}
      </Card>

      <PaymentForm
        choices={all}
        initial={initial}
        initialAnnual={initialAnnual}
        number={process.env.NEXT_PUBLIC_YAPE_NUMBER ?? '—'}
        payName={process.env.NEXT_PUBLIC_PAY_NAME ?? "Mathyu's Solutions"}
      />

      <div>
        <h2 className="mb-3 font-semibold">Historial de pagos</h2>
        <PaymentHistory userId={user.id} />
      </div>
    </div>
  );
}
