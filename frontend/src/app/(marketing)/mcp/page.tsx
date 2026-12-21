import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Bot, ChevronDown, KeyRound, MessageSquareText, Plug } from 'lucide-react';
import { getSite } from '@/lib/brand-server';
import { BRAND_IDS, BRANDS, type Site } from '@/lib/brands';
import { faqLd } from '@/lib/faq';
import { MCP_PROMPTS, MCP_TOOLS, mcpClients, mcpFaq, mcpSeo, mcpUrl, type McpToolDoc } from '@/lib/mcp';
import { pageMetadata, requestOrigin } from '@/lib/seo';
import { panelHref } from '@/lib/urls';
import { Badge, Card } from '@/components/ui/primitives';
import { CodeBlock } from '@/components/ui/code-block';
import { ButtonLink } from '@/components/ui/button';
import { Breadcrumbs, JsonLd } from '@/components/site/breadcrumbs';
import { SiteLink } from '@/components/site/site-link';

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite();
  const seo = mcpSeo(site.id);
  return pageMetadata(site, { absoluteTitle: seo.title, description: seo.description, path: '/mcp' });
}

const CLIENT_NAMES = ['ChatGPT', 'Claude', 'Codex', 'Claude Code', 'Cursor', 'VS Code'];

/** El servidor MCP como aplicación, sus preguntas frecuentes y quién lo ofrece. */
function structuredData(site: Site, origin: string) {
  const seo = mcpSeo(site.id);
  const organization = { '@type': 'Organization', '@id': `${origin}/#org`, name: "Mathyu's Solutions", url: origin };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      organization,
      {
        '@type': 'SoftwareApplication',
        name: site.id === 'hub' ? "Mathyu's APIs MCP" : `${site.name.replace(/ API$/, '')} MCP`,
        alternateName: seo.alternateNames,
        description: seo.description,
        url: `${origin}/mcp`,
        applicationCategory: 'DeveloperApplication',
        applicationSubCategory: 'MCP server',
        operatingSystem: 'Web',
        inLanguage: 'es-PE',
        isAccessibleForFree: true,
        featureList: CLIENT_NAMES.map((c) => `Compatible con ${c}`).join(', '),
        offers: { '@type': 'Offer', price: 0, priceCurrency: 'PEN', description: 'Plan de prueba gratis; usa la cuota de tu plan de la API.' },
        publisher: { '@id': organization['@id'] },
      },
      faqLd(mcpFaq(site.id)),
    ],
  };
}

export default async function McpPage() {
  const [site, origin] = await Promise.all([getSite(), requestOrigin()]);
  const seo = mcpSeo(site.id);
  const url = mcpUrl(site.id);
  const tools = site.id === 'hub' ? BRAND_IDS.flatMap((id) => MCP_TOOLS[id]) : MCP_TOOLS[site.id];
  const keysHref = panelHref(site.id === 'hub' ? '/dashboard/keys' : `/dashboard/keys?product=${site.id}`);
  const label = site.id === 'hub' ? 'tus APIs' : `tu ${site.product}`;

  return (
    <>
      <JsonLd data={structuredData(site, origin)} />

      <section className="bg-[var(--dark)] text-white">
        <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 pb-16 pt-10">
          <div className="[&_a]:text-[var(--on-dark-muted)] [&_nav]:text-[var(--on-dark-muted)] [&_span[aria-current]]:text-white">
            <Breadcrumbs items={[{ name: 'Inicio', path: '/' }, { name: 'MCP', path: '/mcp' }]} />
          </div>
          <span className="inline-flex items-center gap-2 self-start rounded-full border border-white/20 px-3.5 py-1.5 text-sm text-[var(--on-dark-muted)]">
            <Bot size={16} aria-hidden /> {site.id === 'hub' ? 'Servidores MCP' : `${site.product} MCP`} · Model Context Protocol
          </span>
          <h1 className="max-w-3xl text-[clamp(36px,5vw,58px)] font-extrabold leading-[1.05] tracking-[-0.03em]">{seo.h1}</h1>
          <p className="max-w-2xl text-lg leading-relaxed text-[var(--on-dark-muted)]">{seo.intro}</p>
          <ul className="flex flex-wrap gap-2" aria-label="Clientes compatibles">
            {CLIENT_NAMES.map((c) => (
              <li key={c} className="rounded-full bg-white/10 px-3 py-1 text-sm font-medium">{c}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-3">
            <ButtonLink href={keysHref}>
              Crear mi API key <ArrowRight size={18} />
            </ButtonLink>
            <a href="#conectar" className="inline-flex items-center rounded-xl border-[1.5px] border-white/40 px-5 py-2.5 font-semibold transition-colors hover:bg-white/10">
              Cómo conectarlo
            </a>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-5xl px-4 py-14">
        <section>
          <h2 className="text-2xl font-semibold">Qué le puedes pedir a la IA</h2>
          <p className="mt-2 max-w-2xl text-[var(--muted)]">
            Escríbele como a una persona. La IA elige la herramienta, llama a la API con tu cuenta y te responde con los datos reales.
          </p>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            {MCP_PROMPTS[site.id].map((p) => (
              <Card key={p} className="flex gap-3 p-4">
                <MessageSquareText size={20} aria-hidden className="mt-0.5 shrink-0 text-[var(--accent)]" />
                <p className="leading-relaxed">“{p}”</p>
              </Card>
            ))}
          </div>
        </section>

        <section className="mt-14">
          <h2 className="text-2xl font-semibold">La URL de tu servidor MCP</h2>
          <p className="mt-2 max-w-2xl text-[var(--muted)]">
            Es un servidor MCP remoto: no instalas nada. Con tu API key en la cabecera <code className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-sm">x-api-key</code> o,
            en ChatGPT y los conectores de Claude, dentro de la misma URL.
          </p>
          <div className="mt-4 space-y-3">
            <CodeBlock label="servidor MCP" code={url} />
            <CodeBlock label="con la key en la URL (ChatGPT y conectores de Claude)" code={`${url}?key=TU_API_KEY`} />
          </div>
          {site.id === 'hub' ? (
            <div className="mt-6 grid gap-4 md:grid-cols-3">
              {BRAND_IDS.map((id) => (
                <SiteLink key={id} site={id} path="/mcp" className="group">
                  <Card className="h-full p-5 transition group-hover:-translate-y-0.5 group-hover:shadow-md">
                    <span className="block h-1.5 w-10 rounded-full" style={{ background: BRANDS[id].theme.signature }} />
                    <h3 className="mt-3 font-semibold">{BRANDS[id].product} MCP</h3>
                    <code className="mt-2 block break-all text-xs text-[var(--muted)]">{mcpUrl(id)}</code>
                    <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-[var(--accent)]">
                      Conectar {BRANDS[id].product} <ArrowRight size={14} />
                    </span>
                  </Card>
                </SiteLink>
              ))}
            </div>
          ) : (
            <p className="mt-4 text-sm text-[var(--muted)]">
              ¿Usas más de una API? <SiteLink site="hub" path="/mcp" className="font-medium text-[var(--accent)] hover:underline">El servidor de todas las APIs</SiteLink> junta
              Shalom, Olva y SUNAT en una sola conexión.
            </p>
          )}
        </section>

        <section id="conectar" className="mt-14 scroll-mt-24">
          <h2 className="text-2xl font-semibold">Conéctalo en 2 minutos</h2>
          <ol className="mt-4 grid gap-3 sm:grid-cols-3">
            {[
              { icon: KeyRound, text: 'Crea una API key en tu panel (gratis, con el plan de prueba).' },
              { icon: Plug, text: 'Agrega el servidor en tu cliente de IA, con los pasos de abajo.' },
              { icon: MessageSquareText, text: `Pídele lo que necesites de ${label}.` },
            ].map((s, i) => (
              <li key={s.text} className="flex gap-3 rounded-xl border border-[var(--border)] p-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                  <s.icon size={18} aria-hidden />
                </span>
                <span className="text-sm leading-relaxed">
                  <b>{i + 1}.</b> {s.text}
                </span>
              </li>
            ))}
          </ol>
          <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
            {mcpClients(site.id).map((c) => (
              <Card key={c.id} id={c.id} className="flex flex-col gap-3 p-5">
                <div>
                  <h3 className="text-lg font-semibold">
                    Conectar {site.id === 'hub' ? 'Shalom, Olva y SUNAT' : site.product} con {c.name}
                  </h3>
                  <p className="text-sm text-[var(--muted)]">En {c.where}.</p>
                </div>
                <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed">
                  {c.steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
                {c.code && <CodeBlock label={c.code.label} code={c.code.text} />}
              </Card>
            ))}
          </div>
          <p className="mt-4 text-sm text-[var(--muted)]">
            Reemplaza <code className="rounded bg-[var(--surface)] px-1.5 py-0.5">TU_API_KEY</code> por una key de tu panel. Te recomendamos crear una solo para la IA: la revocas cuando quieras sin tocar tu tienda.
          </p>
        </section>

        <section className="mt-14">
          <h2 className="text-2xl font-semibold">Herramientas</h2>
          <p className="mt-2 max-w-2xl text-[var(--muted)]">
            Cada herramienta usa un endpoint de la <Link href="/docs" className="font-medium text-[var(--accent)] hover:underline">documentación</Link> con tu key: gasta la misma cuota y tiene los mismos límites.
          </p>
          <Card className="mt-4 divide-y divide-[var(--border)]">
            {tools.map((t) => (
              <ToolRow key={t.name} tool={t} />
            ))}
          </Card>
        </section>

        <section className="mt-14">
          <h2 className="text-2xl font-semibold">Preguntas frecuentes</h2>
          <div className="mt-4 flex flex-col divide-y divide-[var(--border)] border-y border-[var(--border)]">
            {mcpFaq(site.id).map((item, i) => (
              <details key={item.q} className="group py-4" open={i === 0}>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 font-semibold [&::-webkit-details-marker]:hidden">
                  <h3>{item.q}</h3>
                  <ChevronDown size={20} aria-hidden className="shrink-0 text-[var(--accent)] transition-transform group-open:rotate-180" />
                </summary>
                <p className="mt-2 max-w-3xl leading-relaxed text-[var(--muted)]">{item.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="mt-14 flex flex-wrap items-center justify-between gap-6 rounded-2xl bg-[var(--accent-soft)] p-8">
          <div className="max-w-xl">
            <h2 className="text-2xl font-semibold">Conecta {label} con tu IA hoy</h2>
            <p className="mt-1 text-[var(--muted)]">Crea tu cuenta gratis, genera una API key y pégala en ChatGPT, Claude o Codex.</p>
          </div>
          <ButtonLink href={keysHref}>
            Crear mi API key <ArrowRight size={18} />
          </ButtonLink>
        </section>
      </div>
    </>
  );
}

function ToolRow({ tool }: { tool: McpToolDoc }) {
  return (
    <div className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr_auto] sm:items-center sm:gap-4">
      <code className="break-all text-sm">{tool.name}</code>
      <p className="text-sm">
        <b>{tool.title}.</b> <span className="text-[var(--muted)]">{tool.description}</span>
      </p>
      {tool.kind === 'destructive' ? (
        <Badge tone="danger">anula</Badge>
      ) : tool.kind === 'write' ? (
        <Badge tone="warning">crea</Badge>
      ) : (
        <Badge tone="success">consulta</Badge>
      )}
    </div>
  );
}

