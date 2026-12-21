import 'server-only';
import type { Prisma } from '@prisma/client';
import { emailLayout, escapeHtml, limaDate, panelUrl } from './email';
import { annualOfferLabel, BUNDLES, freePlan, getPlan, groupByBundle, paymentMethodLabel, PLANS, PRODUCT_NAME, PRODUCTS, type Product } from './plans';
import { EXIT_REASONS, exitReasonLabel, type ExitReason } from './exit-reasons';
import { paymentLabel } from './subscriptions';
import { billingPath } from './urls';
import { BRANDS, HUB } from './brands';
import { formatPhone, SUPPORT_WHATSAPP, supportWhatsappHref } from './whatsapp';

/** Contenido de los correos automáticos. El envío está en email.ts. */

export interface EmailContent {
  subject: string;
  html: string;
}

/**
 * Al dueño: un cliente pagó con Yape/Plin y subió el comprobante (va adjunto). Un pago
 * de más de S/ 500 llega en varias operaciones, con una captura cada una (`proofs`).
 */
export function paymentReceivedEmail({ user, purchase, method, operationCode, proofs = 1 }: {
  user: { email: string; name: string | null };
  purchase: { name: string; amountPen: number };
  method: string;
  operationCode: string | null;
  proofs?: number;
}): EmailContent {
  const who = user.name ? `${user.name} (${user.email})` : user.email;
  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 16px 4px 0;color:#475569">${label}</td><td style="padding:4px 0"><b>${value}</b></td></tr>`;
  const uploaded = proofs > 1 ? `subió las ${proofs} capturas de sus operaciones (van adjuntas)` : 'subió su comprobante (va adjunto)';
  const check = proofs > 1 ? `Revisa que las ${proofs} operaciones sumen el monto` : 'Revisa que el monto haya llegado';
  const body = `
    <p style="margin:0 0 16px">${escapeHtml(who)} pagó con ${escapeHtml(paymentMethodLabel(method))} y ${uploaded}.</p>
    <table style="border-collapse:collapse;margin:0 0 8px">
      ${row('Compra', escapeHtml(purchase.name))}
      ${row('Monto', `S/ ${purchase.amountPen}`)}
      ${proofs > 1 ? row('Capturas', String(proofs)) : ''}
      ${row('Nro. de operación', operationCode ? escapeHtml(operationCode) : '—')}
    </table>
    <p style="margin:16px 0 0">${check} y apruébalo en el admin: al aprobarlo se activa su plan.</p>`;
  return {
    subject: `Pago por validar: S/ ${purchase.amountPen} de ${user.email} — ${purchase.name}`,
    html: emailLayout({ title: 'Nuevo pago por validar', body, action: { label: 'Validar en el admin', href: panelUrl('/admin/payments') }, support: false }),
  };
}

/** Al cliente: revisamos su pago. Aprobado: hasta cuándo quedan sus planes. Rechazado: el motivo. */
export function paymentReviewedEmail({ name, payment, plans }: {
  name: string | null;
  payment: { product: string; plan: string; amountPen: number; method: string; status: string; note: string | null; items?: Prisma.JsonValue };
  /** Planes que activó el pago, con su nuevo vencimiento (null = no vence). */
  plans: { product: string; plan: string; expiresAt: Date | null }[];
}): EmailContent {
  const label = paymentLabel(payment);
  const paid = `<b>S/ ${payment.amountPen}</b> por <b>${escapeHtml(label)}</b> (${escapeHtml(paymentMethodLabel(payment.method))})`;
  const hello = `<p style="margin:0 0 12px">Hola${name ? ` ${escapeHtml(name)}` : ''},</p>`;

  if (payment.status === 'approved') {
    const until = (s: { expiresAt: Date | null }) => (s.expiresAt ? `hasta el ${limaDate(s.expiresAt)}` : 'sin vencimiento');
    const list = plans.length
      ? `<ul style="margin:0 0 12px;padding-left:20px">${plans.map((s) => `<li><b>${escapeHtml(paymentLabel(s))}</b>, ${until(s)}</li>`).join('')}</ul>`
      : '';
    return {
      subject: `Pago confirmado: ${label}`,
      html: emailLayout({
        title: 'Tu pago está confirmado',
        body: `${hello}<p style="margin:0 0 12px">Confirmamos tu pago de ${paid}. ${plans.length > 1 ? 'Tus planes ya están activos' : 'Tu plan ya está activo'}:</p>${list}
          <p style="margin:0">Tus API keys usan el plan nuevo desde ahora, sin cambiar nada en tu integración.</p>`,
        action: { label: 'Ir a mi panel', href: panelUrl('/dashboard') },
      }),
    };
  }

  const retry = payment.product === 'bundle' ? billingPath({ bundle: payment.plan }) : billingPath({ product: payment.product, plan: payment.plan });
  const reason = payment.note ? `<p style="margin:0 0 12px">Motivo: ${escapeHtml(payment.note)}</p>` : '';
  return {
    subject: `No pudimos validar tu pago de ${label}`,
    html: emailLayout({
      title: 'No pudimos validar tu pago',
      body: `${hello}<p style="margin:0 0 12px">Revisamos tu pago de ${paid} y no pudimos validarlo.</p>${reason}
        <p style="margin:0">Si crees que es un error, responde este correo con la captura de la operación y lo revisamos.</p>`,
      action: { label: 'Volver a intentarlo', href: panelUrl(retry) },
    }),
  };
}

type NoticeSub = { product: string; plan: string; expiresAt: Date; annual?: boolean };

/**
 * Planes de un aviso, como los compra: un pack completo va junto ("Pack Couriers").
 * Un plan anual se renueva por otro año: el botón abre Pagos con el plan anual elegido.
 */
function planGroups(subs: NoticeSub[]) {
  return groupByBundle(subs).map(({ bundle, subs: group }) => {
    const [first, ...rest] = group;
    const annual = group.every((s) => s.annual === true);
    return {
      label: bundle ? `${bundle.name} (${bundle.description})` : paymentLabel(first),
      expiresAt: rest.reduce((max, s) => (s.expiresAt > max ? s.expiresAt : max), first.expiresAt),
      annual,
      renew: bundle
        ? billingPath({ bundle: bundle.id }, annual)
        : (getPlan(first.product, first.plan)?.pricedPen ?? 0) > 0
          ? billingPath({ product: first.product, plan: first.plan }, annual)
          : '/dashboard/billing',
    };
  });
}

/** Al cliente: sus planes vencen en unos días (no tiene un pago por validar). */
export function planExpiringEmail({ name, subs }: {
  name: string | null;
  subs: NoticeSub[];
}): EmailContent {
  const groups = planGroups(subs);
  const single = groups.length === 1 ? groups[0] : null;
  const allAnnual = groups.every((g) => g.annual);
  // Renovar el mismo plan antes de que venza suma el periodo nuevo al final del actual (renewal.ts).
  const keep = allAnnual
    ? `<p style="margin:0">Si renuevas el mismo plan anual antes de que venza, el año nuevo se suma al final del actual: no pierdes días.</p>`
    : `<p style="margin:0 0 12px">Si renuevas el mismo plan antes de que venza, el mes nuevo se suma al final del actual: no pierdes días.</p>
       <p style="margin:0">¿Prefieres no yapear cada mes? Con el plan anual pagas una sola vez por 12 meses, con ${annualOfferLabel()}. Lo eliges en tu panel al renovar.</p>`;
  const what = single
    ? `<p style="margin:0 0 12px">Tu plan <b>${escapeHtml(single.label)}</b> vence el <b>${limaDate(single.expiresAt)}</b>.</p>`
    : `<p style="margin:0 0 8px">Estos planes vencen pronto:</p>
       <ul style="margin:0 0 12px;padding-left:20px">${groups.map((g) => `<li><b>${escapeHtml(g.label)}</b>, el ${limaDate(g.expiresAt)}</li>`).join('')}</ul>`;

  return {
    subject: single ? `Tu plan ${single.label} vence el ${limaDate(single.expiresAt)}` : 'Tus planes vencen pronto',
    html: emailLayout({
      title: single ? 'Tu plan vence pronto' : 'Tus planes vencen pronto',
      body: `<p style="margin:0 0 12px">Hola${name ? ` ${escapeHtml(name)}` : ''},</p>${what}
        <p style="margin:0 0 12px">Renuévalo con Yape o Plin antes de esa fecha para que tu integración no pase al plan gratis. Validamos cada pago a mano, así que mejor no dejarlo para el último día.</p>
        ${keep}`,
      action: { label: single ? 'Renovar mi plan' : 'Renovar mis planes', href: panelUrl(single?.renew ?? '/dashboard/billing') },
    }),
  };
}

/**
 * Al cliente: se le venció uno o más planes. Un pack vencido completo va junto,
 * y si ya tiene un pago por validar se lo decimos en vez de pedirle que pague.
 */
export function planExpiredEmail({ name, subs, pendingPayment }: {
  name: string | null;
  subs: NoticeSub[];
  pendingPayment?: { product: string; plan: string; createdAt: Date };
}): EmailContent {
  const groups = planGroups(subs);
  const single = groups.length === 1 ? groups[0] : null;

  const what = single
    ? `<p style="margin:0 0 12px">Tu plan <b>${escapeHtml(single.label)}</b> venció el <b>${limaDate(single.expiresAt)}</b>.</p>`
    : `<p style="margin:0 0 8px">Estos planes vencieron:</p>
       <ul style="margin:0 0 12px;padding-left:20px">${groups.map((g) => `<li><b>${escapeHtml(g.label)}</b>, el ${limaDate(g.expiresAt)}</li>`).join('')}</ul>`;

  const free = PRODUCTS.filter((p) => subs.some((s) => s.product === p)).map((p) => `${freePlan(p).monthlyLimit} al mes en ${PRODUCT_NAME[p]}`);
  const fallback = free.length
    ? `<p style="margin:0 0 12px">Tus API keys siguen funcionando, ahora con la cuota del plan gratis: ${escapeHtml(joinEs(free))}.</p>`
    : '';

  const next = pendingPayment
    ? `<p style="margin:0">Ya recibimos tu pago de <b>${escapeHtml(paymentLabel(pendingPayment))}</b> del ${limaDate(pendingPayment.createdAt)} y lo estamos validando: apenas lo aprobemos se reactiva tu plan. No necesitas hacer nada más.</p>`
    : `<p style="margin:0">Renuévalo con Yape o Plin desde tu panel. Si renuevas el mismo plan, mantienes tu día de corte de cada mes.</p>`;

  return {
    subject: single ? `Venció tu plan ${single.label}` : 'Vencieron tus planes',
    html: emailLayout({
      title: single ? 'Tu plan venció' : 'Tus planes vencieron',
      body: `<p style="margin:0 0 12px">Hola${name ? ` ${escapeHtml(name)}` : ''},</p>${what}${fallback}${next}`,
      action: pendingPayment
        ? { label: 'Ver mi panel', href: panelUrl('/dashboard') }
        : { label: single ? 'Renovar mi plan' : 'Renovar mis planes', href: panelUrl(single?.renew ?? '/dashboard/billing') },
    }),
  };
}

/**
 * Al cliente de pago, una sola vez, unos días después de su primer pago: cómo le va.
 * Puede responder el correo (llega a CONTACT_EMAIL) o escribir por WhatsApp; el botón
 * abre el chat con su correo ya escrito, para saber quién es.
 */
export function feedbackEmail({ name, email, plans }: { name: string | null; email: string; plans: string[] }): EmailContent {
  const plan = joinEs(plans);
  const ask = (q: string) => `<li style="margin:0 0 6px">${q}</li>`;
  return {
    subject: `¿Cómo te va con ${HUB.name}?`,
    html: emailLayout({
      title: '¿Cómo te va con tus APIs?',
      body: `<p style="margin:0 0 12px">${hello(name)},</p>
        <p style="margin:0 0 12px">Gracias por confiar en nosotros con ${plans.length > 1 ? 'tus planes' : 'tu plan'} <b>${escapeHtml(plan)}</b>. Ya llevas un tiempo usando la API y nos gustaría saber cómo te va:</p>
        <ul style="margin:0 0 12px;padding-left:20px">
          ${ask('¿Para qué la estás usando (tu tienda, un sistema propio, n8n…)?')}
          ${ask('¿Algo no funcionó como esperabas o te costó integrarlo?')}
          ${ask('¿Qué te gustaría que agreguemos o mejoremos?')}
        </ul>
        <p style="margin:0 0 12px">Basta con responder este correo con un par de líneas: lo leemos todo y nos ayuda a decidir qué mejorar.</p>
        <p style="margin:0">Y si algo no te funciona, no esperes: escríbenos por WhatsApp al <b>${formatPhone(SUPPORT_WHATSAPP)}</b> y lo vemos contigo.</p>`,
      action: { label: 'Escribir por WhatsApp', href: supportWhatsappHref(`Hola, soy ${email} (${HUB.name}). Sobre ${plans.length > 1 ? 'mis planes' : 'mi plan'} ${plan}: `) },
    }),
  };
}

/**
 * Al cliente en prueba (nunca pagó), una sola vez, unos días después de registrarse:
 * cómo le fue, qué lo frenó, y los precios para que pase a un plan de pago. El
 * comienzo depende de cuánto avanzó (sin key, key sin usar, o ya consultó).
 */
export function trialFeedbackEmail({ name, keys, usage }: {
  name: string | null;
  /** Cuántas API keys creó. */
  keys: number;
  /** Consultas de prueba que hizo, por API (solo las que usó). */
  usage: { product: Product; used: number }[];
}): EmailContent {
  const used = usage.reduce((sum, u) => sum + u.used, 0);
  const progress = used > 0
    ? `Ya hiciste ${used} ${used === 1 ? 'consulta' : 'consultas'} de prueba con ${escapeHtml(joinEs(usage.map((u) => BRANDS[u.product].name)))}.`
    : keys > 0
      ? 'Ya creaste tu API key, pero todavía no la has usado.'
      : 'Todavía no creas tu primera API key, así que imaginamos que algo quedó pendiente.';
  const ask = (q: string) => `<li style="margin:0 0 6px">${q}</li>`;

  // Los precios salen de los planes: el destacado de cada API y los packs de planes Básico.
  const offer = (label: string, pricedPen: number, detail: string) =>
    `<li style="margin:0 0 6px"><b>${escapeHtml(label)}</b>: S/ ${pricedPen} al mes · ${escapeHtml(detail)}</li>`;
  const plans = PRODUCTS.flatMap((p) => {
    const plan = PLANS[p].find((x) => x.highlight);
    return plan ? [offer(`${PRODUCT_NAME[p]} ${plan.name}`, plan.pricedPen, plan.features[0])] : [];
  });
  const packs = BUNDLES.filter((b) => b.items.every((i) => i.plan === 'basico')).map((b) => offer(b.name, b.pricedPen, b.description));

  return {
    subject: `¿Pudiste probar ${HUB.name}?`,
    html: emailLayout({
      title: '¿Cómo te fue con la prueba?',
      body: `<p style="margin:0 0 12px">${hello(name)},</p>
        <p style="margin:0 0 12px">Hace unos días creaste tu cuenta en ${escapeHtml(HUB.name)}. ${progress} Queremos que la API te sirva de verdad, así que nos ayudaría mucho que nos cuentes:</p>
        <ul style="margin:0 0 12px;padding-left:20px">
          ${ask('¿Qué querías integrar (tu tienda, un sistema propio, n8n…)?')}
          ${ask('¿Algo te frenó o no funcionó como esperabas?')}
          ${ask('¿Qué te falta para usarla en tu negocio?')}
        </ul>
        <p style="margin:0 0 20px">Basta con responder este correo. Y si quieres, escríbenos por WhatsApp al <b>${formatPhone(SUPPORT_WHATSAPP)}</b> y te ayudamos ${used > 0 ? 'con tu integración' : 'a hacer tu primera consulta'}.</p>
        <p style="margin:0 0 8px"><b>Cuando quieras pasar a producción</b>, estos son los planes más usados:</p>
        <ul style="margin:0 0 12px;padding-left:20px">${plans.join('')}${packs.join('')}</ul>
        <p style="margin:0">Son mensuales (o anuales, con ${annualOfferLabel()}) y se pagan con Yape o Plin desde tu panel, sin tarjeta.</p>`,
      action: { label: 'Ver planes', href: panelUrl('/dashboard/billing') },
    }),
  };
}

/** Los planes de un correo en una línea ("Shalom Plataforma y Olva Básico") y el último vencimiento. */
export function expiredPlans(subs: NoticeSub[]): { label: string; expiredAt: Date } {
  const groups = planGroups(subs);
  return {
    label: joinEs(groups.map((g) => g.label)),
    expiredAt: groups.reduce((max, g) => (g.expiresAt > max ? g.expiresAt : max), groups[0].expiresAt),
  };
}

/**
 * Al cliente que no renovó, 7 días después del vencimiento (lib/exit-survey.ts):
 * lamentamos que se vaya y el motivo con un clic. Cada botón abre /encuesta con el
 * motivo ya marcado; ahí puede dejar un comentario.
 */
export function exitSurveyEmail({ name, subs, reasonUrl }: {
  name: string | null;
  subs: NoticeSub[];
  reasonUrl: (reason: ExitReason) => string;
}): EmailContent {
  const groups = planGroups(subs);
  const single = groups.length === 1 ? groups[0] : null;
  const what = single
    ? `tu plan <b>${escapeHtml(single.label)}</b> venció el <b>${limaDate(single.expiresAt)}</b> y no lo renovaste`
    : `tus planes <b>${escapeHtml(joinEs(groups.map((g) => g.label)))}</b> vencieron y no los renovaste`;
  const t = HUB.theme;
  const buttons = EXIT_REASONS.map(
    (r) => `<a href="${escapeHtml(reasonUrl(r.id))}" style="display:block;margin:0 0 8px;padding:11px 16px;border:1px solid ${t.tint};border-radius:8px;color:${t.foreground};text-decoration:none;font-weight:600">${escapeHtml(r.label)}</a>`,
  ).join('');

  return {
    subject: single ? 'Lamentamos que no hayas renovado tu plan' : 'Lamentamos que no hayas renovado tus planes',
    html: emailLayout({
      title: '¿Nos cuentas por qué?',
      body: `<p style="margin:0 0 12px">${hello(name)},</p>
        <p style="margin:0 0 12px">Vimos que ${what}. Lamentamos que te vayas y nos ayudaría mucho saber por qué. ¿Nos cuentas con un clic?</p>
        <div style="margin:0 0 16px">${buttons}</div>
        <p style="margin:0 0 12px">Te toma unos segundos y leemos cada respuesta.</p>
        <p style="margin:0">Tus API keys siguen funcionando con la cuota del plan gratis, y puedes <a href="${escapeHtml(panelUrl(single?.renew ?? '/dashboard/billing'))}" style="color:${t.primary};font-weight:600">renovar desde tu panel</a> cuando quieras.</p>`,
    }),
  };
}

/** Al dueño: un cliente que no renovó respondió la encuesta de salida (o agregó un comentario). */
export function exitSurveyAnswerEmail({ user, plans, reason, comment }: {
  user: { email: string; name: string | null };
  plans: string;
  reason: string;
  comment: string | null;
}): EmailContent {
  const who = user.name ? `${user.name} (${user.email})` : user.email;
  const label = exitReasonLabel(reason);
  const row = (k: string, value: string) =>
    `<tr><td style="padding:4px 16px 4px 0;color:#475569;vertical-align:top">${k}</td><td style="padding:4px 0"><b>${value}</b></td></tr>`;
  const body = `
    <p style="margin:0 0 16px">${escapeHtml(who)} respondió por qué no renovó.</p>
    <table style="border-collapse:collapse;margin:0 0 8px">
      ${row('Planes', escapeHtml(plans))}
      ${row('Motivo', escapeHtml(label))}
      ${comment ? row('Comentario', escapeHtml(comment).replace(/\n/g, '<br>')) : ''}
    </table>`;
  return {
    subject: `Encuesta de salida: ${user.email} — ${label}`,
    html: emailLayout({ title: comment ? 'Nuevo comentario en la encuesta de salida' : 'Nueva respuesta a la encuesta de salida', body, action: { label: 'Ver en el admin', href: panelUrl('/admin/encuestas') }, support: false }),
  };
}

/** "Hola Luis" (solo el primer nombre, ya escapado). */
function hello(name: string | null): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hola ${escapeHtml(first)}` : 'Hola';
}

/** "a, b y c" */
function joinEs(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} y ${items.at(-1)}`;
}
