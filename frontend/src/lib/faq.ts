import type { Brand, BrandId } from './brands';
import { PLANS, shownPlans } from './plans';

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
    a: `${free?.monthlyLimit ? `Puedes probarla gratis, con ${free.monthlyLimit} consultas al mes y sin tarjeta. ` : ''}Los planes son ${plans} al mes, con consultas ilimitadas (uso razonable) desde el Básico. Pagas con Yape o Plin y creas tu API key al registrarte.`,
  };
}

export function landingFaq(brand: Brand): FaqItem[] {
  if (brand.id !== 'shalom' && brand.id !== 'olva') return [];
  const [what, ...rest] = BY_BRAND[brand.id] ?? [];
  // El precio va segundo: después de qué es, es lo que más se pregunta.
  return what ? [what, pricingAnswer(brand.id), ...rest] : [pricingAnswer(brand.id)];
}

/** FAQPage de schema.org con las mismas preguntas que se ven en la página. */
export function faqLd(items: FaqItem[]) {
  return {
    '@type': 'FAQPage',
    mainEntity: items.map((i) => ({ '@type': 'Question', name: i.q, acceptedAnswer: { '@type': 'Answer', text: i.a } })),
  };
}
