// Copy for /partners (ES) and /en/partners (EN).
// Source: section 2 of `programa-partners` (MAT-99), copied in doc `copy-partners`
// of MAT-104 (24/12/2026). Internal "[confirmar con Mathyu]" notes removed.
//
// Rules (MAT-102): never claim to be an OSE/PSE, never mention an SLA, never
// imply affiliation with SUNAT, Shalom or Olva. Code sample: RUC 20000000001
// and TU_API_KEY only.

export type Locale = "es" | "en";

// Partner program (free month / 20% commission) is NOT confirmed by Mathyu.
// Keep false until he confirms. When false the block is not rendered at all
// (it never reaches the HTML).
export const SHOW_PARTNER_PROGRAM = false;

// Secondary CTA channel: Mathyu has not chosen yet (pending in MAT-99/MAT-102).
// Default = WhatsApp shown in the site footer. To switch to email use:
// "mailto:contact@mathyusolutions.com?subject=Mathyu's%20APIs%20para%20agencias"
export const WHATSAPP_NUMBER = "51994283802";

const utm = (content: string) =>
  `utm_source=apis-partners&utm_medium=web&utm_campaign=partners&utm_content=${content}`;

export const registerHref = (content: string) => `/register?${utm(content)}`;

export const contactHref = (locale: Locale) =>
  `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
    locale === "es"
      ? "Hola Mathyu, tengo una agencia/soy desarrollador y quiero usar Mathyu's APIs para las tiendas de mis clientes."
      : "Hi Mathyu, I run an agency / I'm a developer and I want to use Mathyu's APIs for my clients' stores.",
  )}`;

// From the copy. Endpoint path completed with the documented /v1/sunat/documents.
export const codeSample = `POST /v1/sunat/documents      # ver endpoints en sunat.mathyusolutions.com/docs
x-api-key: TU_API_KEY
x-ruc: 20000000001            # RUC ficticio de ejemplo`;

type Step = { title: string; body: string };
type Faq = { q: string; a: string };

export type PartnersCopy = {
  meta: { title: string; description: string };
  eyebrow: string;
  h1: string;
  lead: string;
  ctaPrimary: string;
  ctaSecondary: string;
  // Sections below are ES-only (EN copy is the short version).
  stepsTitle?: string;
  steps?: Step[];
  whyTitle?: string;
  why?: string[];
  plansTitle?: string;
  plans?: {
    headers: [string, string, string];
    rows: [string, string, string][];
  };
  plansLink?: string;
  program?: { title: string; items: string[] };
  faqTitle?: string;
  faqs?: Faq[];
  closingTitle: string;
  disclaimer: string;
};

export const copy: Record<Locale, PartnersCopy> = {
  es: {
    meta: {
      title: "API de facturación SUNAT y envíos para agencias y desarrolladores | Mathyu's APIs",
      description:
        "Boletas, facturas y guías SUNAT, más rastreo de Shalom y Olva para todas las tiendas de tus clientes. Una cuenta y varios RUC, sin costo extra por empresa. Prueba gratis.",
    },
    eyebrow: "Para agencias y desarrolladores",
    h1: "Factura y rastrea envíos para todas las tiendas de tus clientes con una sola API",
    lead: "Boletas, facturas y guías SUNAT, más rastreo de Shalom y Olva. Una cuenta y varios RUC, sin costo extra por empresa.",
    ctaPrimary: "Crear cuenta gratis",
    ctaSecondary: "Hablar con nosotros",
    stepsTitle: "Cómo funciona",
    steps: [
      {
        title: "Registra a tus clientes.",
        body: "Agrega cada empresa con su RUC. Primero prueba en el entorno beta de SUNAT, sin límite.",
      },
      {
        title: "Elige el RUC en cada llamada.",
        body: "Envía la cabecera x-ruc y emite con la misma API key.",
      },
      {
        title: "Paga un solo plan.",
        body: "La cuota de comprobantes es compartida entre todas tus empresas.",
      },
    ],
    whyTitle: "Por qué les sirve a las agencias",
    why: [
      "Un solo proveedor y una sola integración para todos tus proyectos de WooCommerce, Shopify o a medida.",
      "PDF, XML y CDR de cada comprobante.",
      "Consultas de RUC y DNI incluidas.",
      "Rastreo de Shalom y Olva, y hasta 20 cuentas de Shalom Pro con el plan Plataforma.",
      "Precios en soles y pago por Yape o Plin.",
    ],
    plansTitle: "Planes recomendados",
    plans: {
      headers: ["", "Pro", "Empresarial"],
      rows: [
        ["Precio", "S/59/mes", "S/149/mes"],
        ["Comprobantes/mes (total para todos tus RUC)", "5,000", "20,000"],
        ["Varias empresas (RUC)", "Sin costo extra", "Sin costo extra"],
        ["Ideal para", "3–15 tiendas", "15–60 tiendas"],
      ],
    },
    plansLink: "Ver todos los precios",
    program: {
      title: "Programa de partners",
      items: [
        "Si revendes: tu primer mes de Pro gratis al tener 3 RUC en producción.",
        "Si refieres: 20 % de comisión mensual durante 12 meses por cada cliente que paga.",
      ],
    },
    faqTitle: "Preguntas frecuentes",
    faqs: [
      {
        q: "¿Son OSE o PSE?",
        a: "No. Mathyu's APIs es una API para integrar la facturación electrónica con SUNAT en tu sistema.",
      },
      { q: "¿Cobran por RUC?", a: "No. Los planes de pago incluyen varias empresas sin costo extra." },
      {
        q: "¿Puedo probar sin pagar?",
        a: "Sí: 20 comprobantes al mes y pruebas ilimitadas en el entorno beta de SUNAT.",
      },
      { q: "¿Están afiliados a SUNAT, Shalom u Olva?", a: "No. Somos un servicio independiente." },
    ],
    closingTitle: "Empieza gratis hoy",
    disclaimer:
      "Mathyu's APIs es un servicio independiente de Mathyu's Solutions. No estamos afiliados a Shalom, Olva Courier ni a la SUNAT. Las marcas pertenecen a sus titulares.",
  },
  en: {
    meta: {
      title: "One API for invoicing and shipment tracking for agencies in Peru | Mathyu's APIs",
      description:
        "SUNAT e-invoicing plus Shalom and Olva tracking across all your clients' stores in Peru. One account, multiple RUCs, no per-company fee. Free sandbox.",
    },
    eyebrow: "For agencies and developers",
    h1: "One API for invoicing and shipment tracking across all your clients' stores in Peru",
    lead: "SUNAT e-invoicing (boletas, facturas, guías, with PDF/XML/CDR) plus Shalom and Olva tracking. One account, multiple tax IDs (RUC): pick one per request with the x-ruc header. No per-company fee. Pro: S/59/mo for 5,000 documents · Business: S/149/mo for 20,000 documents. Free sandbox on SUNAT beta. Independent service, not affiliated with SUNAT, Shalom or Olva.",
    ctaPrimary: "Start free",
    ctaSecondary: "Talk to us",
    closingTitle: "Start free today",
    disclaimer:
      "Mathyu's APIs is an independent service by Mathyu's Solutions. Not affiliated with SUNAT, Shalom or Olva Courier. Trademarks belong to their owners.",
  },
};
