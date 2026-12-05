import { API_URL, BRANDS, type BrandId, type SiteId } from './brands';
import type { FaqItem } from './faq';
import { panelHref } from './urls';

/**
 * Página /mcp de cada sitio: "conecta tu Shalom / Olva / SUNAT con ChatGPT, Claude o Codex".
 * El servidor es backend/src/modules/mcp (las herramientas, en mcp.tools.ts): si cambia una
 * herramienta allá, cambiarla aquí.
 */

export interface McpToolDoc {
  name: string;
  title: string;
  description: string;
  /** Crea, emite o anula algo real. */
  kind?: 'write' | 'destructive';
}

export const MCP_TOOLS: Record<BrandId, McpToolDoc[]> = {
  shalom: [
    { name: 'shalom_track', title: 'Rastrear guía', description: 'Estado e historial de un envío por número de guía y clave.' },
    { name: 'shalom_search_agencies', title: 'Buscar agencias', description: 'Por distrito, provincia, departamento o cercanía, con horario, servicio aéreo y hasta qué tamaño reciben.' },
    { name: 'shalom_quote', title: 'Cotizar envío', description: 'Tarifa terrestre o aérea entre dos agencias, por tamaño de caja, con el tiempo de llegada.' },
    { name: 'shalom_list_pro_accounts', title: 'Cuentas de Shalom Pro', description: 'Las cuentas de pro.shalom.pe conectadas a tu cuenta.' },
    { name: 'shalom_quote_shipment', title: 'Cotizar con Shalom Pro', description: 'El flete de Shalom Pro para un bulto, también "otra medida" (peso y medidas).' },
    { name: 'shalom_create_shipment', title: 'Crear guía', description: 'Registra el envío con tu cuenta de Shalom Pro y devuelve la guía y la clave.', kind: 'write' },
  ],
  olva: [
    { name: 'olva_track', title: 'Rastrear guía', description: 'Estado e historial de eventos de un envío por número de guía y emisión.' },
    { name: 'olva_track_batch', title: 'Rastrear varias guías', description: 'Hasta 50 guías en una llamada, que cuenta como una sola consulta.' },
    { name: 'olva_search_agencies', title: 'Buscar oficinas', description: 'Oficinas y tiendas de Olva por distrito o cercanía, con horario y coordenadas.' },
    { name: 'olva_find_ubigeo', title: 'Buscar ubigeo', description: 'El ubigeo INEI de un distrito, por nombre.' },
    { name: 'olva_quote', title: 'Cotizar envío', description: 'Costo de un sobre o paquete entre dos distritos, a oficina o a domicilio.' },
    { name: 'olva_shipment_origins', title: 'Sedes de origen', description: 'Desde dónde se puede enviar y cómo se paga en cada sede.' },
    { name: 'olva_shipment_destinations', title: 'Destinos', description: 'Tiendas de recojo o distritos con entrega a domicilio desde una sede.' },
    { name: 'olva_shipment_categories', title: 'Categorías de contenido', description: 'Qué contiene el paquete, para registrar el envío.' },
    { name: 'olva_create_shipment', title: 'Registrar envío', description: 'Crea el envío sin cuenta de Olva, con rótulo y, si eliges PagoEfectivo, el código CIP.', kind: 'write' },
  ],
  sunat: [
    { name: 'sunat_ruc', title: 'Consultar RUC', description: 'Razón social, estado, condición y domicilio fiscal desde el padrón de SUNAT.' },
    { name: 'sunat_dni', title: 'Consultar DNI', description: 'Nombre y RUC de una persona que tiene o tuvo RUC.' },
    { name: 'sunat_exchange_rate', title: 'Tipo de cambio SBS', description: 'Compra y venta del dólar y el euro de cualquier fecha.' },
    { name: 'sunat_check_document_validity', title: 'Validez de comprobantes', description: 'Si una factura o boleta de cualquier emisor existe y está aceptada o anulada.' },
    { name: 'sunat_sire_report', title: 'SIRE compras y ventas', description: 'La propuesta del RCE o del RVIE de un periodo.' },
    { name: 'sunat_list_companies', title: 'Empresas emisoras', description: 'Tus empresas y si están en beta o en producción.' },
    { name: 'sunat_list_documents', title: 'Comprobantes emitidos', description: 'Lo que emitiste, con su estado y los enlaces al XML, el CDR y el PDF.' },
    { name: 'sunat_document_status', title: 'Estado de un comprobante', description: 'Estado en SUNAT, XML firmado, CDR y PDF.' },
    { name: 'sunat_catalogs', title: 'Catálogos de SUNAT', description: 'Unidades de medida, afectación del IGV, tipos de nota, detracciones y más.' },
    { name: 'sunat_issue_document', title: 'Emitir comprobante', description: 'Factura, boleta, nota de crédito o débito y guía de remisión, firmadas y enviadas a SUNAT.', kind: 'write' },
    { name: 'sunat_void_document', title: 'Anular comprobante', description: 'Comunica la baja de una factura o nota.', kind: 'destructive' },
  ],
};

/** URL del servidor MCP de un sitio (la central: el de todas las APIs). */
export function mcpUrl(id: SiteId): string {
  return `${API_URL}/v1/${id === 'hub' ? '' : `${id}/`}mcp`;
}

const PRODUCT: Record<SiteId, string> = { hub: 'Shalom, Olva y SUNAT', shalom: 'Shalom', olva: 'Olva', sunat: 'SUNAT' };
const SERVER_NAME: Record<SiteId, string> = { hub: 'mathyu', shalom: 'shalom', olva: 'olva', sunat: 'sunat' };

export interface McpClient {
  id: string;
  name: string;
  /** Dónde funciona. */
  where: string;
  steps: string[];
  code?: { label: string; text: string };
}

/** Cómo conectar el servidor en cada cliente. ChatGPT y los conectores de Claude solo aceptan una URL: la key va en ella. */
export function mcpClients(id: SiteId): McpClient[] {
  const url = mcpUrl(id);
  const name = SERVER_NAME[id];
  const product = PRODUCT[id];
  const label = id === 'hub' ? "Mathyu's APIs" : product;
  return [
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      where: 'chatgpt.com, en la web',
      steps: [
        'En ChatGPT abre Configuración → Aplicaciones y conectores → Configuración avanzada y activa el modo desarrollador (depende de tu plan de ChatGPT).',
        `Crea un conector nuevo: nombre "${label}", la URL de abajo con tu API key y autenticación "Sin autenticación".`,
        `En un chat nuevo, activa el conector desde el botón + y pídele lo que necesites de ${product}.`,
      ],
      code: { label: 'URL del conector', text: `${url}?key=TU_API_KEY` },
    },
    {
      id: 'claude',
      name: 'Claude',
      where: 'claude.ai, Claude Desktop y la app móvil',
      steps: [
        'En Claude abre Configuración → Conectores y elige "Agregar conector personalizado".',
        `Ponle de nombre "${label}" y pega la URL de abajo con tu API key. No necesita OAuth.`,
        `En el chat, activa ${label} en el menú de herramientas y pregúntale.`,
      ],
      code: { label: 'URL del conector', text: `${url}?key=TU_API_KEY` },
    },
    {
      id: 'codex',
      name: 'Codex',
      where: 'Codex CLI y la extensión de Codex para el editor',
      steps: [
        'Agrega el servidor a ~/.codex/config.toml (lo comparten la CLI y la extensión).',
        'Guarda tu API key en la variable de entorno MATHYU_API_KEY: Codex la manda como Authorization: Bearer.',
      ],
      code: { label: '~/.codex/config.toml', text: `[mcp_servers.${name}]\nurl = "${url}"\nbearer_token_env_var = "MATHYU_API_KEY"` },
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      where: 'la terminal',
      steps: [`Agrega el servidor con un comando y revisa que quedó conectado con /mcp.`],
      code: { label: 'terminal', text: `claude mcp add --transport http ${name} ${url} \\\n  --header "x-api-key: TU_API_KEY"` },
    },
    {
      id: 'cursor',
      name: 'Cursor',
      where: 'el editor',
      steps: ['Agrega el servidor a ~/.cursor/mcp.json (o a .cursor/mcp.json del proyecto).'],
      code: { label: 'mcp.json', text: JSON.stringify({ mcpServers: { [name]: { url, headers: { 'x-api-key': 'TU_API_KEY' } } } }, null, 2) },
    },
    {
      id: 'vscode',
      name: 'VS Code',
      where: 'GitHub Copilot en modo agente',
      steps: ['Agrega el servidor a .vscode/mcp.json del proyecto (o desde "MCP: Add Server").'],
      code: { label: '.vscode/mcp.json', text: JSON.stringify({ servers: { [name]: { type: 'http', url, headers: { 'x-api-key': 'TU_API_KEY' } } } }, null, 2) },
    },
  ];
}

/** Cosas que se le pueden pedir a la IA, para la página y la landing. */
export const MCP_PROMPTS: Record<SiteId, string[]> = {
  shalom: [
    '¿Dónde está mi envío de Shalom 12345678, clave AB12?',
    '¿Qué agencias Shalom hay en Cayma, Arequipa, y a qué hora abren el sábado?',
    'Cotiza un envío aéreo de Lima a Cusco en caja S y compáralo con el terrestre.',
    'Crea una guía a la agencia de Trujillo para María Pérez Gómez, DNI 12345678, que pague ella al recoger.',
  ],
  olva: [
    'Rastrea estas 30 guías de Olva y dime cuáles ya se entregaron.',
    '¿Cuánto cuesta enviar un paquete de 2 kg y 30×20×10 cm de Lima a Trujillo, a domicilio?',
    '¿Cuál es la oficina de Olva más cercana a la Plaza de Armas de Piura?',
    'Registra un envío a la tienda de Olva en Arequipa y págalo con PagoEfectivo.',
  ],
  sunat: [
    '¿El RUC 20100066603 está activo y habido? ¿Cuál es su dirección fiscal?',
    'Emite una boleta de S/ 100 por 2 polos a Juan Quispe, DNI 75413811.',
    '¿Cuál fue el tipo de cambio de venta del dólar el 15 de octubre?',
    'Trae mis compras de noviembre del SIRE y suma el IGV por proveedor.',
  ],
  hub: [
    '¿Dónde están mis envíos de Shalom y de Olva de esta semana?',
    'Cotiza Lima → Arequipa con Shalom y con Olva, y dime cuál sale más barato.',
    'Valida el RUC de este cliente y emítele la factura.',
    '¿Cuál fue el tipo de cambio de hoy?',
  ],
};

export interface McpSeo {
  title: string;
  description: string;
  h1: string;
  intro: string;
  /** schema.org alternateName del servidor. */
  alternateNames: string[];
}

export function mcpSeo(id: SiteId): McpSeo {
  switch (id) {
    case 'shalom':
      return {
        title: 'Shalom MCP: conecta Shalom con ChatGPT, Claude y Codex',
        description:
          'Servidor MCP de Shalom: pide a ChatGPT, Claude o Codex que rastree guías, busque agencias, cotice y cree envíos de Shalom. Lo conectas en 2 minutos.',
        h1: 'Conecta tu Shalom con ChatGPT, Claude o Codex',
        intro:
          'Shalom MCP es el servidor MCP de Shalom API: conecta Shalom con tu asistente de IA y pídele en palabras lo que hoy haces a mano. Rastrear una guía, encontrar la agencia más cercana, cotizar y crear el envío.',
        alternateNames: ['MCP de Shalom', 'Servidor MCP de Shalom', 'Shalom MCP Server'],
      };
    case 'olva':
      return {
        title: 'Olva MCP: conecta Olva Courier con ChatGPT, Claude y Codex',
        description:
          'Servidor MCP de Olva Courier: ChatGPT, Claude o Codex rastrean guías, buscan oficinas, cotizan y registran envíos de Olva por ti. Lo conectas en 2 minutos.',
        h1: 'Conecta tu Olva con ChatGPT, Claude o Codex',
        intro:
          'Olva MCP es el servidor MCP de Olva API: conecta Olva Courier con tu asistente de IA y pídele en palabras lo que hoy haces a mano. Rastrear decenas de guías, cotizar un envío, ubicar una oficina y registrar el envío.',
        alternateNames: ['MCP de Olva', 'MCP de Olva Courier', 'Servidor MCP de Olva', 'Olva Courier MCP'],
      };
    case 'sunat':
      return {
        title: 'SUNAT MCP: conecta SUNAT con ChatGPT, Claude y Codex',
        description:
          'Servidor MCP de SUNAT: ChatGPT, Claude o Codex consultan RUC, tipo de cambio y SIRE, y emiten facturas y boletas electrónicas por ti. Lo conectas en 2 minutos.',
        h1: 'Conecta tu SUNAT con ChatGPT, Claude o Codex',
        intro:
          'SUNAT MCP es el servidor MCP de SUNAT API: conecta la facturación electrónica y las consultas de SUNAT con tu asistente de IA. Consultar un RUC, revisar el tipo de cambio, traer el SIRE y emitir una boleta o una factura con solo pedirlo.',
        alternateNames: ['MCP de SUNAT', 'Servidor MCP de SUNAT', 'SUNAT MCP Server', 'MCP de facturación electrónica'],
      };
    default:
      return {
        title: 'MCP de Shalom, Olva y SUNAT para ChatGPT, Claude y Codex',
        description:
          'Servidores MCP de Shalom, Olva Courier y SUNAT: conecta tus envíos y tu facturación electrónica con ChatGPT, Claude o Codex. Un servidor por API o uno para todas.',
        h1: 'Conecta Shalom, Olva y SUNAT con ChatGPT, Claude o Codex',
        intro:
          'Servidores MCP de Mathyu’s APIs: conecta tus envíos de Shalom y Olva y tu facturación electrónica con SUNAT a tu asistente de IA. Usa el servidor de una API o uno solo para las tres.',
        alternateNames: ['MCP de Shalom, Olva y SUNAT', "Mathyu's APIs MCP"],
      };
  }
}

export function mcpFaq(id: SiteId): FaqItem[] {
  const product = PRODUCT[id];
  const owner = id === 'hub' ? 'Shalom, Olva Courier ni a la SUNAT' : BRANDS[id].owner;
  const write =
    id === 'sunat'
      ? 'emitir y anular comprobantes'
      : id === 'hub'
        ? 'crear guías o emitir y anular comprobantes'
        : id === 'shalom'
          ? 'crear guías'
          : 'registrar envíos';
  return [
    {
      q: id === 'hub' ? '¿Qué es un servidor MCP?' : `¿Qué es ${product} MCP?`,
      a: `MCP (Model Context Protocol) es el estándar con el que ChatGPT, Claude, Codex y otros asistentes de IA se conectan a servicios externos. ${id === 'hub' ? 'Nuestros servidores MCP conectan' : `${product} MCP conecta`} ${product} con esos asistentes: le pides algo en palabras y la IA usa la API por ti, con tu cuenta. Lo ofrece Mathyu’s Solutions; no está afiliado a ${owner}.`,
    },
    {
      q: `¿Cómo conecto ${product} con ChatGPT?`,
      a: `En ChatGPT activa el modo desarrollador (Configuración → Aplicaciones y conectores → Configuración avanzada) y crea un conector con la URL ${mcpUrl(id)}?key=TU_API_KEY, sin autenticación. Depende de tu plan de ChatGPT.`,
    },
    {
      q: `¿Cómo conecto ${product} con Claude?`,
      a: `En Claude (web, Desktop o móvil) ve a Configuración → Conectores → Agregar conector personalizado y pega ${mcpUrl(id)}?key=TU_API_KEY. En Claude Code: claude mcp add --transport http ${SERVER_NAME[id]} ${mcpUrl(id)} --header "x-api-key: TU_API_KEY".`,
    },
    {
      q: '¿Funciona con Codex, Cursor o VS Code?',
      a: `Sí. Es un servidor MCP remoto (Streamable HTTP): en Codex se agrega en ~/.codex/config.toml con la key en una variable de entorno, y en Cursor o VS Code en su mcp.json con la cabecera x-api-key. Los pasos de cada uno están en esta página.`,
    },
    {
      q: '¿Cuánto cuesta?',
      a: `No tiene costo aparte: cada herramienta consume la cuota de tu plan igual que el endpoint de la API que usa${id === 'sunat' ? ', y las empresas en beta emiten comprobantes de prueba sin gastar cuota' : ''}. Puedes empezar con el plan de prueba gratis y pagar con Yape o Plin cuando necesites más.`,
    },
    {
      q: '¿Es seguro darle mi API key a la IA?',
      a: `La IA solo puede hacer lo que permite tu API key. Crea una key solo para el asistente desde tu panel (${panelHref('/dashboard/keys')}) y revócala cuando quieras. Donde se pueda, usa la cabecera x-api-key en vez de la URL. Las herramientas para ${write} están marcadas como operaciones reales: ChatGPT y Claude piden tu confirmación antes de usarlas, según cómo los tengas configurados.`,
    },
  ];
}
