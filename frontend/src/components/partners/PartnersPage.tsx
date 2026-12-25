// Server component. Uses only Tailwind utilities + the CSS variables already
// defined in the site (--primary, --border, --muted, --section, --dark...).
import Link from "next/link";
import {
  copy,
  codeSample,
  registerHref,
  contactHref,
  SHOW_PARTNER_PROGRAM,
  type Locale,
} from "./content";

const btnBase =
  "inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 h-11 px-5 text-[15px] whitespace-nowrap";
const btnPrimary = `${btnBase} bg-[var(--primary)] text-[var(--on-primary)] hover:bg-[var(--primary-hover)] shadow-sm`;
const btnSecondary = `${btnBase} border border-[var(--border)] bg-white text-[var(--foreground)] hover:bg-[var(--accent-soft)]`;
const h2 = "text-2xl font-bold tracking-tight md:text-3xl";

export function partnersJsonLd(locale: Locale) {
  const faqs = copy[locale].faqs;
  if (!faqs?.length) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    inLanguage: locale === "es" ? "es-PE" : "en",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}

function Ctas({ locale, place, dark = false }: { locale: Locale; place: string; dark?: boolean }) {
  const c = copy[locale];
  return (
    <div className={`flex flex-wrap gap-3 ${dark ? "justify-center" : ""}`}>
      <Link
        href={registerHref(place)}
        className={dark ? `${btnBase} bg-white text-[var(--dark)] hover:bg-[var(--accent-soft)]` : btnPrimary}
        data-cta={`partners_register_${place}`}
      >
        {c.ctaPrimary}
      </Link>
      <a
        href={contactHref(locale)}
        target="_blank"
        rel="noopener"
        className={dark ? `${btnBase} border border-white/30 text-white hover:bg-white/10` : btnSecondary}
        data-cta={`partners_contact_${place}`}
      >
        {c.ctaSecondary}
      </a>
    </div>
  );
}

export default function PartnersPage({ locale }: { locale: Locale }) {
  const c = copy[locale];
  const jsonLd = partnersJsonLd(locale);
  const pricingHref = "/pricing?utm_source=apis-partners&utm_medium=web&utm_campaign=partners&utm_content=plans";

  return (
    <>
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      )}

      {/* Hero */}
      <section className="mx-auto max-w-6xl px-4 pb-12 pt-14 md:pt-20">
        <p className="text-sm font-semibold uppercase tracking-wide text-[var(--muted)]">{c.eyebrow}</p>
        <h1 className="mt-3 max-w-3xl text-4xl font-extrabold tracking-tight text-[var(--foreground)] md:text-5xl">
          {c.h1}
        </h1>
        <p className="mt-5 max-w-2xl text-lg text-[var(--muted)]">{c.lead}</p>
        <div className="mt-8">
          <Ctas locale={locale} place="hero" />
        </div>
      </section>

      {/* How it works + code */}
      {c.steps && (
        <section className="bg-[var(--section)]">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 lg:grid-cols-2">
            <div className="min-w-0">
              <h2 className={h2}>{c.stepsTitle}</h2>
              <ol className="mt-8 space-y-6">
                {c.steps.map((s, i) => (
                  <li key={s.title} className="flex gap-4">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-sm font-bold text-[var(--on-primary)]">
                      {i + 1}
                    </span>
                    <div>
                      <h3 className="font-semibold">{s.title}</h3>
                      <p className="mt-1 text-sm text-[var(--muted)]">{s.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <div className="min-w-0 self-center">
              <pre className="overflow-x-auto rounded-2xl bg-[var(--dark)] p-5 text-[13px] leading-relaxed text-[var(--on-dark-muted)]">
                <code>{codeSample}</code>
              </pre>
            </div>
          </div>
        </section>
      )}

      {/* Why agencies */}
      {c.why && (
        <section className="mx-auto max-w-6xl px-4 py-14">
          <h2 className={h2}>{c.whyTitle}</h2>
          <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {c.why.map((w) => (
              <li key={w} className="rounded-2xl border border-[var(--border)] bg-white p-5 text-[15px]">
                {w}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Recommended plans */}
      {c.plans && (
        <section className="bg-[var(--section)]">
          <div className="mx-auto max-w-4xl px-4 py-14">
            <h2 className={h2}>{c.plansTitle}</h2>
            <div className="mt-8 overflow-x-auto rounded-2xl border border-[var(--border)] bg-white">
              <table className="w-full text-left text-[15px]">
                <thead>
                  <tr className="border-b border-[var(--border)]">
                    {c.plans.headers.map((h, i) => (
                      <th key={i} scope="col" className="p-4 font-bold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {c.plans.rows.map((r) => (
                    <tr key={r[0]} className="border-b border-[var(--border)] last:border-0">
                      <th scope="row" className="p-4 font-medium text-[var(--muted)]">
                        {r[0]}
                      </th>
                      <td className="p-4 font-semibold">{r[1]}</td>
                      <td className="p-4 font-semibold">{r[2]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Link href={pricingHref} className="mt-6 inline-block font-medium underline underline-offset-4">
              {c.plansLink} →
            </Link>
          </div>
        </section>
      )}

      {/* Partner program: hidden until Mathyu confirms (MAT-102). Not rendered when false. */}
      {SHOW_PARTNER_PROGRAM && c.program && (
        <section className="mx-auto max-w-6xl px-4 py-14">
          <h2 className={h2}>{c.program.title}</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-[var(--muted)]">
            {c.program.items.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </section>
      )}

      {/* FAQ */}
      {c.faqs && (
        <section className="mx-auto max-w-3xl px-4 py-14">
          <h2 className={h2}>{c.faqTitle}</h2>
          <div className="mt-6 divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-white">
            {c.faqs.map((f) => (
              <details key={f.q} className="p-5" open>
                <summary className="cursor-pointer font-semibold">{f.q}</summary>
                <p className="mt-3 text-sm text-[var(--muted)]">{f.a}</p>
              </details>
            ))}
          </div>
        </section>
      )}

      {/* Closing CTA */}
      <section className="bg-[var(--dark)] text-white">
        <div className="mx-auto max-w-6xl px-4 py-14 text-center">
          <h2 className={h2}>{c.closingTitle}</h2>
          <div className="mt-8">
            <Ctas locale={locale} place="closing" dark />
          </div>
          <p className="mx-auto mt-10 max-w-2xl text-xs text-[var(--on-dark-muted)]">{c.disclaimer}</p>
        </div>
      </section>
    </>
  );
}
