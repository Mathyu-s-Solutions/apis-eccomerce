export const PRODUCTS = ['shalom', 'olva', 'sunat'] as const;
export type Product = (typeof PRODUCTS)[number];
export const PRODUCT_NAME: Record<Product, string> = { shalom: 'Shalom', olva: 'Olva', sunat: 'SUNAT' };

export interface Plan {
  id: string;
  name: string;
  pricedPen: number; // soles/mes (0 = gratis)
  monthlyLimit: number | null; // null = ilimitado
  highlight?: boolean;
  features: string[];
  /**
   * Plan base más cuentas adicionales (p. ej. Plataforma + bloques de cuentas de Shalom Pro):
   * se compra, renueva y cambia como cualquier plan, pero no tiene tarjeta propia en Precios
   * (se ofrece en la del plan base). Ver shownPlans.
   */
  extraOf?: string;
}

/**
 * Cuentas de Shalom Pro adicionales para el plan Plataforma: bloques de 10 por S/20 al mes,
 * hasta 50 cuentas. Cada combinación es un plan (`plataforma-30`, `-40`, `-50`). Mantener en
 * sync con PRO_ACCOUNTS_BLOCK de backend/src/modules/shalom/pro/shalom-pro.service.ts.
 */
export const PRO_ACCOUNTS_BLOCK = { size: 10, pricedPen: 20, base: 20, max: 50 } as const;

const PLATAFORMA: Plan = {
  id: 'plataforma',
  name: 'Plataforma',
  pricedPen: 49,
  monthlyLimit: null,
  features: [
    'Todo lo del Básico',
    `Hasta ${PRO_ACCOUNTS_BLOCK.base} cuentas de Shalom Pro (una por negocio)`,
    'Eliges con qué cuenta crear cada guía',
    `¿Más negocios? +${PRO_ACCOUNTS_BLOCK.size} cuentas por S/${PRO_ACCOUNTS_BLOCK.pricedPen}/mes, hasta ${PRO_ACCOUNTS_BLOCK.max}`,
  ],
};

/** Plataforma 30, 40 y 50: el Plataforma con 1, 2 o 3 bloques de cuentas. */
function plataformaWithBlocks(): Plan[] {
  const { size, pricedPen, base, max } = PRO_ACCOUNTS_BLOCK;
  const plans: Plan[] = [];
  for (let accounts = base + size; accounts <= max; accounts += size) {
    const blocks = (accounts - base) / size;
    plans.push({
      id: `plataforma-${accounts}`,
      name: `Plataforma ${accounts}`,
      pricedPen: PLATAFORMA.pricedPen + blocks * pricedPen,
      monthlyLimit: null,
      extraOf: PLATAFORMA.id,
      features: ['Todo lo del Plataforma', `Hasta ${accounts} cuentas de Shalom Pro (${base} + ${blocks} ${blocks === 1 ? 'bloque' : 'bloques'} de ${size})`],
    });
  }
  return plans;
}

// Planes por API. El precio es de cada API; la cuota es del plan y la comparten
// todas las keys del cliente para esa API. "Ilimitadas" = sin cuota mensual, con
// el límite por minuto de la API (FAIR_USE). Los límites del plan "free" están
// también en backend/src/auth/plan-quota.ts (FREE_MONTHLY_LIMIT): mantenerlos en sync.
export const PLANS: Record<Product, Plan[]> = {
  shalom: [
    { id: 'free', name: 'Prueba', pricedPen: 0, monthlyLimit: 20, features: ['20 consultas/mes para probar', 'Agencias sin costo', 'Soporte por correo'] },
    { id: 'basico', name: 'Básico', pricedPen: 25, monthlyLimit: null, highlight: true, features: ['Consultas ilimitadas (uso razonable)', 'Rastreo, lote, agencias y cotización', 'Webhooks de estado', 'Soporte prioritario'] },
    PLATAFORMA,
    // Antes del Empresarial: el último plan de la lista es el mayor (panel: "ya tienes el plan más alto").
    ...plataformaWithBlocks(),
    { id: 'empresarial', name: 'Empresarial', pricedPen: 399, monthlyLimit: null, features: ['Todo lo del Plataforma', 'Hasta 100 cuentas de Shalom Pro', 'Integración a medida', 'Soporte dedicado y SLA'] },
  ],
  olva: [
    { id: 'free', name: 'Prueba', pricedPen: 0, monthlyLimit: 20, features: ['20 consultas/mes para probar', 'Agencias sin costo', 'Soporte por correo'] },
    { id: 'basico', name: 'Básico', pricedPen: 25, monthlyLimit: null, highlight: true, features: ['Consultas ilimitadas (uso razonable)', 'Rastreo, lote, agencias y cotización', 'Webhooks de estado', 'Soporte prioritario'] },
    { id: 'empresarial', name: 'Empresarial', pricedPen: 399, monthlyLimit: null, features: ['Todo lo del Básico', 'Integración a medida', 'Soporte dedicado y SLA'] },
  ],
  sunat: [
    { id: 'free', name: 'Prueba', pricedPen: 0, monthlyLimit: 20, features: ['Pruebas ilimitadas en SUNAT beta', 'PDF, XML y CDR de cada comprobante', 'Soporte por correo'] },
    { id: 'basico', name: 'Básico', pricedPen: 20, monthlyLimit: 1000, highlight: true, features: ['Factura, boleta, notas, bajas y guías', 'Consultas RUC y DNI incluidas', 'Varias empresas (RUC) sin costo extra'] },
    { id: 'pro', name: 'Pro', pricedPen: 59, monthlyLimit: 5000, features: ['Todo lo del Básico', 'Validez de comprobantes y SIRE incluidos', 'Soporte prioritario'] },
    { id: 'empresarial', name: 'Empresarial', pricedPen: 149, monthlyLimit: 20000, features: ['Todo lo del Pro', 'Integración a medida', 'Soporte dedicado y SLA'] },
  ],
};

/** Uso razonable de los planes ilimitados (los límites por minuto del backend). */
export function fairUse(product: Product): string {
  const base = 'Ilimitadas con uso razonable: hasta 1.000 consultas por minuto por key.';
  return product === 'shalom' ? `${base} En Shalom, 60 rastreos o cotizaciones por minuto (cada rastreo resuelve un captcha; repetir la misma guía dentro del minuto, no).` : base;
}

/** "Consultas ilimitadas" / "Comprobantes ilimitados". */
export function unlimitedLabel(product: Product): string {
  return product === 'sunat' ? 'Comprobantes ilimitados' : 'Consultas ilimitadas';
}

export function isProduct(value: unknown): value is Product {
  return typeof value === 'string' && (PRODUCTS as readonly string[]).includes(value);
}

export function getPlan(product: string, planId: string): Plan | undefined {
  return isProduct(product) ? PLANS[product].find((p) => p.id === planId) : undefined;
}

/** Los planes con tarjeta en Precios (sin las variantes con cuentas adicionales). */
export function shownPlans(product: Product): Plan[] {
  return PLANS[product].filter((p) => !p.extraOf);
}

/** Cuentas de Shalom Pro a la vez con un plan de Shalom (backend: proAccountsOfPlan). */
export function proAccountsOfPlan(plan: string | undefined): number {
  if (plan === 'empresarial') return 100;
  if (plan === PLATAFORMA.id) return PRO_ACCOUNTS_BLOCK.base;
  const blocks = plan ? /^plataforma-(\d+)$/.exec(plan) : null;
  return blocks ? Math.max(PRO_ACCOUNTS_BLOCK.base, Number(blocks[1])) : 1;
}

/**
 * Plan anual: el cliente paga 12 meses de una vez (un solo Yape) con meses gratis, y
 * renueva una vez al año. La cuota sigue siendo mensual: se reinicia cada mes como
 * en el plan mensual. Cualquier plan o pack de pago tiene su versión anual.
 */
export const ANNUAL_MONTHS = 12;
/** Meses de regalo del plan anual: paga 12 − esto. */
export const ANNUAL_FREE_MONTHS: number = 1;

/** Precio del año de un plan o pack que cuesta `monthlyPen` al mes. */
export function annualPrice(monthlyPen: number): number {
  return monthlyPen * (ANNUAL_MONTHS - ANNUAL_FREE_MONTHS);
}

/** Lo que paga al mes con el plan anual (para el ingreso mensual y los cambios de plan). */
export function annualMonthlyPen(monthlyPen: number): number {
  return annualPrice(monthlyPen) / ANNUAL_MONTHS;
}

/** "2 meses gratis". */
export function annualOfferLabel(): string {
  return ANNUAL_FREE_MONTHS === 1 ? '1 mes gratis' : `${ANNUAL_FREE_MONTHS} meses gratis`;
}

/** Cómo paga un plan: cada mes o una vez al año. En la URL, `?ciclo=anual`. */
export type Cycle = 'mensual' | 'anual';

export function isAnnualCycle(value: unknown): boolean {
  return value === 'anual';
}

export function freePlan(product: Product): Plan {
  return PLANS[product].find((p) => p.id === 'free')!;
}

/** Promoción: varias APIs juntas a un precio menor que por separado. */
export interface Bundle {
  id: string;
  name: string;
  description: string;
  pricedPen: number; // soles/mes
  items: { product: Product; plan: string }[];
}

// De más APIs a menos: al agrupar los planes de un cliente (groupByBundle) y al
// ver qué pack tiene (panel), manda el primero que calza. Ningún pack debe costar
// más que sus planes por separado (bundleListPrice).
export const BUNDLES: Bundle[] = [
  {
    id: 'completo-basico',
    name: 'Pack Completo',
    description: 'Shalom Básico + Olva Básico + SUNAT Básico',
    pricedPen: 59,
    items: [
      { product: 'shalom', plan: 'basico' },
      { product: 'olva', plan: 'basico' },
      { product: 'sunat', plan: 'basico' },
    ],
  },
  {
    id: 'couriers-basico',
    name: 'Pack Couriers',
    description: 'Shalom Básico + Olva Básico',
    pricedPen: 45,
    items: [
      { product: 'shalom', plan: 'basico' },
      { product: 'olva', plan: 'basico' },
    ],
  },
  {
    // Para plataformas con varios negocios: una cuenta de Shalom Pro por negocio.
    id: 'couriers-plataforma',
    name: 'Pack Plataforma',
    description: 'Shalom Plataforma + Olva Básico',
    pricedPen: 65,
    items: [
      { product: 'shalom', plan: 'plataforma' },
      { product: 'olva', plan: 'basico' },
    ],
  },
];

export function getBundle(id: string): Bundle | undefined {
  return BUNDLES.find((b) => b.id === id);
}

/** Lo que costarían por separado los planes del pack. */
export function bundleListPrice(bundle: Bundle): number {
  return bundle.items.reduce((sum, i) => sum + (getPlan(i.product, i.plan)?.pricedPen ?? 0), 0);
}

export function bundlesWith(product: Product): Bundle[] {
  return BUNDLES.filter((b) => b.items.some((i) => i.product === product));
}

/**
 * Planes de un cliente agrupados como los compra: cada pack que tiene completo
 * (todas sus APIs en el plan del pack) va junto, y el resto, uno por API.
 */
export function groupByBundle<T extends { product: string; plan: string }>(subs: T[]): { bundle?: Bundle; subs: T[] }[] {
  let left = [...subs];
  const groups: { bundle?: Bundle; subs: T[] }[] = [];
  for (const bundle of BUNDLES) {
    const members = bundle.items.map((i) => left.find((s) => s.product === i.product && s.plan === i.plan));
    if (members.every((m) => m !== undefined)) {
      groups.push({ bundle, subs: members as T[] });
      left = left.filter((s) => !members.includes(s));
    }
  }
  const order = (s: T) => (PRODUCTS as readonly string[]).indexOf(s.product);
  for (const s of left.sort((a, b) => order(a) - order(b))) groups.push({ subs: [s] });
  return groups;
}

/** Lo que activa un pago: un plan de una API o los de un pack. Se guarda en `payments.items`. */
export interface PaymentItem {
  product: Product;
  plan: string;
  monthlyLimit: number | null;
  /** Meses que paga (los que registra el admin pueden ser varios); sin el campo, uno. */
  months?: number;
  /**
   * Plan anual: pagó el año a precio anual (`months` = 12). Queda marcado en su plan
   * (subscriptions.annual), así los avisos y el panel le ofrecen renovar por un año.
   */
  annual?: boolean;
  /**
   * Cambio a un plan mayor a mitad del periodo (lib/upgrade.ts): vence en esta fecha
   * (ISO), la de sus planes actuales (más los meses extra), en vez de renovarse.
   */
  expiresAt?: string;
}

/**
 * Algo que se compra: `plan:<api>:<plan>` (el plan de una API) o `bundle:<pack>`.
 * Lo usan el admin al registrar un pago o asignar un plan, y el formulario del cliente.
 */
export interface Purchase {
  value: string;
  /** "Pack Couriers" o "Shalom Básico". */
  name: string;
  /** Precio de un mes en soles. */
  pricedPen: number;
  /** Precio del año (plan anual) en soles. */
  annualPen: number;
  bundle?: Bundle;
  items: { product: Product; plan: string }[];
}

export function purchaseOf(value: string): Purchase | undefined {
  const [kind, a, b] = value.split(':');
  if (kind === 'bundle') {
    const bundle = getBundle(a);
    return bundle && { value, name: bundle.name, pricedPen: bundle.pricedPen, annualPen: annualPrice(bundle.pricedPen), bundle, items: bundle.items };
  }
  if (kind === 'plan' && isProduct(a)) {
    const plan = getPlan(a, b);
    return plan && plan.id !== 'free'
      ? { value, name: `${PRODUCT_NAME[a]} ${plan.name}`, pricedPen: plan.pricedPen, annualPen: annualPrice(plan.pricedPen), items: [{ product: a, plan: plan.id }] }
      : undefined;
  }
  return undefined;
}

/** Todo lo que se puede comprar: los packs y los planes de pago de cada API. */
export function allPurchases(): Purchase[] {
  return [
    ...BUNDLES.map((b) => purchaseOf(`bundle:${b.id}`)!),
    ...PRODUCTS.flatMap((p) => PLANS[p].filter((plan) => plan.pricedPen > 0).map((plan) => purchaseOf(`plan:${p}:${plan.id}`)!)),
  ];
}

/** La compra con la que se renueva lo que ya tiene: su pack completo, o el plan de esa API. */
export function renewalPurchase(subs: { product: string; plan: string }[], product?: string): string | undefined {
  const groups = groupByBundle(subs).filter((g) => !product || g.subs.some((s) => s.product === product));
  const g = groups.find((x) => x.bundle) ?? groups.find((x) => x.subs[0].plan !== 'free');
  if (!g) return undefined;
  return g.bundle ? `bundle:${g.bundle.id}` : `plan:${g.subs[0].product}:${g.subs[0].plan}`;
}

/**
 * Cómo pagó. El cliente paga con Yape o Plin (un solo número y un QR que sirve en las
 * dos apps) y sube el comprobante; el admin registra también los demás.
 */
export const PAYMENT_METHODS: Record<string, string> = {
  yape_plin: 'Yape / Plin',
  transferencia: 'Transferencia',
  efectivo: 'Efectivo',
};

/** Lo más que Yape y Plin dejan pagar en una operación, en soles. */
export const YAPE_MAX_PEN = 500;
/** Capturas que se piden como máximo en un pago (un monto mayor se coordina por WhatsApp). */
export const MAX_PROOFS = 10;

/**
 * Capturas que sube el cliente por un pago: una por cada operación de Yape o Plin, que
 * llega hasta S/ 500. Un plan anual de S/ 649 se paga en dos operaciones: dos capturas.
 */
export function proofsNeeded(amountPen: number): number {
  return Math.min(MAX_PROOFS, Math.max(1, Math.ceil(amountPen / YAPE_MAX_PEN)));
}

/** Cómo partir un pago en operaciones de Yape o Plin: S/ 649 → [500, 149]. */
export function splitPayment(amountPen: number): number[] {
  const parts: number[] = [];
  for (let left = amountPen; left > 0; left -= YAPE_MAX_PEN) parts.push(Math.min(YAPE_MAX_PEN, left));
  return parts.length ? parts : [amountPen];
}

/** Pagos de antes de unir Yape y Plin: solo para mostrarlos. */
const LEGACY_PAYMENT_METHODS: Record<string, string> = { yape: 'Yape', plin: 'Plin' };

export function paymentMethodLabel(method: string): string {
  return PAYMENT_METHODS[method] ?? LEGACY_PAYMENT_METHODS[method] ?? method;
}
