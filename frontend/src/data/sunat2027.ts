/**
 * Landing "Facturación electrónica SUNAT 2027" (MAT-52 / campaña MAT-38).
 * Framework-agnostic: the same file is used by the Astro page of mathyusolutions.com
 * and by the Next.js page of apis.mathyusolutions.com. Copy approved by Producto APIs:
 * use as-is, do not add promises. No OSE/PSE/homologación/SLA claims.
 *
 * Before deploying: confirm PRODUCT_CODE_REJECTION_NOTE against
 * https://cpe.sunat.gob.pe/informacion_general/codigoproducto (blocks bots with 403).
 */

/** Visible "Actualizado:" date (dd/mm/aaaa) and ISO for schema. Update on every copy change. */
export const UPDATED = { display: '24/12/2026', iso: '2026-12-24' };

export const SLUG = 'sunat-2027';

export const TITLE = 'Facturación electrónica SUNAT 2027: API desde S/20 al mes';
export const DESCRIPTION =
  'Qué cambia en 2027 (notas de crédito 1 a 1, bajas a 7 días) y cómo emitir facturas y boletas por API. Beta SUNAT gratis. Planes desde S/20/mes.';

/** utm_source changes per host so we can tell which page produced the signup. */
export function registerUrl(utmSource: 'apis-landing' | 'mathyusolutions', content = 'cta') {
  const u = new URL('https://apis.mathyusolutions.com/register');
  u.searchParams.set('utm_source', utmSource);
  u.searchParams.set('utm_medium', 'landing');
  u.searchParams.set('utm_campaign', 'sunat-2027');
  u.searchParams.set('utm_content', content);
  return u.toString();
}

export const WA_ADECUACION =
  'https://wa.me/51994283802?text=Hola%20Mathyu%2C%20quiero%20cotizar%20la%20Adecuaci%C3%B3n%20SUNAT%202027';
export const WA_CONTADOR =
  'https://wa.me/51994283802?text=' +
  encodeURIComponent('Hola Mathyu, soy contador y quiero información del plan Estudio (SUNAT 2027)');

export const PRICING_URL = 'https://apis.mathyusolutions.com/pricing?utm_source=sunat-2027&utm_medium=landing&utm_campaign=sunat-2027';
export const DOCS_URL = 'https://sunat.mathyusolutions.com/docs';

export const HERO = {
  h1: 'Tu facturación electrónica, lista para las reglas SUNAT 2027',
  sub: 'Emite facturas, boletas y notas de crédito y débito por API, una nota por comprobante, con bajas, resúmenes diarios, XML, CDR y PDF. Pruébalo gratis en el ambiente beta de SUNAT.',
  primary: 'Crear cuenta gratis',
  secondary: 'Quiero que lo hagan por mí',
  micro: 'Sin tarjeta. Paga con Yape o Plin. Servicio independiente, no afiliado a SUNAT.',
};

/**
 * Product-code row. Verified sources (Dec 2026) point to 2028, but the official CPE page
 * could not be opened by automated tools. If the official page says 2027, change `since`
 * and `note`; if it gives no date, delete the 2028 sentence (keep "anunciado para más adelante").
 */
export const PRODUCT_CODE_YEAR_SENTENCE = 'Las últimas publicaciones lo ubican en 2028.';

export const CHANGES = {
  h2: 'Qué cambia en 2027 (texto oficial, sin alarmismo)',
  cols: ['Desde', 'Cambio', '¿A quién afecta?'] as const,
  rows: [
    {
      since: '1 de enero de 2027',
      change: 'Cada nota de crédito o débito electrónica modifica un solo comprobante (RS 000048-2026/SUNAT).',
      who: 'A quien hace descuentos o devoluciones con una nota sobre varias facturas.',
    },
    {
      since: '1 de enero de 2027',
      change:
        'La baja de facturas y notas, y el resumen diario de boletas, van hasta el sétimo día calendario desde el día siguiente a su generación.',
      who: 'A quien da de baja a mano o fuera de plazo.',
    },
    {
      since: '1 de abril de 2027',
      change:
        'Nuevos emisores electrónicos: operadores aeroportuarios, consorcios (documento de atribución) y recaudadoras de la Garantía de Red Principal.',
      who: 'A sectores específicos.',
    },
    {
      since: 'En curso desde junio de 2026',
      change:
        'Todo RUC nuevo del RMT, el Régimen Especial o el Régimen General es emisor electrónico desde su inscripción (RS 000075-2026/SUNAT).',
      who: 'A negocios nuevos y tiendas online.',
    },
    {
      since: 'Anunciado para más adelante',
      change: `El código de producto SUNAT (8 dígitos, catálogo 25) pasará de observación a rechazo. ${PRODUCT_CODE_YEAR_SENTENCE}`.trim(),
      who: 'A catálogos grandes: conviene prepararse con tiempo.',
    },
  ],
  sources: [
    { label: 'RS 000048-2026/SUNAT', href: 'https://www.sunat.gob.pe/legislacion/superin/2026/000048-2026.pdf' },
    { label: 'RS 000143-2026/SUNAT', href: 'https://www.sunat.gob.pe/legislacion/superin/2026/000143-2026.pdf' },
    { label: 'RS 000075-2026/SUNAT', href: 'https://www.sunat.gob.pe/legislacion/superin/2026/000075-2026.pdf' },
  ],
  note: 'Información general y técnica. No es asesoría tributaria: la responsabilidad de la emisión es de cada empresa. Consulta con tu contador.',
};

export const FEATURES = {
  h2: 'Qué hace la API SUNAT',
  items: [
    'Comprobantes: factura, boleta, nota de crédito y nota de débito en XML UBL 2.1 firmado, con CDR y PDF (A4 y ticket).',
    'Notas 1 a 1: cada nota referencia al comprobante que modifica.',
    'Bajas y resúmenes diarios por API.',
    'Guías de remisión, remitente y transportista.',
    'Varias empresas (RUC) en una cuenta, sin costo extra.',
    'Consultas: RUC, DNI, validez de comprobantes de cualquier emisor, SIRE (compras y ventas), tipo de cambio SBS (gratis).',
    'MCP: úsala desde ChatGPT, Claude, Codex, Cursor o VS Code.',
    'Beta de SUNAT gratis e ilimitada para integrar sin pagar.',
  ],
};

export const PATHS = {
  h2: 'Dos caminos',
  diy: {
    h3: 'Lo integro yo (equipo técnico)',
    p: 'Crea tu cuenta, genera tu API key y emite tu primera boleta en beta en minutos.',
    docsLabel: 'sunat.mathyusolutions.com/docs',
    cta: 'Crear cuenta gratis',
  },
  dfy: {
    h3: 'Que lo haga Mathyu (Adecuación SUNAT 2027)',
    p: 'Conectamos tu sistema a la API y dejamos probados los flujos de 2027: notas 1 a 1, bajas y resúmenes, y la preparación del código de producto. Alcance y precio cerrados antes de empezar. Incluye 3 meses del plan Básico.',
    cta: 'Cotizar por WhatsApp',
  },
};

export const ACCOUNTANTS = {
  h2: '¿Eres contador o estudio contable?',
  p: 'Una sola cuenta para todos los RUC de tus clientes: SIRE, validez de comprobantes y consultas RUC/DNI, también desde ChatGPT o Claude. Plan Estudio: S/59 al mes (S/590 al año hasta el 31/03/2027).',
  cta: 'Hablar con Mathyu',
  fine: 'Requiere las credenciales de API de SUNAT y el usuario SOL de cada empresa, cargados con autorización del cliente.',
};

export const PRICING = {
  h2: 'Precios',
  currencyNote: 'Precios en soles.',
  plans: [
    { name: 'Prueba', price: 'Gratis', amount: 0, detail: '20 comprobantes/mes + beta ilimitada' },
    { name: 'Básico', price: 'S/20/mes', amount: 20, detail: '1,000 comprobantes, RUC/DNI, varios RUC' },
    { name: 'Pro / Estudio', price: 'S/59/mes', amount: 59, detail: '5,000 comprobantes, validez y SIRE' },
    { name: 'Empresarial', price: 'S/149/mes', amount: 149, detail: '20,000 comprobantes, integración a medida' },
  ],
  offer:
    'Oferta SUNAT 2027: paga 10 meses y usa 12 (Básico S/200/año, Pro S/590/año). Pagos hasta el 31/03/2027 con la referencia SUNAT2027.',
  packsLabel: 'Ver planes y packs',
};

export const CHECKLIST = {
  h2: 'Checklist gratis: ¿tu facturación está lista para 2027?',
  items: [
    '¿Tu sistema puede emitir una nota de crédito que referencia más de un comprobante?',
    '¿Tus descuentos de fin de mes se hacen con una sola nota para varias facturas?',
    '¿Das de baja facturas y notas dentro de los 7 días calendario?',
    '¿Envías el resumen diario de boletas a tiempo, incluidas las anuladas?',
    '¿Tus productos tienen un código SUNAT de 8 dígitos válido del catálogo 25?',
    '¿Quién mantiene tu integración con SUNAT si cambia una regla de validación?',
    '¿Guardas el XML y el CDR de cada comprobante y los puedes recuperar?',
    '¿Cuánto pagas por comprobante hoy? (S/70 por 500 son S/0.14 cada uno; con la API, S/0.02.)',
    '¿Tu equipo puede probar en el ambiente beta de SUNAT sin afectar la producción?',
    '¿Tu contador recibe el SIRE y la validez de tus compras sin trabajo manual?',
  ],
  cta: '¿Marcaste 2 o más? Agenda 20 minutos con Mathyu',
  fine: 'Checklist técnico de referencia. No reemplaza la revisión de tu contador ni constituye asesoría tributaria.',
};

export const FAQ = [
  {
    q: '¿Es obligatorio cambiar de proveedor de facturación en 2027?',
    a: 'No. La norma no obliga a cambiar de proveedor. Lo que cambia son algunas reglas, como que cada nota modifique un solo comprobante. Si tu sistema actual ya las cumple, no tienes que migrar. La API es una opción si quieres bajar costos o dejar de mantener tu propia integración.',
  },
  {
    q: "¿Mathyu's APIs es OSE o PSE?",
    a: 'No. Es un servicio independiente: tu empresa emite con sus propias credenciales de SUNAT y la API arma, firma y envía el comprobante por ti. No estamos afiliados a SUNAT.',
  },
  {
    q: '¿La API garantiza que SUNAT acepte mis comprobantes?',
    a: 'No. SUNAT valida cada comprobante y responde con su CDR. La API te devuelve ese estado (aceptado, rechazado, pendiente) y los archivos. Los datos que envías y su tratamiento tributario son tu responsabilidad.',
  },
  {
    q: '¿Qué pasa con mis notas de crédito que agrupan varias facturas?',
    a: 'Desde el 1/1/2027, según la RS 000048-2026/SUNAT, cada nota modifica un solo comprobante. Con la API emites una nota por cada comprobante afectado, indicando el documento que modifica.',
  },
  {
    q: '¿Y el código de producto SUNAT?',
    a: `Es un código de 8 dígitos del catálogo N.° 25. Hoy un código inválido genera una observación. SUNAT anunció que pasará a rechazo${PRODUCT_CODE_YEAR_SENTENCE ? '; las publicaciones más recientes lo ubican en 2028' : ''}. Conviene ir preparando tu catálogo con tu contador.`,
  },
  {
    q: '¿Puedo probar sin pagar?',
    a: 'Sí. La beta de SUNAT es gratis e ilimitada, y el plan Prueba incluye 20 comprobantes al mes. No pedimos tarjeta.',
  },
  { q: '¿Cómo pago?', a: 'Con Yape o Plin. Subes el comprobante en el panel y activamos tu plan.' },
  {
    q: 'Tengo varias empresas o soy contador, ¿cuántas cuentas necesito?',
    a: 'Una. Puedes registrar varios RUC en la misma cuenta y elegir cuál usar en cada llamada. La cuota del plan se comparte entre todos.',
  },
  {
    q: '¿Funciona con mi tienda online?',
    a: 'Sí, si tu tienda puede llamar a una API (WooCommerce, Shopify vía app o middleware, desarrollos a medida). También puedes rastrear tus envíos de Shalom y Olva en la misma cuenta.',
  },
  {
    q: '¿Dan asesoría tributaria?',
    a: 'No. Damos la herramienta y la integración técnica. Para decisiones tributarias, consulta a tu contador.',
  },
];

export const CLOSING = { h2: 'Empieza 2027 con tu facturación en orden' };
export const FOOTER_NOTE =
  "Mathyu's APIs es un servicio independiente de Mathyu's Solutions (Lima, Perú). No está afiliado a SUNAT, Shalom ni Olva Courier.";

/** JSON-LD: FAQPage + Product (offers PEN 20/59/149). No aggregateRating / reviews on purpose. */
export function jsonLd(canonical: string) {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'SUNAT API — Facturación electrónica',
      description: DESCRIPTION,
      url: canonical,
      category: 'Software de facturación electrónica',
      brand: { '@type': 'Brand', name: "Mathyu's APIs" },
      offers: PRICING.plans
        .filter((p) => p.amount > 0)
        .map((p) => ({
          '@type': 'Offer',
          name: `Plan ${p.name}`,
          price: p.amount.toFixed(2),
          priceCurrency: 'PEN',
          availability: 'https://schema.org/InStock',
          url: PRICING_URL.split('?')[0],
          priceSpecification: {
            '@type': 'UnitPriceSpecification',
            price: p.amount.toFixed(2),
            priceCurrency: 'PEN',
            unitCode: 'MON',
          },
        })),
    },
  ];
}
