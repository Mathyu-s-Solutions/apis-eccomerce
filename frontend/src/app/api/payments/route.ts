import { after, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/current-user';
import { r2Configured, uploadProof } from '@/lib/r2';
import { ANNUAL_MONTHS, annualPrice, getBundle, getPlan, isAnnualCycle, MAX_PROOFS, PRODUCT_NAME, proofsNeeded, purchaseOf, YAPE_MAX_PEN, type PaymentItem } from '@/lib/plans';
import { paymentLabel } from '@/lib/subscriptions';
import { upgradeQuote, upgradeTotal } from '@/lib/upgrade';
import { formatDate } from '@/lib/utils';
import { notifyOwner } from '@/lib/email';
import { paymentReceivedEmail } from '@/lib/email-templates';

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ message: 'No autenticado' }, { status: 401 });

  const payments = await prisma.payment.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, product: true, plan: true, amountPen: true, method: true,
      operationCode: true, status: true, note: true, createdAt: true, reviewedAt: true, items: true,
    },
  });
  return NextResponse.json({ payments: payments.map(({ items, ...p }) => ({ ...p, label: paymentLabel({ ...p, items }) })) });
}

// Registro de un pago (Yape/Plin) con su comprobante: el plan de una API
// (product + plan) o un pack (bundle), por un mes o por un año (cycle = "anual").
// Queda pendiente de validar.
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ message: 'No autenticado' }, { status: 401 });

  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ message: 'Formulario inválido' }, { status: 400 });

  const bundleId = String(form.get('bundle') ?? '');
  const product = String(form.get('product') ?? '');
  const planId = String(form.get('plan') ?? '');
  // Plan anual: paga 12 meses de una vez a precio anual (lib/plans.ts).
  const annual = isAnnualCycle(form.get('cycle'));
  // Yape y Plin pagan al mismo número (y al mismo QR): un solo método.
  const method = 'yape_plin';
  const operationCode = String(form.get('operationCode') ?? '').trim() || null;
  const proofs = form.getAll('proof');

  // Qué se compra: los planes que activa, el monto y cómo se guarda.
  let purchase: { product: string; plan: string; name: string; amountPen: number; monthlyLimit: number | null; items: PaymentItem[] };
  if (bundleId) {
    const bundle = getBundle(bundleId);
    if (!bundle) return NextResponse.json({ message: 'Pack inválido' }, { status: 400 });
    const items = bundle.items.map((i) => ({ ...i, monthlyLimit: getPlan(i.product, i.plan)?.monthlyLimit ?? null }));
    purchase = { product: 'bundle', plan: bundle.id, name: `${bundle.name} (${bundle.description})`, amountPen: bundle.pricedPen, monthlyLimit: null, items };
  } else {
    const plan = getPlan(product, planId);
    if (!plan || plan.pricedPen <= 0) {
      return NextResponse.json({ message: 'Plan inválido' }, { status: 400 });
    }
    const items: PaymentItem[] = [{ product: product as PaymentItem['product'], plan: plan.id, monthlyLimit: plan.monthlyLimit }];
    purchase = { product, plan: plan.id, name: `${PRODUCT_NAME[items[0].product]} ${plan.name}`, amountPen: plan.pricedPen, monthlyLimit: plan.monthlyLimit, items };
  }
  // Si ya tiene un plan y pasa a uno mayor, paga la diferencia por el tiempo que le
  // queda y mantiene su vencimiento (lib/upgrade.ts); con el plan anual, suma además
  // un año desde ese vencimiento. El monto lo pone el servidor.
  const chosen = purchaseOf(bundleId ? `bundle:${bundleId}` : `plan:${product}:${planId}`);
  const subs = await prisma.subscription.findMany({ where: { userId: user.id }, select: { product: true, plan: true, expiresAt: true, annual: true } });
  const quote = chosen ? upgradeQuote(subs, chosen) : null;
  if (quote && chosen) {
    const total = upgradeTotal(quote, chosen, 1, annual);
    const expiresAt = total.expiresAt.toISOString();
    const diff = `diferencia por ${quote.days} ${quote.days === 1 ? 'día' : 'días'}`;
    purchase = {
      ...purchase,
      name: annual
        ? `Cambio a ${purchase.name}: ${diff} y plan anual, vence el ${formatDate(total.expiresAt)}`
        : `Cambio a ${purchase.name}: ${diff}, vence el ${formatDate(total.expiresAt)}`,
      amountPen: total.amountPen,
      // Sigue anual si sus planes lo eran (o si paga el año ahora).
      items: purchase.items.map((i) => ({ ...i, expiresAt, ...(annual || quote.annual ? { annual: true } : {}) })),
    };
  } else if (annual) {
    purchase = {
      ...purchase,
      name: `${purchase.name}, plan anual (${ANNUAL_MONTHS} meses)`,
      amountPen: annualPrice(purchase.amountPen),
      items: purchase.items.map((i) => ({ ...i, months: ANNUAL_MONTHS, annual: true })),
    };
  }

  // Una captura por cada operación de Yape o Plin (hasta S/ 500 cada una): un pago
  // mayor, como un plan anual, llega en varias (lib/plans.ts, proofsNeeded).
  const files = proofs.filter((f): f is File => f instanceof File && f.size > 0);
  const needed = proofsNeeded(purchase.amountPen);
  if (files.length === 0) {
    return NextResponse.json({ message: needed > 1 ? `Sube las ${needed} capturas del pago` : 'Sube la foto del comprobante' }, { status: 400 });
  }
  if (files.length < needed) {
    return NextResponse.json(
      { message: `Este pago va en ${needed} operaciones de Yape o Plin (hasta S/ ${YAPE_MAX_PEN} cada una): sube las ${needed} capturas` },
      { status: 400 },
    );
  }
  if (files.length > MAX_PROOFS) {
    return NextResponse.json({ message: `Sube como máximo ${MAX_PROOFS} capturas` }, { status: 400 });
  }
  for (const [i, file] of files.entries()) {
    const which = files.length > 1 ? `La captura ${i + 1}` : 'El archivo';
    if (file.size > MAX_BYTES) return NextResponse.json({ message: `${which} supera los 5 MB` }, { status: 400 });
    if (!ALLOWED.includes(file.type)) {
      return NextResponse.json({ message: `${which} tiene un formato no permitido (usa JPG, PNG, WEBP o PDF)` }, { status: 400 });
    }
  }

  const uploads = await Promise.all(files.map(async (f) => ({ mime: f.type, bytes: Buffer.from(await f.arrayBuffer()) })));
  const [first, ...extra] = uploads;
  // Al dueño le llegan todas las capturas adjuntas.
  const attachments = uploads.map((u, i) => ({
    filename: `comprobante${uploads.length > 1 ? `-${i + 1}` : ''}.${PROOF_EXT[u.mime] ?? 'bin'}`,
    content: u.bytes,
  }));
  const notice = () => {
    const { subject, html } = paymentReceivedEmail({ user, purchase, method, operationCode, proofs: uploads.length });
    return notifyOwner(subject, html, attachments);
  };

  // Subir a R2 si está configurado; si falla, guardar en la BD (fallback).
  if (r2Configured()) {
    // Creamos el registro primero para tener el id como clave en R2.
    const draft = await prisma.payment.create({
      data: {
        userId: user.id,
        product: purchase.product,
        plan: purchase.plan,
        amountPen: purchase.amountPen,
        monthlyLimit: purchase.monthlyLimit,
        items: purchase.items as unknown as object[],
        method,
        operationCode,
        proofMime: first.mime,
        proofData: Buffer.alloc(0),
        status: 'pending',
      },
    });
    try {
      const proofKey = await uploadProof(draft.id, first.bytes, first.mime);
      await prisma.payment.update({ where: { id: draft.id }, data: { proofKey } });
    } catch {
      // R2 falló: actualizamos con los bytes en la BD para no perder el comprobante.
      await prisma.payment.update({ where: { id: draft.id }, data: { proofData: first.bytes } });
    }
    await saveExtraProofs(draft.id, extra, true);
    after(notice);
    return NextResponse.json({ ok: true, id: draft.id });
  }

  const payment = await prisma.payment.create({
    data: {
      userId: user.id,
      product: purchase.product,
      plan: purchase.plan,
      amountPen: purchase.amountPen,
      monthlyLimit: purchase.monthlyLimit,
      items: purchase.items as unknown as object[],
      method,
      operationCode,
      proofMime: first.mime,
      proofData: first.bytes,
      status: 'pending',
    },
  });
  await saveExtraProofs(payment.id, extra, false);

  // El aviso al dueño (con los comprobantes adjuntos) sale después de responder: el cliente no espera a Resend.
  after(notice);

  return NextResponse.json({ ok: true, id: payment.id });
}

/**
 * La segunda captura en adelante (payment_proofs, position 1, 2…): en R2 si está
 * configurado (`proofs/{id}-2`…) y, si no o si falla, sus bytes en la BD.
 */
async function saveExtraProofs(paymentId: string, extra: { mime: string; bytes: Buffer<ArrayBuffer> }[], r2: boolean): Promise<void> {
  for (const [i, proof] of extra.entries()) {
    const position = i + 1;
    let key: string | null = null;
    if (r2) {
      try {
        key = await uploadProof(paymentId, proof.bytes, proof.mime, position + 1);
      } catch {
        key = null;
      }
    }
    await prisma.paymentProof.create({
      data: { paymentId, position, mime: proof.mime, key, data: key ? Buffer.alloc(0) : proof.bytes },
    });
  }
}

const PROOF_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
