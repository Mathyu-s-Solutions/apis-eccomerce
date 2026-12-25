// Pruebas del plan anual: precios, vencimientos y cambios de plan (lo que no depende
// de Next ni de la base). Corren con `pnpm test` (node --test, que entiende TypeScript).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// upgrade.ts importa "./plans" sin extensión, como en Next.
register('./resolve-ts.mjs', import.meta.url);
const {
  ANNUAL_FREE_MONTHS,
  ANNUAL_MONTHS,
  BUNDLES,
  PLANS,
  PRODUCTS,
  allPurchases,
  annualMonthlyPen,
  annualOfferLabel,
  annualPrice,
  isAnnualCycle,
  MAX_PROOFS,
  proofsNeeded,
  purchaseOf,
  splitPayment,
  YAPE_MAX_PEN,
} = await import('../src/lib/plans.ts');
const { addMonthsKeepingDay, endOfLimaDay, monthsUntil, renewedExpiry } = await import('../src/lib/renewal.ts');
const { upgradeQuote, upgradeTotal } = await import('../src/lib/upgrade.ts');

const DAY = 86_400_000;

test('el año cuesta 12 meses menos los meses gratis', () => {
  assert.equal(ANNUAL_MONTHS, 12);
  assert.ok(ANNUAL_FREE_MONTHS >= 1 && ANNUAL_FREE_MONTHS < 12);
  assert.equal(annualPrice(25), 25 * (12 - ANNUAL_FREE_MONTHS));
  assert.equal(annualMonthlyPen(25) * 12, annualPrice(25));
  assert.match(annualOfferLabel(), /^\d+ mes(es)? gratis$/);
});

test('cada plan y pack de pago tiene su precio anual, entero y menor que 12 meses', () => {
  const purchases = allPurchases();
  assert.ok(purchases.length > 0);
  for (const p of purchases) {
    assert.equal(p.annualPen, annualPrice(p.pricedPen), p.value);
    assert.ok(Number.isInteger(p.annualPen), `${p.value}: el monto se guarda en soles enteros`);
    assert.ok(p.annualPen < p.pricedPen * 12, p.value);
  }
  // Todos los planes de pago del catálogo y todos los packs están en la lista.
  const paid = PRODUCTS.flatMap((product) => PLANS[product].filter((p) => p.pricedPen > 0)).length;
  assert.equal(purchases.length, paid + BUNDLES.length);
  assert.equal(purchaseOf('plan:shalom:basico').annualPen, annualPrice(25));
  assert.equal(purchaseOf('bundle:completo-basico').annualPen, annualPrice(59));
});

test('solo "anual" pide el plan anual', () => {
  assert.equal(isAnnualCycle('anual'), true);
  for (const v of ['mensual', 'Anual', '', null, undefined, 12]) assert.equal(isAnnualCycle(v), false, String(v));
});

test('pagar el año corre el vencimiento 12 meses, en el mismo día', () => {
  const now = new Date('2026-12-21T15:00:00Z');
  const expires = endOfLimaDay('2027-01-10');
  // Mismo plan vigente: 12 meses después de su vencimiento (no pierde días).
  assert.equal(renewedExpiry({ plan: 'basico', expiresAt: expires }, 'basico', now, 12).getTime(), endOfLimaDay('2028-01-10').getTime());
  // Sin plan, u otro plan: 12 meses desde hoy.
  assert.equal(renewedExpiry(null, 'basico', now, 12).getTime(), addMonthsKeepingDay(now, 12).getTime());
  // Vencido: desde su próximo día de corte, sin cambiarlo.
  const lapsed = endOfLimaDay('2026-12-10');
  assert.equal(renewedExpiry({ plan: 'basico', expiresAt: lapsed }, 'basico', now, 12).getTime(), endOfLimaDay('2027-12-10').getTime());
});

test('meses que le quedan a un plan, con fracción', () => {
  const now = new Date('2026-12-21T05:00:00Z');
  assert.ok(Math.abs(monthsUntil(addMonthsKeepingDay(now, 12), now) - 12) < 1e-6);
  const half = monthsUntil(new Date(now.getTime() + 15 * DAY), now);
  assert.ok(half > 0.45 && half < 0.55, String(half));
  assert.equal(monthsUntil(new Date(now.getTime() - DAY), now), 0);
});

test('cambio de plan con un plan mensual: la diferencia por los días que le quedan, como antes', () => {
  const now = new Date('2026-12-21T05:00:00Z');
  const expiresAt = addMonthsKeepingDay(now, 1);
  const halfway = new Date(now.getTime() + (expiresAt.getTime() - now.getTime()) / 2);
  const q = upgradeQuote([{ product: 'shalom', plan: 'basico', expiresAt }], purchaseOf('plan:shalom:plataforma'), halfway);
  assert.equal(q.annual, false);
  assert.equal(q.expiresAt.getTime(), expiresAt.getTime());
  assert.equal(q.amountPen, Math.ceil((49 - 25) / 2)); // media mes de diferencia
});

test('cambio de plan con un plan anual: la diferencia a precio anual por todos los meses que le quedan', () => {
  const now = new Date('2026-12-21T05:00:00Z');
  const expiresAt = addMonthsKeepingDay(now, 6);
  const subs = [{ product: 'shalom', plan: 'basico', expiresAt, annual: true }];
  const q = upgradeQuote(subs, purchaseOf('plan:shalom:plataforma'), now);
  assert.equal(q.annual, true);
  assert.equal(q.expiresAt.getTime(), expiresAt.getTime(), 'mantiene su vencimiento');
  const expected = Math.ceil((annualMonthlyPen(49) - annualMonthlyPen(25)) * monthsUntil(expiresAt, now) - 1e-9);
  assert.ok(Math.abs(q.amountPen - expected) <= 1, `${q.amountPen} ≈ ${expected}`);
  assert.ok(q.amountPen > 49 - 25, 'no cobra solo un mes de diferencia');
});

test('cambio de plan pagando además el año: la diferencia más el año, desde su vencimiento', () => {
  const now = new Date('2026-12-21T05:00:00Z');
  const expiresAt = addMonthsKeepingDay(now, 1);
  const halfway = new Date(now.getTime() + (expiresAt.getTime() - now.getTime()) / 2);
  const purchase = purchaseOf('plan:shalom:plataforma');
  const q = upgradeQuote([{ product: 'shalom', plan: 'basico', expiresAt }], purchase, halfway);
  const total = upgradeTotal(q, purchase, 1, true);
  assert.equal(total.amountPen, q.amountPen + annualPrice(49));
  assert.equal(total.expiresAt.getTime(), addMonthsKeepingDay(expiresAt, 12).getTime());
  // Sin el año, como siempre: la diferencia y los meses extra a precio de lista.
  assert.deepEqual(upgradeTotal(q, purchase, 3), { amountPen: q.amountPen + 49 * 2, expiresAt: addMonthsKeepingDay(expiresAt, 2) });
});

test('renovar el mismo plan (mensual o anual) no es un cambio de plan', () => {
  const now = new Date('2026-12-21T05:00:00Z');
  const subs = [{ product: 'shalom', plan: 'basico', expiresAt: addMonthsKeepingDay(now, 1), annual: false }];
  assert.equal(upgradeQuote(subs, purchaseOf('plan:shalom:basico'), now), null);
});

test('Yape y Plin pagan hasta S/ 500 por operación: una captura por cada una', () => {
  assert.equal(YAPE_MAX_PEN, 500);
  assert.equal(proofsNeeded(25), 1);
  assert.equal(proofsNeeded(500), 1);
  assert.equal(proofsNeeded(501), 2);
  assert.equal(proofsNeeded(649), 2);
  assert.equal(proofsNeeded(1000), 2);
  assert.equal(proofsNeeded(1199), 3);
  assert.equal(proofsNeeded(0), 1, 'siempre al menos una');
  assert.equal(proofsNeeded(100_000), MAX_PROOFS, 'con un tope');
});

test('el pago se parte en operaciones de hasta S/ 500 que suman el total', () => {
  assert.deepEqual(splitPayment(275), [275]);
  assert.deepEqual(splitPayment(500), [500]);
  assert.deepEqual(splitPayment(649), [500, 149]);
  assert.deepEqual(splitPayment(1199), [500, 500, 199]);
  for (const p of allPurchases()) {
    for (const amount of [p.pricedPen, p.annualPen]) {
      const parts = splitPayment(amount);
      assert.equal(parts.reduce((a, b) => a + b, 0), amount, `${p.value}: ${amount}`);
      assert.ok(parts.every((n) => n > 0 && n <= YAPE_MAX_PEN), `${p.value}: ${parts}`);
      if (amount <= YAPE_MAX_PEN * MAX_PROOFS) assert.equal(parts.length, proofsNeeded(amount), `${p.value}: ${amount}`);
    }
  }
});
