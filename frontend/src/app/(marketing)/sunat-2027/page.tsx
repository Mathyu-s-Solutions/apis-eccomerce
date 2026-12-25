// MAT-52 · Landing "Facturación electrónica SUNAT 2027" en apis.mathyusolutions.com/sunat-2027.
// El texto vive en src/data/sunat2027.ts (copy aprobado por Producto APIs, mismo archivo que usa la
// web de Mathyu's Solutions). Aquí solo va el marcado. Sin promesas de OSE/PSE/homologación/SLA.
// Las UTM del registro (utm_campaign=sunat-2027) las guarda AttributionCapture + /api/auth/session (MAT-64).
import type { Metadata } from 'next';
import {
  UPDATED, TITLE, DESCRIPTION, SLUG, HERO, CHANGES, FEATURES, PATHS, ACCOUNTANTS, PRICING, CHECKLIST, FAQ, CLOSING,
  FOOTER_NOTE, WA_ADECUACION, WA_CONTADOR, PRICING_URL, DOCS_URL, registerUrl, jsonLd,
} from '@/data/sunat2027';

const CANONICAL = `https://apis.mathyusolutions.com/${SLUG}`;

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: CANONICAL },
  openGraph: { title: TITLE, description: DESCRIPTION, url: CANONICAL, locale: 'es_PE', type: 'website' },
};

const reg = (content: string) => registerUrl('apis-landing', content);
const btnBase =
  'inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 h-11 px-5 text-[15px]';
const btnPrimary = `${btnBase} bg-[var(--primary)] text-[var(--on-primary)] hover:bg-[var(--primary-hover)] shadow-sm`;
const btnSecondary = `${btnBase} border border-[var(--border)] bg-white text-[var(--foreground)] hover:bg-[var(--accent-soft)]`;
const h2 = 'text-2xl font-bold tracking-tight md:text-3xl';
const card = 'rounded-2xl border border-[var(--border)] bg-white p-6';
const fine = 'mt-4 text-sm text-[var(--muted)]';
const link = 'font-medium text-[var(--accent)] underline-offset-2 hover:underline';

function HeroCtas({ place, center = false }: { place: string; center?: boolean }) {
  return (
    <div className={`flex flex-wrap gap-3 ${center ? 'justify-center' : ''}`}>
      <a href={reg(place)} className={btnPrimary} data-cta={`sunat2027_register_${place}`}>
        {HERO.primary} <span aria-hidden="true">→</span>
      </a>
      <a href={WA_ADECUACION} target="_blank" rel="noopener" className={btnSecondary} data-cta={`sunat2027_whatsapp_${place}`}>
        {HERO.secondary}
      </a>
    </div>
  );
}

export default function Sunat2027Page() {
  return (
    <>
      {jsonLd(CANONICAL).map((node, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(node) }} />
      ))}

      <section className="mx-auto max-w-6xl px-4 pb-12 pt-14 md:pt-20">
        <p className="text-sm font-semibold uppercase tracking-wide text-[var(--muted)]">SUNAT 2027</p>
        <h1 className="mt-3 max-w-3xl text-4xl font-extrabold tracking-tight text-[var(--foreground)] md:text-5xl">{HERO.h1}</h1>
        <p className="mt-5 max-w-2xl text-lg text-[var(--muted)]">{HERO.sub}</p>
        <div className="mt-8"><HeroCtas place="hero" /></div>
        <p className="mt-3 text-sm text-[var(--muted)]">{HERO.micro}</p>
        <p className="mt-4 text-xs text-[var(--muted)]">
          Actualizado: <time dateTime={UPDATED.iso}>{UPDATED.display}</time>
        </p>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <h2 className={h2}>{CHANGES.h2}</h2>
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-[15px]">
            <thead>
              <tr>
                {CHANGES.cols.map((c) => (
                  <th key={c} scope="col" className="border-b border-[var(--border)] px-3 py-3 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {CHANGES.rows.map((r) => (
                <tr key={r.change}>
                  <th scope="row" className="whitespace-nowrap border-b border-[var(--border)] px-3 py-4 align-top font-semibold text-[var(--accent)]">{r.since}</th>
                  <td className="border-b border-[var(--border)] px-3 py-4 align-top">{r.change}</td>
                  <td className="border-b border-[var(--border)] px-3 py-4 align-top text-[var(--muted)]">{r.who}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={fine}>
          Fuentes oficiales:{' '}
          {CHANGES.sources.map((s, i) => (
            <span key={s.href}>{i > 0 && ' · '}<a href={s.href} target="_blank" rel="noopener" className={link}>{s.label}</a></span>
          ))}
        </p>
        <p className={fine}><em>{CHANGES.note}</em></p>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <h2 className={h2}>{FEATURES.h2}</h2>
        <ul className="mt-5 list-disc space-y-2 pl-5 text-[var(--muted)]">
          {FEATURES.items.map((i) => <li key={i}>{i}</li>)}
        </ul>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <h2 className={h2}>{PATHS.h2}</h2>
        <div className="mt-5 grid gap-6 md:grid-cols-2">
          <div className={card}>
            <h3 className="text-lg font-semibold">{PATHS.diy.h3}</h3>
            <p className="mt-2 text-sm text-[var(--muted)]">
              {PATHS.diy.p} Documentación: <a href={DOCS_URL} target="_blank" rel="noopener" className={link}>{PATHS.diy.docsLabel}</a>.
            </p>
            <a href={reg('diy')} className={`${btnPrimary} mt-5`} data-cta="sunat2027_register_diy">{PATHS.diy.cta} <span aria-hidden="true">→</span></a>
          </div>
          <div className={card}>
            <h3 className="text-lg font-semibold">{PATHS.dfy.h3}</h3>
            <p className="mt-2 text-sm text-[var(--muted)]">{PATHS.dfy.p}</p>
            <a href={WA_ADECUACION} target="_blank" rel="noopener" className={`${btnSecondary} mt-5`} data-cta="sunat2027_whatsapp_dfy">{PATHS.dfy.cta}</a>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <h2 className={h2}>{ACCOUNTANTS.h2}</h2>
        <p className="mt-4 max-w-3xl text-[var(--muted)]">{ACCOUNTANTS.p}</p>
        <a href={WA_CONTADOR} target="_blank" rel="noopener" className={`${btnSecondary} mt-5`} data-cta="sunat2027_whatsapp_contador">{ACCOUNTANTS.cta}</a>
        <p className={fine}><em>{ACCOUNTANTS.fine}</em></p>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <h2 className={h2}>{PRICING.h2}</h2>
        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PRICING.plans.map((p) => (
            <div key={p.name} className={card}>
              <h3 className="text-lg font-semibold">{p.name}</h3>
              <p className="mt-1 font-mono text-xl text-[var(--accent)]">{p.price}</p>
              <p className="mt-2 text-sm text-[var(--muted)]">{p.detail}</p>
            </div>
          ))}
        </div>
        <p className="mt-5 font-semibold">{PRICING.offer}</p>
        <p className={fine}>{PRICING.currencyNote} <a href={PRICING_URL} className={link}>{PRICING.packsLabel} →</a></p>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <h2 className={h2}>{CHECKLIST.h2}</h2>
        <ol className="mt-5 space-y-2">
          {CHECKLIST.items.map((q, i) => (
            <li key={q} className="border-b border-[var(--border)] py-3">
              <details>
                <summary className="cursor-pointer font-medium">{i + 1}. {q}</summary>
                <label className="mt-2 inline-flex items-center gap-2 text-sm text-[var(--muted)]"><input type="checkbox" /> Sí, me pasa / no lo sé</label>
              </details>
            </li>
          ))}
        </ol>
        <a href={WA_ADECUACION} target="_blank" rel="noopener" className={`${btnPrimary} mt-6`} data-cta="sunat2027_whatsapp_checklist">{CHECKLIST.cta}</a>
        <p className={fine}>{CHECKLIST.fine}</p>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-10">
        <h2 className={h2}>Preguntas frecuentes</h2>
        <div className="mt-5">
          {FAQ.map((f) => (
            <details key={f.q} className="border-b border-[var(--border)] py-4">
              <summary className="cursor-pointer font-semibold">{f.q}</summary>
              <p className="mt-2 text-[var(--muted)]">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 pb-20 pt-10 text-center">
        <h2 className={h2}>{CLOSING.h2}</h2>
        <div className="mt-6"><HeroCtas place="closing" center /></div>
        <p className="mt-3 text-sm text-[var(--muted)]">{HERO.micro}</p>
        <p className={fine}>{FOOTER_NOTE}</p>
      </section>
    </>
  );
}
