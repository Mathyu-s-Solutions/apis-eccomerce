import type { Brand, BrandId } from './brands';
import { annualOfferLabel, PLANS, shownPlans } from './plans';

export interface FaqItem {
  q: string;
  a: string;
}

/**
 * Preguntas frecuentes de la portada de Shalom y Olva. Responden lo que la gente busca tal
 * cual ("¿qué es Olva API?", "¿cómo rastreo un envío de Shalom por API?") y salen dos veces
 * del mismo texto: visibles en la página y como FAQPage en el JSON-LD, que tiene que decir
 * lo mismo que se ve. Precios y endpoints salen de los planes y de la documentación.
 */
const BY_BRAND: Partial<Record<BrandId, FaqItem[]>> = {
  shalom: [
    {
      q: '¿Qué es Shalom API?',
      a: 'Es una API REST para integrar Shalom en tu tienda o sistema: rastreo de guías por número y clave, más de 550 agencias con horarios y coordenadas, cotización terrestre y aérea, creación de guías con tu cuenta de Shalom Pro y webhooks cuando cambia el estado de un envío. La ofrece Mathyu’s Solutions; no está afiliada a Shalom Empresarial.',
    },
    {
      q: '¿Cómo rastreo un envío de Shalom por API?',
      a: 'Con POST /v1/shalom/track, mandando el número de guía (orderNumber) y la clave (orderCode); con /track/batch rastreas hasta 20 guías a la vez. Las guías que creas con la API se siguen rastreando con tu cuenta de Shalom Pro aunque Shalom limite su rastreo público, mientras esa cuenta siga conectada.',
    },
    {
      q: '¿Puedo crear guías de Shalom desde mi tienda?',
      a: 'Sí. Conectas una vez tu cuenta de pro.shalom.pe (la contraseña se guarda cifrada), registras el envío con POST /v1/shalom/shipments y descargas el rótulo y el ticket en PDF. Con el plan Plataforma conectas una cuenta por negocio y eliges cuál usar en cada guía.',
    },
    {
      q: '¿Puedo conectar Shalom con ChatGPT, Claude o Codex?',
      a: 'Sí. Shalom MCP es nuestro servidor MCP: lo agregas en ChatGPT, Claude, Codex, Cursor o VS Code con tu API key y le pides en palabras que rastree una guía, busque la agencia más cercana, cotice o cree un envío. Los pasos para cada uno están en la página MCP de este sitio (/mcp).',
    },
    {
      q: '¿Sirve para WooCommerce, Shopify o n8n?',
      a: 'Sí: es una API REST con JSON, así que la llamas desde el backend de tu tienda, un plugin propio o el nodo HTTP Request de n8n, Make o Zapier, con tu API key en el header x-api-key.',
    },
  ],
  olva: [
    {
      q: '¿Qué es Olva API?',
      a: 'Es una API REST para integrar Olva Courier en tu tienda o sistema: rastreo de guías (hasta 50 en una sola llamada), todas las oficinas de Olva con su ubicación, ubigeos del INEI, cotización por ubigeo, registro de envíos con rótulo en PDF y webhooks cuando cambia el estado. La ofrece Mathyu’s Solutions; no está afiliada a Olva Courier.',
    },
    {
      q: '¿Cómo rastreo un envío de Olva por API?',
      a: 'Con POST /v1/olva/track, mandando el número de guía (orderNumber) y la emisión (orderCode). Para actualizar muchos pedidos a la vez, /v1/olva/track/batch rastrea hasta 50 guías y cuenta como una sola consulta.',
    },
    {
      q: '¿Necesito una cuenta de Olva para registrar envíos?',
      a: 'No. POST /v1/olva/shipments registra el envío como en la web de registro de Olva: pagas con un código de PagoEfectivo, al dejar el paquete en la tienda o paga el destinatario, y descargas el rótulo en PDF.',
    },
    {
      q: '¿Puedo conectar Olva con ChatGPT, Claude o Codex?',
      a: 'Sí. Olva MCP es nuestro servidor MCP: lo agregas en ChatGPT, Claude, Codex, Cursor o VS Code con tu API key y le pides en palabras que rastree tus guías, cotice un envío, ubique una oficina o registre el envío. Los pasos para cada uno están en la página MCP de este sitio (/mcp).',
    },
    {
      q: '¿Sirve para WooCommerce, Shopify o n8n?',
      a: 'Sí: es una API REST con JSON, así que la llamas desde el backend de tu tienda, un plugin propio o el nodo HTTP Request de n8n, Make o Zapier, con tu API key en el header x-api-key.',
    },
  ],
};

/** "Prueba con 20 consultas al mes; Básico S/ 25, Plataforma S/ 49 y Empresarial S/ 399 al mes." */
function pricingAnswer(id: 'shalom' | 'olva'): FaqItem {
  const free = PLANS[id].find((p) => p.pricedPen === 0);
  const paid = shownPlans(id).filter((p) => p.pricedPen > 0);
  const list = paid.map((p) => `${p.name} S/ ${p.pricedPen}`);
  const plans = list.length > 1 ? `${list.slice(0, -1).join(', ')} y ${list.at(-1)}` : list[0];
  return {
    q: `¿Cuánto cuesta la API de ${id === 'shalom' ? 'Shalom' : 'Olva'}?`,
    a: `${free?.monthlyLimit ? `Puedes probarla gratis, con ${free.monthlyLimit} consultas al mes y sin tarjeta. ` : ''}Los planes son ${plans} al mes, con consultas ilimitadas (uso razonable) desde el Básico. Pagas con Yape o Plin, por mes o una vez al año con ${annualOfferLabel()}, y creas tu API key al registrarte.`,
  };
}

export function landingFaq(brand: Brand): FaqItem[] {
  if (brand.id !== 'shalom' && brand.id !== 'olva') return [];
  const [what, ...rest] = BY_BRAND[brand.id] ?? [];
  // El precio va segundo: después de qué es, es lo que más se pregunta.
  return what ? [what, pricingAnswer(brand.id), ...rest] : [pricingAnswer(brand.id)];
}

/** Precio de pago más bajo de una API ("desde S/ 20"). */
const fromPrice = (id: BrandId) => Math.min(...PLANS[id].filter((p) => p.pricedPen > 0).map((p) => p.pricedPen));

/**
 * Preguntas de la portada central (apis.mathyusolutions.com), para quien busca "APIs Perú":
 * qué APIs hay, cuánto cuestan, si van con la IA y si son oficiales. Los precios salen de los planes.
 */
export function hubFaq(): FaqItem[] {
  return [
    {
      q: '¿Qué APIs de Perú ofrece Mathyu’s APIs?',
      a: 'Tres APIs REST para tu ecommerce: Shalom (rastreo de guías, más de 550 agencias, cotización, guías con tu cuenta de Shalom Pro y webhooks), Olva Courier (rastreo de hasta 50 guías por consulta, oficinas, ubigeos, cotización y registro de envíos) y SUNAT (facturas, boletas, notas y guías de remisión electrónicas, bajas, consulta RUC y DNI, tipo de cambio SBS y SIRE). Todas se manejan con una sola cuenta.',
    },
    {
      q: '¿Cuánto cuestan las APIs?',
      a: `Cada API tiene un plan de prueba gratis, sin tarjeta. Los planes de pago van desde S/ ${fromPrice('shalom')} al mes en Shalom, S/ ${fromPrice('olva')} en Olva y S/ ${fromPrice('sunat')} en SUNAT, y pagas solo por las que usas, con Yape o Plin. Con el plan anual pagas una sola vez por 12 meses, con ${annualOfferLabel()}.`,
    },
    {
      q: '¿Puedo usarlas desde ChatGPT, Claude o Codex?',
      a: 'Sí. Cada API tiene su servidor MCP: lo conectas a ChatGPT, Claude, Codex, Cursor o VS Code y le pides a la IA que rastree un envío, cree una guía o emita una boleta.',
    },
    {
      q: '¿Son APIs oficiales de Shalom, Olva o la SUNAT?',
      a: 'No. Son APIs propias de Mathyu’s Solutions, una empresa peruana de software, y no están afiliadas a Shalom, Olva Courier ni la SUNAT. Los comprobantes se envían a la SUNAT con las credenciales de tu propia empresa.',
    },
  ];
}

/** FAQPage de schema.org con las mismas preguntas que se ven en la página. */
export function faqLd(items: FaqItem[]) {
  return {
    '@type': 'FAQPage',
    mainEntity: items.map((i) => ({ '@type': 'Question', name: i.q, acceptedAnswer: { '@type': 'Answer', text: i.a } })),
  };
}
