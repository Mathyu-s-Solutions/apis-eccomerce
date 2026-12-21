'use client';

import { useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Download, Loader2, Smartphone, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, Input, Label, Select, Alert } from '@/components/ui/primitives';
import { Segmented } from '@/components/admin/segmented';
import { ANNUAL_MONTHS, annualOfferLabel } from '@/lib/plans';
import { formatSoles } from '@/lib/utils';
import { formatPhone, SUPPORT_WHATSAPP, supportWhatsappHref } from '@/lib/whatsapp';

/** QR de Yape: Plin también lo lee (los QR de Yape y Plin son interoperables). */
const PAY_QR = '/pay/yape-qr.png';

/** Cómo se paga algo: por un mes o por un año (plan anual). */
export interface PaymentOption {
  label: string;
  /** Lo que paga hoy: el precio del mes o del año o, en un cambio de plan, la diferencia (más el año). */
  amountPen: number;
  /** Hasta cuándo queda su plan con este pago (la API que vence primero). */
  until?: string;
  /** Cambio a un plan mayor a mitad del periodo (lib/upgrade.ts). */
  upgrade?: {
    days: number;
    /** Vencimiento de sus planes actuales. */
    current: string;
    /** La diferencia por el tiempo que le queda. */
    diffPen: number;
    /** Sus planes actuales son anuales: la diferencia va a precio anual y siguen siendo anuales. */
    annual: boolean;
    monthlyPen: number;
    annualPen: number;
  };
}

/** Algo que se puede pagar: `plan:<api>:<plan>` o `bundle:<pack>`, por mes o por año. */
export interface PaymentChoice {
  value: string;
  group: string;
  /** Algún plan tiene cuota mensual (que también se reinicia cada mes en el plan anual). */
  monthlyQuota: boolean;
  monthly: PaymentOption;
  annual: PaymentOption;
}

interface Props {
  choices: PaymentChoice[];
  initial: string;
  /** Empieza en el plan anual (lo pidió el enlace o ya tiene ese plan anual). */
  initialAnnual?: boolean;
  /** Número para pagar: el mismo con Yape o con Plin. */
  number: string;
  payName: string;
}

export function PaymentForm({ choices, initial, initialAnnual = false, number, payName }: Props) {
  const router = useRouter();
  const [choiceValue, setChoiceValue] = useState(initial);
  const [annual, setAnnual] = useState(initialAnnual);
  const [operationCode, setOperationCode] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const choice = choices.find((c) => c.value === choiceValue);
  const option = choice ? (annual ? choice.annual : choice.monthly) : undefined;
  const groups = [...new Set(choices.map((c) => c.group))];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!file) { setError('Sube la foto del comprobante'); return; }
    setLoading(true);
    try {
      const fd = new FormData();
      const [kind, a, b] = choiceValue.split(':');
      if (kind === 'bundle') fd.set('bundle', a);
      else {
        fd.set('product', a);
        fd.set('plan', b);
      }
      fd.set('cycle', annual ? 'anual' : 'mensual');
      fd.set('operationCode', operationCode);
      fd.set('proof', file);
      const res = await fetch('/api/payments', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.message ?? 'No se pudo registrar el pago'); return; }
      setDone(true);
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <Alert tone="success">
        ¡Recibimos tu comprobante! Lo validaremos pronto y activaremos tu plan. Puedes ver el estado abajo.
        Si tienes algún problema, escríbenos por WhatsApp al{' '}
        <a href={supportWhatsappHref('Hola, acabo de subir mi comprobante de pago en el panel: ')} target="_blank" rel="noopener noreferrer" className="font-medium underline">
          {formatPhone(SUPPORT_WHATSAPP)}
        </a>
        .
      </Alert>
    );
  }

  return (
    <Card className="p-6">
      <h2 className="font-semibold">Pagar con Yape o Plin</h2>
      <p className="mt-1 text-sm text-[var(--muted)]">
        Elige si pagas por mes o por año y el plan de una API o un pack, realiza el pago y sube la foto del comprobante. Validamos y activamos tu plan.
      </p>

      <form onSubmit={submit} className="mt-5 space-y-5">
        <div>
          <span className="mb-1.5 block text-sm font-medium">Cómo pagas</span>
          <Segmented
            label="Cómo pagas"
            value={annual ? 'anual' : 'mensual'}
            onChange={(v) => setAnnual(v === 'anual')}
            options={[
              { value: 'mensual', label: 'Mensual' },
              { value: 'anual', label: `Anual · ${annualOfferLabel()}` },
            ]}
            className="sm:w-auto"
          />
        </div>

        <div className="min-w-0">
          <Label htmlFor="plan">Qué activas</Label>
          <Select id="plan" value={choiceValue} onChange={(e) => setChoiceValue(e.target.value)}>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {choices.filter((c) => c.group === g).map((c) => (
                  <option key={c.value} value={c.value}>{(annual ? c.annual : c.monthly).label}</option>
                ))}
              </optgroup>
            ))}
          </Select>
        </div>

        <div className="flex flex-col gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:flex-row sm:items-center">
          {/* QR estático: quien paga escribe el monto. Sin optimizar para que no se recomprima. */}
          <Image src={PAY_QR} alt="QR para pagar con Yape o Plin" width={224} height={218} unoptimized className="w-44 shrink-0 rounded-lg" />
          <div>
            <div className="flex items-center gap-2 text-sm font-medium">
              <Smartphone size={16} /> Escanea el QR con Yape o Plin, o paga a este número
            </div>
            <p className="mt-2 text-2xl font-bold tracking-wide">{number}</p>
            <p className="text-sm text-[var(--muted)]">{payName} · {option ? formatSoles(option.amountPen) : ''}</p>
            <a href={PAY_QR} download="qr-yape-plin-mathyu.png" className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--accent)] hover:underline">
              <Download size={14} /> Descargar QR
            </a>
          </div>
        </div>

        {option && choice && <OptionNote option={option} annual={annual} monthlyQuota={choice.monthlyQuota} />}

        <div>
          <Label htmlFor="op">Número de operación (opcional)</Label>
          <Input id="op" value={operationCode} onChange={(e) => setOperationCode(e.target.value)} placeholder="Ej. 01234567" />
        </div>

        <div>
          <Label htmlFor="proof">Comprobante (foto o PDF)</Label>
          <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-[var(--border)] px-4 py-5 hover:bg-[var(--surface)]">
            <Upload size={18} className="text-[var(--muted)]" />
            <span className="text-sm text-[var(--muted)]">{file ? file.name : 'Haz clic para subir tu captura del pago'}</span>
            <input
              id="proof"
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className="hidden"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
        </div>

        {error && <Alert tone="error">{error}</Alert>}

        <Button type="submit" disabled={loading}>
          {loading ? <Loader2 size={16} className="animate-spin" /> : null}
          Enviar comprobante
        </Button>
      </form>
    </Card>
  );
}

/** Qué paga hoy y hasta cuándo: el plan anual, un cambio de plan, o las dos cosas. */
function OptionNote({ option, annual, monthlyQuota }: { option: PaymentOption; annual: boolean; monthlyQuota: boolean }) {
  const up = option.upgrade;
  const days = up ? `${up.days} ${up.days === 1 ? 'día' : 'días'}` : '';
  const quota = monthlyQuota ? ' Tu cuota se reinicia cada mes, igual que en el plan mensual.' : '';
  if (up && annual) {
    return (
      <Alert>
        <b>Cambio de plan con un año más:</b> pagas {formatSoles(option.amountPen)}, la diferencia por los {days} que le quedan a tu plan actual ({formatSoles(up.diffPen)})
        y el año del plan nuevo ({formatSoles(up.annualPen)}). Queda activo hasta el {option.until}.{quota}
      </Alert>
    );
  }
  if (up) {
    return (
      <Alert>
        <b>Cambio de plan:</b> pagas {formatSoles(option.amountPen)}, la diferencia{up.annual ? ', a precio anual,' : ''} por los {days} que le quedan a tu plan {up.annual ? 'anual' : 'actual'}.
        Tus planes siguen venciendo el {up.current}; desde ese día, {up.annual ? `${formatSoles(up.annualPen)} al año` : `${formatSoles(up.monthlyPen)} al mes`}.
      </Alert>
    );
  }
  if (annual) {
    return (
      <Alert>
        <b>Plan anual:</b> pagas {formatSoles(option.amountPen)} una sola vez y tu plan queda activo {ANNUAL_MONTHS} meses{option.until ? `, hasta el ${option.until}` : ''}.{quota}
        {' '}Te avisamos unos días antes de que venza.
      </Alert>
    );
  }
  return null;
}
