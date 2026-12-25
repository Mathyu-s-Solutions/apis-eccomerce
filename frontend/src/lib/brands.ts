export type BrandId = 'shalom' | 'olva' | 'sunat';

export interface Endpoint {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Relativo al prefijo de la API (/v1/olva), salvo `absolute` (p. ej. /v1/webhooks, de la cuenta). */
  path: string;
  absolute?: boolean;
  summary: string;
  cost?: string;
}

export interface DocSection {
  title: string;
  description: string;
  /** Lo que conviene saber antes de usar estos endpoints (se muestra como lista). */
  notes?: string[];
  endpoints: Endpoint[];
}

/** Un error que la API puede devolver, con qué significa y qué hacer (tabla en /docs). */
export interface ErrorDoc {
  status: number;
  /** `detail.reason` del cuerpo, si lo trae. */
  reason?: string;
  meaning: string;
  action: string;
}

export interface Feature {
  icon: string; // clave mapeada a un ícono de lucide en el componente
  title: string;
  description: string;
}

/**
 * Paleta de cada marca, tomada de los colores oficiales de su web. Se expone como variables
 * CSS en el layout raíz (ver themeVars). Donde el color oficial no llega a contraste AA con
 * texto blanco o sobre blanco, se usa una variante más oscura (primary/accent).
 */
export interface BrandTheme {
  font: 'fira' | 'inter' | 'roboto';
  foreground: string;
  muted: string;
  /** Botón principal. */
  primary: string;
  primaryHover: string;
  onPrimary: string;
  /** Acento legible sobre blanco (texto, íconos) y su fondo suave. */
  accent: string;
  accentSoft: string;
  /** Color insignia de la marca y el texto que va encima. */
  signature: string;
  onSignature: string;
  /** Isotipo del header. */
  mark: string;
  onMark: string;
  header: string;
  onHeader: string;
  /** Secciones oscuras (hero, footer) y su texto secundario. */
  dark: string;
  darker: string;
  onDarkMuted: string;
  /** Color secundario de la marca en tono claro. */
  tint: string;
  /** Fondo de secciones alternas. */
  section: string;
}

export interface Brand {
  id: BrandId;
  name: string; // "Shalom API"
  product: string; // "Shalom"
  /** Con quién NO estamos afiliados, para el aviso legal. */
  owner: string;
  // Host de producción (para resolver la marca por dominio). Ajustable luego.
  hosts: string[];
  tagline: string;
  heroTitle: string;
  heroSubtitle: string;
  theme: BrandTheme;
  // API
  apiPrefix: string; // "/v1/olva"
  features: Feature[];
  docs: DocSection[];
  /** Errores propios de esta API (además de 401/403/429, comunes a todas). */
  errors?: { intro: string; items: ErrorDoc[]; example?: string };
  quickstart: { label: string; code: string }[];
  /** Colección de Postman pública (en GitHub) que se enlaza desde /docs. */
  postmanCollection?: string;
  /**
   * La portada en Google: título y descripción con la búsqueda tal cual la escribe la gente
   * ("Olva API", "API de Olva"), y las otras formas de nombrar la API (alternateName del
   * schema.org). Sin esto, queda "{name} — {tagline}" y la descripción es el heroSubtitle.
   */
  seo?: { title: string; description: string; alternateNames: string[] };
}

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.mathyu.dev';

/**
 * El servidor MCP de cada API (backend/src/modules/mcp): lo mismo que la API, como
 * herramientas para ChatGPT, Claude, Codex y otros agentes. La guía de cada cliente está en /mcp.
 */
function mcpDocs(product: string): DocSection {
  return {
    title: 'MCP: ChatGPT, Claude y Codex',
    description: `Servidor MCP (Model Context Protocol) remoto: conecta ${product} con ChatGPT, Claude, Codex, Cursor o VS Code y pídele a la IA lo mismo que harías con la API. Paso a paso para cada cliente en /mcp.`,
    notes: [
      'La API key va en la cabecera x-api-key (o Authorization: Bearer) o, en los clientes que solo piden una URL (ChatGPT y los conectores de Claude), en la misma URL: ?key=TU_API_KEY.',
      'Cada herramienta llama a uno de los endpoints de esta documentación con tu key: gasta la misma cuota y tiene los mismos límites. Conectarse y listar las herramientas no necesita key.',
      'Streamable HTTP sin sesiones: solo POST con JSON-RPC; GET responde 405.',
    ],
    endpoints: [
      { method: 'POST', path: '/mcp', summary: `Servidor MCP de ${product} (Streamable HTTP)`, cost: 'lo de cada herramienta' },
      { method: 'POST', path: '/v1/mcp', absolute: true, summary: 'Servidor MCP de todas las APIs (con una key de todas)', cost: 'lo de cada herramienta' },
    ],
  };
}

/** Igual en Shalom y Olva: el webhook es de la cuenta y las guías se vigilan por API. */
const WEBHOOKS_DOCS: DocSection = {
  title: 'Webhooks',
  description:
    'Vigilamos tus guías y te avisamos cuando cambian de estado. Cada aviso va firmado: x-mathyu-signature = t=<unix>,v1=HMAC-SHA256(secreto, "<t>.<cuerpo>").',
  endpoints: [
    { method: 'POST', path: '/tracking/subscriptions', summary: 'Vigila una guía (hasta que se entrega)', cost: '1 consulta' },
    { method: 'GET', path: '/tracking/subscriptions', summary: 'Guías que vigilas', cost: 'gratis' },
    { method: 'DELETE', path: '/tracking/subscriptions', summary: 'Deja de vigilar una guía (?orderNumber=)', cost: 'gratis' },
    { method: 'PUT', path: '/v1/webhooks', absolute: true, summary: 'URL del webhook de tu cuenta (devuelve el secreto)', cost: 'gratis' },
    { method: 'POST', path: '/v1/webhooks/test', absolute: true, summary: 'Manda un evento de prueba', cost: 'gratis' },
    { method: 'GET', path: '/v1/webhooks/deliveries', absolute: true, summary: 'Historial de entregas y reintentos', cost: 'gratis' },
  ],
};

function curl(prefix: string, method: string, path: string, body?: string): string {
  const url = `${API_URL}${prefix}${path}`;
  if (method === 'GET') {
    return `curl "${url}" \\\n  -H "x-api-key: $MATHYU_API_KEY"`;
  }
  return `curl -X ${method} "${url}" \\\n  -H "x-api-key: $MATHYU_API_KEY" \\\n  -H "content-type: application/json" \\\n  -d '${body ?? '{}'}'`;
}

export const BRANDS: Record<BrandId, Brand> = {
  shalom: {
    id: 'shalom',
    name: 'Shalom API',
    product: 'Shalom',
    owner: 'Shalom Empresarial',
    hosts: ['shalom.mathyusolutions.com'],
    tagline: 'Integra Shalom en tu ecommerce',
    heroTitle: 'La API de Shalom',
    heroSubtitle:
      'Rastrea envíos, cotiza tarifas terrestres y aéreas, encuentra la agencia más cercana y recibe webhooks cuando cambia una guía de Shalom. Consultas ilimitadas desde S/ 25.',
    theme: {
      font: 'fira',
      foreground: '#222F5C',
      muted: '#5B5B5B',
      primary: '#D41F25',
      primaryHover: '#B9171C',
      onPrimary: '#FFFFFF',
      accent: '#D41F25',
      accentSoft: '#FDECEC',
      signature: '#EE2A2F',
      onSignature: '#FFFFFF',
      mark: '#EE2A2F',
      onMark: '#FFFFFF',
      header: '#FFFFFF',
      onHeader: '#222F5C',
      dark: '#222F5C',
      darker: '#19234A',
      onDarkMuted: '#C9CFE6',
      tint: '#DDF2FB',
      section: '#F4F4F4',
    },
    apiPrefix: '/v1/shalom',
    features: [
      { icon: 'MapPin', title: 'Rastreo de envíos', description: 'Consulta el estado de una guía por número y clave, o por su id interno, con estados normalizados.' },
      { icon: 'Building2', title: 'Agencias', description: 'Más de 550 agencias con horarios y coordenadas: la más cercana a un punto (y con servicio aéreo), y departamentos, provincias y distritos.' },
      { icon: 'Calculator', title: 'Cotización', description: 'Tarifa entre dos agencias, terrestre o aérea: mínimo, precio por tamaño de caja, tiempo de llegada y recargo a domicilio.' },
      { icon: 'Webhook', title: 'Webhooks', description: 'Vigilamos tus guías y te avisamos con un webhook firmado cuando cambian de estado, sin hacer polling.' },
      { icon: 'Truck', title: 'Crea guías', description: 'Registra envíos con tu cuenta de Shalom Pro desde tu tienda y descarga el rótulo y el ticket en PDF.' },
      { icon: 'ShieldCheck', title: 'Estable y monitoreado', description: 'Nos encargamos de los cambios en Shalom para que tu integración no se rompa.' },
    ],
    docs: [
      {
        title: 'Rastreo',
        description: 'Sigue un envío de Shalom por número de guía y clave.',
        notes: [
          'Rastrea cualquier guía de Shalom con su número y clave, aunque no la hayas creado con la API: desde el 30-nov-2026 Shalom pide iniciar sesión para rastrear y la API lo hace por su lado. La respuesta trae cada movimiento con su fecha y hora.',
          'Las guías que creaste con POST /v1/shalom/shipments se consultan primero con la cuenta de Shalom Pro que las creó. Esas respuestas traen "source": "shalom-pro" y solo la etapa actual: registrada (aún no se deja en la agencia), en origen, en tránsito, en destino, en reparto o entregada. No traen la hora de cada movimiento. Lo mismo para esas guías cuando las vigilas con POST /tracking/subscriptions: el aviso llega cuando cambia la etapa.',
          'La cuenta que creó la guía tiene que seguir conectada. Si cambias la cuenta conectada antes de cada guía, las guías de las cuentas anteriores ya no se pueden rastrear así: con el plan Plataforma conecta una cuenta por negocio (PUT /pro/accounts/{account}) y todas sus guías quedan rastreables.',
          'POST /track/status (por ose_id) es para las guías que creaste con la API. Las demás, rastréalas por número y clave con POST /track.',
          'Si Shalom frena por un momento las consultas automáticas, la respuesta es 503 con Retry-After y detail.reason (abajo, en "Respuestas y errores"), y esa consulta no gasta cuota.',
        ],
        endpoints: [
          { method: 'POST', path: '/track', summary: 'Rastrea por número de guía y clave', cost: '1 consulta' },
          { method: 'POST', path: '/track/batch', summary: 'Rastrea hasta 20 guías', cost: '1 por guía' },
          { method: 'POST', path: '/track/status', summary: 'Estado por id interno (ose_id)', cost: 'gratis' },
        ],
      },
      {
        title: 'Agencias y ubicaciones',
        description: 'Catálogo de agencias y ubigeos del INEI.',
        notes: [
          'Cada agencia trae receiveLimit y sendLimit: lo más grande que recibe y que despacha, según Shalom. Es { label, maxPackage, maxWeightKg, maxVolumeM3 }. Por ejemplo, "HASTA PAQUETE M" (maxPackage: "m": no recibe Paquete L ni otra medida) o "HASTA 25 KG / 0.12 M3" (por bulto). Vale null si Shalom no lo informa.',
        ],
        endpoints: [
          { method: 'GET', path: '/agencies', summary: 'Lista agencias (q, department, province, district)', cost: 'gratis' },
          { method: 'GET', path: '/agencies/search', summary: 'Busca por cercanía (near=lat,lng, radiusKm) o servicio aéreo (air=1)', cost: 'gratis' },
          { method: 'GET', path: '/locations/departments', summary: 'Departamentos', cost: 'gratis' },
          { method: 'GET', path: '/locations/departments/{dep}/provinces', summary: 'Provincias de un departamento', cost: 'gratis' },
          { method: 'GET', path: '/locations/departments/{dep}/provinces/{prov}/districts', summary: 'Distritos de una provincia', cost: 'gratis' },
          { method: 'GET', path: '/v1/public/shalom/agencies', absolute: true, summary: 'Demo sin API key (hasta 20 agencias)', cost: 'gratis' },
        ],
      },
      {
        title: 'Cotización',
        description: 'Tarifas entre agencias.',
        endpoints: [
          { method: 'POST', path: '/quote', summary: 'Cotiza entre dos agencias (air: aéreo, homeDelivery: a domicilio)', cost: '1 consulta' },
        ],
      },
      {
        title: 'Guías (Shalom Pro)',
        description:
          'Crea guías a tu nombre con tu cuenta de pro.shalom.pe: conéctala una vez (la contraseña se guarda cifrada) y registra envíos que pagas en la agencia o paga el destinatario. Con el plan Plataforma conectas hasta 20 cuentas (una por negocio) y eliges cuál en cada guía; si tienes más negocios, sumas bloques de 10 cuentas por S/20 al mes, hasta 50. Desde 51, el plan Empresarial (hasta 100).',
        notes: [
          'Tamaños (package): envelope, xxs, xs, s, m, l y custom. custom es "Otra medida" de Shalom Pro, para lo que no entra en las cajas (más pesado o más grande que el Paquete L): manda weightKg y las medidas en cm (lengthCm, widthCm, heightCm). Como en Shalom Pro, cada lado va hasta 150 cm (1.5 m) y el peso hasta 500 kg.',
          'POST /shipments/quote recibe los mismos campos de ruta y bulto (origin, destination, air, package y las medidas) y devuelve el flete que calcula Shalom Pro, sin crear la guía.',
          'Algunas agencias solo reciben hasta cierto tamaño o peso: míralo en receiveLimit de GET /agencies antes de elegir el destino.',
        ],
        endpoints: [
          { method: 'PUT', path: '/pro/account', summary: 'Conecta tu cuenta de Shalom Pro (email y password)', cost: 'gratis' },
          { method: 'GET', path: '/pro/account', summary: 'Cuenta conectada (sin la contraseña)', cost: 'gratis' },
          { method: 'DELETE', path: '/pro/account', summary: 'Desconecta la cuenta y borra sus credenciales', cost: 'gratis' },
          { method: 'PUT', path: '/pro/accounts/{account}', summary: 'Plataforma: conecta una cuenta por negocio, con tu identificador', cost: 'gratis' },
          { method: 'GET', path: '/pro/accounts', summary: 'Plataforma: cuentas conectadas', cost: 'gratis' },
          { method: 'DELETE', path: '/pro/accounts/{account}', summary: 'Plataforma: desconecta una de las cuentas', cost: 'gratis' },
          { method: 'POST', path: '/shipments/quote', summary: 'Cotiza una guía sin crearla, también otra medida (peso y medidas)', cost: '1 consulta' },
          { method: 'POST', path: '/shipments', summary: 'Crea una guía: agencias, tamaño, destinatario, quién paga (y account, si tienes varias)', cost: '1 consulta' },
          { method: 'GET', path: '/shipments/{oseId}/label', summary: 'Rótulo en PDF para la caja (?account= opcional)', cost: 'gratis' },
          { method: 'GET', path: '/shipments/{oseId}/ticket', summary: 'Ticket del envío en PDF (?account= opcional)', cost: 'gratis' },
        ],
      },
      WEBHOOKS_DOCS,
      mcpDocs('Shalom'),
    ],
    errors: {
      intro:
        'Rastreo (/track, /track/batch, /track/status y /tracking/subscriptions): cuando Shalom no deja rastrear una guía, la respuesta es 503 con el header Retry-After y un detail.reason que dice por qué.',
      items: [
        { status: 404, meaning: 'Shalom no tiene esa guía con esa clave (no gasta cuota).', action: 'Revisa el número de guía y la clave.' },
        {
          status: 503,
          reason: 'not_created_with_api',
          meaning: 'Shalom rechazó la consulta en este momento y la guía no se creó con POST /shipments desde tu cuenta (o la API key no es de una cuenta del panel), así que no hay otra forma de leerla ahora.',
          action: 'Reintenta después de Retry-After (no gasta cuota). Las guías que crees con POST /shipments se rastrean con tu cuenta de Shalom Pro aunque Shalom frene las consultas.',
        },
        {
          status: 503,
          reason: 'pro_account_disconnected',
          meaning: 'La guía se creó con la API, pero con una cuenta de Shalom Pro que ya no está conectada (el mensaje dice cuál y cuándo).',
          action: 'Vuelve a conectar esa cuenta. Con el plan Plataforma, como una cuenta más: PUT /pro/accounts/{account}.',
        },
        {
          status: 503,
          reason: 'pro_guide_not_listed',
          meaning: 'La cuenta de Shalom Pro que creó la guía está conectada, pero no la muestra entre sus envíos pendientes, en tránsito ni entregados recientes.',
          action: 'Revisa en pro.shalom.pe si la guía se anuló.',
        },
        {
          status: 503,
          reason: 'pro_unavailable',
          meaning: 'No se pudo consultar la cuenta de Shalom Pro que creó la guía (Shalom Pro no respondió o no dejó entrar).',
          action: 'Reintenta después de Retry-After. Si cambiaste la contraseña de esa cuenta, vuelve a conectarla.',
        },
        { status: 503, meaning: 'Sin detail.reason: Shalom está limitando las consultas o hay muchos rastreos en cola.', action: 'Reintenta después de Retry-After.' },
      ],
      example: `HTTP/1.1 503 Service Unavailable
Retry-After: 900

{
  "success": false,
  "statusCode": 503,
  "error": "Upstream Error",
  "upstream": "shalom",
  "message": "Shalom está rechazando las consultas a su rastreo público (...). Reintenta en 15 min. Esta guía se creó con la API, pero con una cuenta de Shalom Pro que ya no está conectada (...)",
  "detail": { "retryAfterSeconds": 900, "reason": "pro_account_disconnected" }
}`,
    },
    quickstart: [
      { label: 'Rastrear una guía', code: curl('/v1/shalom', 'POST', '/track', '{"orderNumber":"12345678","orderCode":"AB12"}') },
      {
        label: 'Crear una guía Lima → Arequipa',
        code: curl(
          '/v1/shalom',
          'POST',
          '/shipments',
          '{"origin":"220","destination":"7","package":"xs","recipient":{"document":"12345678","name":"MARIA","paternalSurname":"PEREZ","maternalSurname":"GOMEZ","phone":"987654321"}}',
        ),
      },
      {
        label: 'Cotizar otra medida (22 kg, 60×40×35 cm)',
        code: curl('/v1/shalom', 'POST', '/shipments/quote', '{"origin":"220","destination":"7","package":"custom","weightKg":22,"lengthCm":60,"widthCm":40,"heightCm":35}'),
      },
      { label: 'Buscar agencias en Arequipa', code: curl('/v1/shalom', 'GET', '/agencies?department=AREQUIPA') },
      { label: 'Cotizar Lima → Arequipa (aéreo)', code: curl('/v1/shalom', 'POST', '/quote', '{"origin":"220","destination":"7","air":true}') },
    ],
    seo: {
      title: 'Shalom API Perú: la API de Shalom para tu ecommerce',
      description:
        'API de Shalom para tu tienda: rastreo de guías, más de 550 agencias, cotización terrestre y aérea, guías con Shalom Pro y webhooks. Prueba gratis.',
      alternateNames: ['API de Shalom', 'Shalom API Perú', 'API Shalom'],
    },
  },
  olva: {
    id: 'olva',
    name: 'Olva API',
    product: 'Olva',
    owner: 'Olva Courier',
    hosts: ['olva.mathyusolutions.com'],
    tagline: 'Integra Olva Courier en tu ecommerce',
    heroTitle: 'La API de Olva Courier, lista para tu tienda',
    heroSubtitle:
      'Tracking, agencias, ubigeos y cotización de Olva en una sola API REST. Empieza en minutos y paga solo por lo que usas.',
    theme: {
      font: 'inter',
      foreground: '#020617',
      muted: '#475569',
      primary: '#020617',
      primaryHover: '#1E293B',
      onPrimary: '#FFFFFF',
      accent: '#2546BB',
      accentSoft: '#FFF6DF',
      signature: '#F9B52F',
      onSignature: '#020617',
      mark: '#020617',
      onMark: '#F9B52F',
      header: '#F9B52F',
      onHeader: '#020617',
      dark: '#020617',
      darker: '#0F172A',
      onDarkMuted: '#CBD5E1',
      tint: '#FFF6DF',
      section: '#F8FAFC',
    },
    apiPrefix: '/v1/olva',
    features: [
      { icon: 'MapPin', title: 'Rastreo de envíos', description: 'Consulta el estado de una guía por emisión y número, con historial de eventos normalizado.' },
      { icon: 'Layers', title: 'Rastreo en lote', description: 'Hasta 50 guías en una sola llamada.' },
      { icon: 'Building2', title: 'Agencias y ubigeos', description: 'Todas las oficinas de Olva, la más cercana a un punto y departamentos, provincias y distritos.' },
      { icon: 'Calculator', title: 'Cotización', description: 'Calcula el costo de un envío por ubigeo de origen y destino.' },
      { icon: 'Webhook', title: 'Webhooks', description: 'Vigilamos tus guías y te avisamos con un webhook firmado cuando cambian de estado.' },
      { icon: 'Truck', title: 'Registra envíos', description: 'Crea el envío desde tu tienda (PagoEfectivo, pago en tienda o en destino) y descarga el rótulo en PDF, sin cuenta de Olva.' },
    ],
    docs: [
      {
        title: 'Rastreo',
        description: 'Sigue uno o varios envíos.',
        endpoints: [
          { method: 'POST', path: '/track', summary: 'Rastrea una guía', cost: '1 consulta' },
          { method: 'POST', path: '/track/batch', summary: 'Rastrea hasta 50 guías', cost: '1 consulta' },
        ],
      },
      {
        title: 'Agencias y ubicaciones',
        description: 'Agencias y ubigeos del INEI.',
        endpoints: [
          { method: 'GET', path: '/agencies', summary: 'Lista agencias (q, department, province, district)', cost: 'gratis' },
          { method: 'GET', path: '/agencies/search', summary: 'Busca por cercanía (near=lat,lng, radiusKm)', cost: 'gratis' },
          { method: 'GET', path: '/locations/ubigeos', summary: 'Catálogo de ubigeos (lista plana)', cost: 'gratis' },
          { method: 'GET', path: '/locations/departments', summary: 'Departamentos', cost: 'gratis' },
          { method: 'GET', path: '/locations/departments/{dep}/provinces', summary: 'Provincias de un departamento', cost: 'gratis' },
          { method: 'GET', path: '/locations/departments/{dep}/provinces/{prov}/districts', summary: 'Distritos de una provincia', cost: 'gratis' },
          { method: 'GET', path: '/v1/public/olva/agencies', absolute: true, summary: 'Demo sin API key (hasta 20 agencias)', cost: 'gratis' },
        ],
      },
      {
        title: 'Cotización',
        description: 'Calcula tarifas.',
        endpoints: [
          { method: 'POST', path: '/quote', summary: 'Cotiza un envío por ubigeo', cost: '1 consulta' },
        ],
      },
      {
        title: 'Envíos',
        description:
          'Registra envíos como en registrodeenvios.olvacourier.com, sin cuenta de Olva: pagas con un código de PagoEfectivo, al dejar el paquete en la tienda o paga el destinatario. Devuelve el pedido de preventa y el rótulo.',
        endpoints: [
          { method: 'GET', path: '/shipments/origins', summary: 'Sedes de origen y cómo se puede pagar en cada una', cost: 'gratis' },
          { method: 'GET', path: '/shipments/destinations', summary: 'Tiendas de recojo o distritos a domicilio (origin, type, payment)', cost: 'gratis' },
          { method: 'GET', path: '/shipments/categories', summary: 'Categorías de contenido del paquete', cost: 'gratis' },
          { method: 'POST', path: '/shipments', summary: 'Registra un envío: remitente, destinatario, destino y paquete', cost: '1 consulta' },
          { method: 'GET', path: '/shipments/{cartId}/label', summary: 'Rótulo en PDF', cost: 'gratis' },
        ],
      },
      WEBHOOKS_DOCS,
      mcpDocs('Olva'),
    ],
    quickstart: [
      {
        label: 'Registrar un envío Lima → tienda de Arequipa',
        code: curl(
          '/v1/olva',
          'POST',
          '/shipments',
          '{"origin":"43","payment":"pagoefectivo","sender":{"documentType":"ruc","document":"20123456789","firstNames":"MI TIENDA SAC","phone":"987654321","email":"ventas@mitienda.pe"},"recipient":{"documentType":"dni","document":"12345678","firstNames":"MARIA","lastName":"PEREZ GOMEZ","phone":"912345678"},"destination":{"type":"store","officeId":"500"},"package":{"weightKg":1.5,"lengthCm":30,"widthCm":20,"heightCm":10,"categoryId":227,"declaredValue":120}}',
        ),
      },
      { label: 'Cotizar Lima → Arequipa', code: curl('/v1/olva', 'POST', '/quote', '{"origin":"150101","destination":"040101","shipmentType":1,"weight":0.5}') },
      { label: 'Rastrear una guía', code: curl('/v1/olva', 'POST', '/track', '{"orderNumber":"1234567890","orderCode":"26"}') },
    ],
    seo: {
      title: 'Olva API: la API de Olva Courier para tu ecommerce en Perú',
      description:
        'API de Olva Courier para tu tienda: rastreo de guías (50 por llamada), oficinas, ubigeos, cotización, registro de envíos y webhooks. Prueba gratis.',
      alternateNames: ['API de Olva', 'API de Olva Courier', 'Olva Courier API', 'API Olva Perú'],
    },
  },
  sunat: {
    id: 'sunat',
    name: 'SUNAT API',
    product: 'SUNAT',
    owner: 'la SUNAT ni al Estado peruano',
    hosts: ['sunat.mathyusolutions.com'],
    tagline: 'Facturación electrónica y consultas SUNAT',
    heroTitle: 'Emite comprobantes y consulta SUNAT por API',
    heroSubtitle:
      'Factura, boleta, notas, guías de remisión, bajas y consultas (RUC, DNI, validez, SIRE). Una API REST sobre los servicios oficiales de SUNAT, con el mismo JSON que apisunat.pe.',
    theme: {
      font: 'roboto',
      foreground: '#26292E',
      muted: '#4A515C',
      primary: '#0056AC',
      primaryHover: '#00468C',
      onPrimary: '#FFFFFF',
      accent: '#0056AC',
      accentSoft: '#E6F2F8',
      signature: '#0056AC',
      onSignature: '#FFFFFF',
      mark: '#0056AC',
      onMark: '#FFFFFF',
      header: '#FFFFFF',
      onHeader: '#26292E',
      dark: '#0056AC',
      darker: '#26292E',
      onDarkMuted: '#DEE3EA',
      tint: '#E6F2F8',
      section: '#EDF0F4',
    },
    apiPrefix: '/v1/sunat',
    postmanCollection:
      'https://github.com/Mathyu-s-Solutions/apis-eccomerce/tree/main/postman?utm_source=sunat-docs&utm_medium=referral&utm_campaign=partners-multi-ruc',
    features: [
      { icon: 'FileText', title: 'Comprobantes electrónicos', description: 'Factura, boleta, notas de crédito y débito: XML UBL 2.1 firmado, enviado a SUNAT y con su CDR. Crédito, detracción, anticipos, exportación, gratuitas y descuentos.' },
      { icon: 'Truck', title: 'Guías de remisión', description: 'Guía de remitente (transporte público o privado) y de transportista, por la API REST de SUNAT.' },
      { icon: 'FileCheck2', title: 'XML, CDR y PDF', description: 'Enlaces al XML firmado, la constancia de SUNAT y el PDF en A4 o ticket de 80 mm, con QR.' },
      { icon: 'Search', title: 'Consultas', description: 'RUC y DNI desde el padrón de SUNAT, validez de cualquier comprobante, tipo de cambio SBS, reportes SIRE de compras y ventas, y el XML y PDF de tus compras.' },
      { icon: 'Gauge', title: 'Pruebas sin costo', description: 'Tu empresa empieza en beta: emite contra SUNAT beta sin certificado ni cuota. Pasas a producción cuando subes tu certificado.' },
      { icon: 'ShieldCheck', title: 'Compatible con apisunat.pe', description: 'El mismo JSON de entrada y de respuesta: para migrar cambias la URL y la key.' },
    ],
    docs: [
      {
        title: 'Empresas emisoras',
        description: 'Tu RUC y tus credenciales de SUNAT (cifradas, nunca se devuelven). También desde el panel.',
        endpoints: [
          { method: 'POST', path: '/companies', summary: 'Registra o cambia una empresa (beta o producción)', cost: 'gratis' },
          { method: 'GET', path: '/companies', summary: 'Tus empresas y qué les falta para producción', cost: 'gratis' },
          { method: 'DELETE', path: '/companies/{ruc}', summary: 'Borra una empresa sin comprobantes reales', cost: 'gratis' },
        ],
      },
      {
        title: 'Comprobantes',
        description: 'Con más de una empresa, indica cuál con la cabecera x-ruc. En beta no se cobra.',
        endpoints: [
          { method: 'POST', path: '/documents', summary: 'Emite factura, boleta, nota de crédito o de débito', cost: '1 comprobante' },
          { method: 'POST', path: '/voided', summary: 'Comunica la baja de una factura o nota', cost: '1 comprobante' },
          { method: 'POST', path: '/daily-summary', summary: 'Resumen diario: anula o informa boletas', cost: '1 comprobante' },
          { method: 'POST', path: '/status', summary: 'Estado, XML, CDR y PDF de un comprobante', cost: 'gratis' },
          { method: 'GET', path: '/documents', summary: 'Comprobantes emitidos (filtros y paginación)', cost: 'gratis' },
        ],
      },
      {
        title: 'Guías de remisión',
        description: 'En producción usan las credenciales de API de SUNAT de tu empresa.',
        endpoints: [{ method: 'POST', path: '/dispatches', summary: 'Guía de remitente o de transportista', cost: '1 comprobante' }],
      },
      {
        title: 'Consultas',
        description: 'Incluidas en los planes de pago; en el plan gratis cuentan como una.',
        endpoints: [
          { method: 'GET', path: '/ruc/{ruc}', summary: 'Razón social, estado, condición y domicilio fiscal', cost: '1 consulta' },
          { method: 'GET', path: '/dni/{dni}', summary: 'Nombre de una persona con RUC', cost: '1 consulta' },
          { method: 'POST', path: '/cpe/validez', summary: 'Validez de un comprobante de cualquier emisor', cost: '1 consulta' },
          { method: 'GET', path: '/rce', summary: 'SIRE: compras del periodo (?period=AAAAMM)', cost: '1 consulta' },
          { method: 'GET', path: '/rvie', summary: 'SIRE: ventas del periodo (?period=AAAAMM)', cost: '1 consulta' },
          { method: 'GET', path: '/exchange-rate', summary: 'Tipo de cambio SBS (?date=AAAA-MM-DD)', cost: 'gratis' },
          { method: 'GET', path: '/catalogs', summary: 'Catálogos de SUNAT que usa la API', cost: 'gratis' },
        ],
      },
      {
        title: 'Archivos de tus compras (experimental)',
        description:
          'XML, CDR y PDF de las facturas, boletas y notas que te emitieron, tal como los tiene SUNAT: hasta 50 por llamada, en JSON (base64) o en un ZIP. Usa las credenciales de API y el usuario SOL de tu empresa, y solo funciona si SUNAT les habilitó la consulta de comprobantes. Se cobra solo lo que trae archivos.',
        endpoints: [
          { method: 'POST', path: '/rce/files', summary: 'Por lista: RUC del proveedor, tipo, serie y número', cost: '1 por comprobante' },
          { method: 'GET', path: '/rce/files', summary: 'Por periodo del SIRE (?period=AAAAMM&page=1)', cost: '1 por comprobante' },
        ],
      },
      mcpDocs('SUNAT'),
    ],
    quickstart: [
      {
        label: '1. Registra tu empresa (queda en beta: ya puedes emitir)',
        code: curl('/v1/sunat', 'POST', '/companies', '{"ruc":"20123456789","razon_social":"MI EMPRESA S.A.C.","direccion":"AV. LOS OLIVOS 123","ubigeo":"150101"}'),
      },
      {
        label: '2. Emite una boleta',
        code: curl(
          '/v1/sunat',
          'POST',
          '/documents',
          '{"documento":"boleta","serie":"B001","cliente_tipo_de_documento":"1","cliente_numero_de_documento":"75413811","cliente_denominacion":"NOMBRE DEL CLIENTE","items":[{"descripcion":"Polo","cantidad":"2","valor_unitario":"42.372881"}],"total":"100.00"}',
        ),
      },
      {
        label: 'La respuesta trae el estado de SUNAT y los enlaces',
        code: `{
  "success": true,
  "message": "El comprobante fue enviado y aceptado por SUNAT.",
  "payload": {
    "estado": "ACEPTADO",
    "hash": "pFKddbDnm4oRDxNNyTT3VXLXzkOOHkZVIVgr8RV2JVY=",
    "xml": "${API_URL}/v1/sunat/files/…/20123456789-03-B001-1.xml",
    "cdr": "${API_URL}/v1/sunat/files/…/R-20123456789-03-B001-1.xml",
    "pdf": { "ticket": "…-ticket.pdf", "a4": "…/20123456789-03-B001-1.pdf" }
  }
}`,
      },
      { label: 'Consultar un RUC', code: curl('/v1/sunat', 'GET', '/ruc/20100066603') },
    ],
  },
};

export const BRAND_IDS: BrandId[] = ['shalom', 'olva', 'sunat'];

/**
 * Sitio central: landing de todas las APIs y el panel único (cuenta, keys y
 * pagos). Las landings de cada API siguen en sus dominios y mandan al panel.
 */
export interface HubSite {
  id: 'hub';
  name: string;
  tagline: string;
  heroTitle: string;
  heroSubtitle: string;
  hosts: string[];
  theme: BrandTheme;
  /** Título y descripción para buscadores (si no, salen del nombre y del subtítulo). */
  seo?: { title: string; description: string };
}

export type SiteId = BrandId | 'hub';
export type Site = Brand | HubSite;

export const HUB: HubSite = {
  id: 'hub',
  name: "Mathyu's APIs",
  tagline: 'Envíos y facturación para tu ecommerce en Perú',
  heroTitle: 'Las APIs de Perú para tu ecommerce, en una sola cuenta',
  heroSubtitle:
    'Shalom, Olva y SUNAT con un solo registro, un solo panel y pagos con Yape o Plin. Pagas solo por las APIs que usas.',
  // "APIs Perú" describe lo que es (APIs de Perú), seguido de la marca propia: no se usa como nombre,
  // porque APIsPERU y apisperu.pe son marcas de otros.
  seo: {
    title: "APIs Perú para ecommerce: Shalom, Olva y SUNAT | Mathyu's APIs",
    description:
      'APIs de Perú para tu tienda online: rastreo y guías de Shalom y Olva, facturación electrónica SUNAT y consulta RUC y DNI. Una sola cuenta, pagos con Yape o Plin. Prueba gratis.',
  },
  // La raíz mathyusolutions.com es otro sitio: la central (y el panel) va en su subdominio.
  hosts: ['apis.mathyusolutions.com'],
  theme: {
    font: 'inter',
    foreground: '#0F172A',
    muted: '#475569',
    primary: '#4F46E5',
    primaryHover: '#4338CA',
    onPrimary: '#FFFFFF',
    accent: '#4F46E5',
    accentSoft: '#EEF2FF',
    signature: '#4F46E5',
    onSignature: '#FFFFFF',
    mark: '#0F172A',
    onMark: '#FFFFFF',
    header: '#FFFFFF',
    onHeader: '#0F172A',
    dark: '#0F172A',
    darker: '#020617',
    onDarkMuted: '#CBD5E1',
    tint: '#E0E7FF',
    section: '#F8FAFC',
  },
};

export const SITE_IDS: SiteId[] = ['hub', ...BRAND_IDS];
/** Sin dominio propio ni cookie (preview en un solo dominio): la landing central. */
export const DEFAULT_SITE: SiteId = 'hub';

export function getSiteById(id: SiteId): Site {
  return id === 'hub' ? HUB : BRANDS[id];
}

export function siteByHost(host?: string | null): SiteId | null {
  if (!host) return null;
  const h = host.split(':')[0].toLowerCase();
  return SITE_IDS.find((id) => getSiteById(id).hosts.includes(h)) ?? null;
}
