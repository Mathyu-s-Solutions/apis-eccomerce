import type { Metadata } from 'next';
import { getSite } from '@/lib/brand-server';
import { HUB, type Site } from '@/lib/brands';
import { faqLd, hubFaq, landingFaq } from '@/lib/faq';
import { PLANS, shownPlans } from '@/lib/plans';
import { jsonLd, pageMetadata, requestOrigin } from '@/lib/seo';
import { HubLanding } from '@/components/landing/hub-landing';
import { OlvaLanding } from '@/components/landing/olva-landing';
import { ShalomLanding } from '@/components/landing/shalom-landing';
import { SunatLanding } from '@/components/landing/sunat-landing';
import { IndependentNotice } from '@/components/site/independent-notice';

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite();
  return pageMetadata(site, { absoluteTitle: site.seo?.title, description: site.seo?.description ?? site.heroSubtitle, path: '/' });
}

/**
 * Datos estructurados para buscadores: quién lo ofrece y, en cada API, sus planes, la API
 * con sus otros nombres ("API de Olva", "Olva Courier API") y las preguntas frecuentes.
 */
function structuredData(site: Site, origin: string) {
  const organization = { '@type': 'Organization', '@id': `${origin}/#org`, name: "Mathyu's Solutions", url: origin, logo: `${origin}/brand/hub/apple-icon.png` };
  if (site.id === 'hub') {
    return {
      '@context': 'https://schema.org',
      '@graph': [
        organization,
        { '@type': 'WebSite', name: HUB.name, url: origin, inLanguage: 'es-PE', description: HUB.seo?.description ?? HUB.heroSubtitle },
        faqLd(hubFaq()),
      ],
    };
  }
  const paid = PLANS[site.id].filter((p) => p.pricedPen > 0).map((p) => p.pricedPen);
  const description = site.seo?.description ?? site.heroSubtitle;
  const alternateName = site.seo?.alternateNames;
  const faq = landingFaq(site);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      organization,
      {
        '@type': 'SoftwareApplication',
        name: site.name,
        ...(alternateName ? { alternateName } : {}),
        description,
        url: origin,
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Web',
        inLanguage: 'es-PE',
        image: `${origin}/brand/${site.id}/og.png`,
        publisher: { '@id': organization['@id'] },
        offers: {
          '@type': 'AggregateOffer',
          priceCurrency: 'PEN',
          lowPrice: 0,
          highPrice: Math.max(...paid),
          offerCount: shownPlans(site.id).length,
        },
      },
      {
        '@type': 'WebAPI',
        name: site.name,
        ...(alternateName ? { alternateName } : {}),
        description,
        url: origin,
        documentation: `${origin}/docs`,
        termsOfService: `${origin}/terminos`,
        provider: { '@id': organization['@id'] },
        areaServed: { '@type': 'Country', name: 'Perú' },
      },
      ...(faq.length ? [faqLd(faq)] : []),
    ],
  };
}

export default async function LandingPage() {
  const [site, origin] = await Promise.all([getSite(), requestOrigin()]);
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.mathyu.dev';

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(structuredData(site, origin)) }} />
      <IndependentNotice site={site} />
      {site.id === 'hub' && <HubLanding />}
      {site.id === 'shalom' && <ShalomLanding brand={site} apiUrl={apiUrl} />}
      {site.id === 'olva' && <OlvaLanding brand={site} apiUrl={apiUrl} />}
      {site.id === 'sunat' && <SunatLanding brand={site} />}
    </>
  );
}
