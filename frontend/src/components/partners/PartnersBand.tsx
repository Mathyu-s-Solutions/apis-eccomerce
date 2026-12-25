// Small band to drop into /pricing (below the packs or at the end of the page).
import Link from "next/link";

export default function PartnersBand() {
  return (
    <div className="mt-12 flex flex-col items-start justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--section)] p-6 md:flex-row md:items-center">
      <div>
        <p className="font-semibold">¿Tienes una agencia o integras tiendas para otros?</p>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Boletas, facturas y guías SUNAT, más rastreo de Shalom y Olva. Una cuenta y varios RUC, sin costo extra por empresa.
        </p>
      </div>
      <Link
        href="/partners?utm_source=apis-pricing&utm_medium=web&utm_campaign=partners&utm_content=pricing-band"
        className="inline-flex h-10 items-center rounded-xl bg-[var(--primary)] px-4 text-sm font-medium text-[var(--on-primary)] hover:bg-[var(--primary-hover)]"
      >
        Para agencias y desarrolladores →
      </Link>
    </div>
  );
}
