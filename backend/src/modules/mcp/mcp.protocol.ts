import { z } from 'zod';
import type { Product } from '../../auth/product.decorator';
import type { McpTool } from './mcp.tools';

/**
 * Model Context Protocol sobre HTTP ("Streamable HTTP"), sin estado: cada POST trae un
 * mensaje JSON-RPC y se responde con JSON. Sin sesiones ni stream SSE (GET responde 405,
 * como permite la especificación): no hay conexiones abiertas que mantengan viva una
 * instancia de Cloud Run ni nada que guardar entre requests.
 *
 * Solo herramientas (tools): initialize, ping, tools/list y tools/call.
 */

/** Versiones del protocolo que entendemos, de la más nueva a la más vieja. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export interface McpServerInfo {
  name: string;
  title: string;
  version: string;
  websiteUrl: string;
  instructions: string;
}

export interface TextContent {
  type: 'text';
  text: string;
}

export interface ToolCallResult {
  content: TextContent[];
  isError?: boolean;
}

/** Ejecuta una herramienta con argumentos ya validados. */
export type ToolRunner = (tool: McpTool, args: unknown) => Promise<ToolCallResult>;

export interface McpContext {
  server: McpServerInfo;
  tools: McpTool[];
  run: ToolRunner;
  onError?: (err: unknown, tool: McpTool) => void;
}

type Id = string | number;

const ERR = { invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

const error = (id: Id | null, code: number, message: string) => ({ jsonrpc: '2.0' as const, id, error: { code, message } });
const result = (id: Id, value: unknown) => ({ jsonrpc: '2.0' as const, id, result: value });

const isId = (v: unknown): v is Id => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

/** `additionalProperties: {}` (lo que da Zod para .passthrough()) se escribe `true`: es lo mismo y lo entienden más clientes. */
function portable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(portable);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    const empty = v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
    out[k] = k === 'additionalProperties' && empty ? true : portable(v);
  }
  return out;
}

/** JSON Schema de entrada de cada herramienta (se calcula una vez). */
const schemas = new WeakMap<McpTool, Record<string, unknown>>();
export function inputSchema(tool: McpTool): Record<string, unknown> {
  let s = schemas.get(tool);
  if (!s) {
    const { $schema: _dialect, ...rest } = portable(z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' })) as Record<string, unknown>;
    s = rest.type === 'object' ? rest : { type: 'object', properties: {} };
    schemas.set(tool, s);
  }
  return s;
}

export function toolDescriptor(tool: McpTool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: inputSchema(tool),
    annotations: { title: tool.title, ...tool.annotations },
  };
}

/** "orders.0.orderNumber: ..." de los problemas de Zod. */
function issues(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.') || '(argumentos)'}: ${i.message}`).join('; ');
}

async function callTool(id: Id, params: Record<string, unknown>, ctx: McpContext) {
  const name = params.name;
  if (typeof name !== 'string') return error(id, ERR.invalidParams, 'tools/call necesita params.name');
  const tool = ctx.tools.find((t) => t.name === name);
  if (!tool) return error(id, ERR.invalidParams, `Herramienta desconocida: ${name}`);
  const parsed = tool.input.safeParse(params.arguments ?? {});
  if (!parsed.success) {
    return result(id, { content: [{ type: 'text', text: `Argumentos inválidos para ${name}: ${issues(parsed.error)}` }], isError: true });
  }
  try {
    return result(id, await ctx.run(tool, parsed.data));
  } catch (err) {
    ctx.onError?.(err, tool);
    return result(id, { content: [{ type: 'text', text: `No se pudo ejecutar ${name}. Reintenta en unos segundos.` }], isError: true });
  }
}

async function handleMessage(msg: unknown, ctx: McpContext): Promise<unknown | undefined> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return error(null, ERR.invalidRequest, 'Mensaje JSON-RPC inválido');
  const m = msg as Record<string, unknown>;
  const hasId = 'id' in m && m.id !== undefined;
  if (m.jsonrpc !== '2.0') return error(isId(m.id) ? m.id : null, ERR.invalidRequest, 'Falta jsonrpc: "2.0"');
  // Una respuesta del cliente (no pedimos nada) o una notificación: no se contesta.
  if (typeof m.method !== 'string') return hasId && isId(m.id) && !('result' in m || 'error' in m) ? error(m.id, ERR.invalidRequest, 'Falta method') : undefined;
  if (!hasId) return undefined;
  if (!isId(m.id)) return error(null, ERR.invalidRequest, 'id debe ser un texto o un número');
  const id = m.id;
  const params = m.params && typeof m.params === 'object' && !Array.isArray(m.params) ? (m.params as Record<string, unknown>) : {};

  switch (m.method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(asked as (typeof MCP_PROTOCOL_VERSIONS)[number]) ? asked : MCP_PROTOCOL_VERSIONS[0];
      const { instructions, ...serverInfo } = ctx.server;
      return result(id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo, instructions });
    }
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, { tools: ctx.tools.map(toolDescriptor) });
    case 'tools/call':
      return callTool(id, params, ctx);
    default:
      return error(id, ERR.methodNotFound, `Método no soportado: ${m.method}`);
  }
}

/**
 * Lo que hay que responder a un POST: el objeto (o la lista, si vino un lote) o `undefined`
 * si eran solo notificaciones (202 sin cuerpo).
 */
export async function handleMcpBody(body: unknown, ctx: McpContext): Promise<unknown | undefined> {
  if (Array.isArray(body)) {
    if (!body.length) return error(null, ERR.invalidRequest, 'Lote vacío');
    const out = (await Promise.all(body.map((m) => handleMessage(m, ctx)))).filter((r) => r !== undefined);
    return out.length ? out : undefined;
  }
  return handleMessage(body, ctx);
}

// ─── Respuesta de la API REST → resultado de la herramienta ───────────────────

/** Tope del texto que vuelve al modelo (~15k tokens). */
export const MAX_TEXT = 60_000;

export interface RestResponse {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  body: string;
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

function clip(text: string): string {
  return text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT)}\n…(respuesta recortada: pide menos resultados o usa filtros)`;
}

/** El mensaje de error de la API (Nest, o el formato de apisunat.pe con `payload` por campo). */
function errorText(status: number, data: unknown, headers: RestResponse['headers'], panelUrl: string): string {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const message = Array.isArray(d.message) ? d.message.join('; ') : typeof d.message === 'string' ? d.message : typeof data === 'string' && data ? data.slice(0, 500) : 'Error';
  const lines = [`Error ${status}: ${message}`];
  if (Array.isArray(d.errors)) {
    lines.push(`Campos: ${d.errors.map((e: { path?: unknown; message?: unknown }) => `${String(e?.path ?? '') || '(cuerpo)'}: ${String(e?.message ?? '')}`).join('; ')}`);
  } else if (status === 422 && d.payload && typeof d.payload === 'object') {
    lines.push(`Campos: ${Object.entries(d.payload as Record<string, unknown>).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ')}`);
  }
  const reason = (d.detail as { reason?: unknown } | undefined)?.reason;
  if (typeof reason === 'string') lines.push(`Motivo: ${reason}`);
  const retry = headers['retry-after'];
  if (retry !== undefined) lines.push(`Reintenta en ${String(retry)} segundos.`);
  if (status === 401) {
    lines.push(
      `Falta la API key o no es válida. Créala en ${panelUrl}/dashboard/keys y agrégala al servidor MCP: en la URL (?key=TU_API_KEY, para ChatGPT y los conectores de Claude) o en la cabecera x-api-key (o Authorization: Bearer).`,
    );
  } else if (status === 429) {
    lines.push(`Si agotaste la cuota del mes, revisa tu plan en ${panelUrl}/dashboard/billing.`);
  }
  return lines.join('\n');
}

export function toToolResult(tool: McpTool, args: unknown, res: RestResponse, panelUrl: string): ToolCallResult {
  const data = parse(res.body);
  if (res.status >= 400) return { content: [{ type: 'text', text: errorText(res.status, data, res.headers, panelUrl) }], isError: true };
  const value = tool.transform ? tool.transform(data, args as never) : data;
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return { content: [{ type: 'text', text: clip(text) }] };
}

// ─── Servidores ────────────────────────────────────────────────────────────────

const SITES: Record<Product | 'hub', string> = {
  hub: 'https://apis.mathyusolutions.com',
  shalom: 'https://shalom.mathyusolutions.com',
  olva: 'https://olva.mathyusolutions.com',
  sunat: 'https://sunat.mathyusolutions.com',
};

const COMMON =
  'Servicio independiente de Mathyu\'s Solutions (no afiliado a Shalom, Olva Courier ni a la SUNAT). Cada herramienta usa la API key de tu cuenta y su cuota. ' +
  'Las herramientas que crean guías, emiten o anulan comprobantes hacen operaciones reales: confirma los datos con el usuario antes de usarlas.';

const INSTRUCTIONS: Record<Product, string> = {
  shalom:
    'Shalom (courier del Perú): rastreo de guías, agencias, cotización y creación de guías con Shalom Pro. ' +
    'Para cotizar o crear una guía primero busca el code de las agencias de origen y destino con shalom_search_agencies.',
  olva:
    'Olva Courier (Perú): rastreo de guías, oficinas, ubigeos, cotización y registro de envíos. ' +
    'olva_quote pide ubigeos (olva_find_ubigeo). Para registrar un envío: olva_shipment_origins → olva_shipment_destinations → olva_shipment_categories → olva_create_shipment.',
  sunat:
    'SUNAT (Perú): consulta RUC y DNI, tipo de cambio SBS, validez de comprobantes, SIRE y facturación electrónica (factura, boleta, notas, guías de remisión). ' +
    'Las empresas en ambiente beta emiten comprobantes de prueba; en produccion son reales. Los códigos de SUNAT están en sunat_catalogs.',
};

export function serverInfo(product: Product | undefined): McpServerInfo {
  const names: Record<Product, string> = { shalom: 'Shalom', olva: 'Olva', sunat: 'SUNAT' };
  return {
    name: product ? `mathyu-${product}` : 'mathyu-apis',
    title: product ? `${names[product]} MCP · Mathyu's APIs` : "Mathyu's APIs MCP (Shalom, Olva y SUNAT)",
    version: '1.0.0',
    websiteUrl: `${SITES[product ?? 'hub']}/mcp`,
    instructions: `${product ? INSTRUCTIONS[product] : Object.values(INSTRUCTIONS).join(' ')} ${COMMON}`,
  };
}
