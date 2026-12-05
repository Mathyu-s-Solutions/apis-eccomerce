import { describe, expect, it } from 'vitest';
import { maskUrlSecrets } from '../src/common/http/mask-url';
import { mcpApiKey, productOfPath } from '../src/modules/mcp/mcp.controller';
import { handleMcpBody, inputSchema, MAX_TEXT, MCP_PROTOCOL_VERSIONS, serverInfo, toToolResult, type McpContext } from '../src/modules/mcp/mcp.protocol';
import { findUbigeos, MCP_TOOLS, toolsFor } from '../src/modules/mcp/mcp.tools';

const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name)!;

function ctx(over: Partial<McpContext> = {}): McpContext {
  return {
    server: serverInfo('shalom'),
    tools: toolsFor('shalom'),
    run: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    ...over,
  };
}

const rpc = (method: string, params?: unknown, id: number | string = 1) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });

describe('MCP: protocolo', () => {
  it('initialize acepta la versión del cliente si la conoce y si no, ofrece la última', async () => {
    const known = (await handleMcpBody(rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }), ctx())) as any;
    expect(known.result.protocolVersion).toBe('2025-06-18');
    expect(known.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(known.result.serverInfo).toMatchObject({ name: 'mathyu-shalom', version: expect.any(String), websiteUrl: 'https://shalom.mathyusolutions.com/mcp' });
    expect(known.result.instructions).toMatch(/shalom_search_agencies/);
    const unknown = (await handleMcpBody(rpc('initialize', { protocolVersion: '2099-01-01' }), ctx())) as any;
    expect(unknown.result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
  });

  it('las notificaciones no se contestan (202) y ping responde vacío', async () => {
    expect(await handleMcpBody({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx())).toBeUndefined();
    expect(await handleMcpBody(rpc('ping', undefined, 'a'), ctx())).toEqual({ jsonrpc: '2.0', id: 'a', result: {} });
  });

  it('un método que no existe o un mensaje mal formado devuelven el error JSON-RPC', async () => {
    expect(((await handleMcpBody(rpc('resources/list'), ctx())) as any).error.code).toBe(-32601);
    expect(((await handleMcpBody({ id: 1, method: 'ping' }, ctx())) as any).error.code).toBe(-32600);
    expect(((await handleMcpBody('hola', ctx())) as any).error.code).toBe(-32600);
  });

  it('un lote responde solo lo que tiene id', async () => {
    const out = (await handleMcpBody([{ jsonrpc: '2.0', method: 'notifications/initialized' }, rpc('ping', undefined, 7)], ctx())) as any[];
    expect(out).toEqual([{ jsonrpc: '2.0', id: 7, result: {} }]);
  });

  it('tools/list: solo las herramientas del servidor, con JSON Schema de objeto y anotaciones', async () => {
    const out = (await handleMcpBody(rpc('tools/list'), ctx())) as any;
    const names = out.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('shalom_track');
    expect(names.every((n: string) => n.startsWith('shalom_'))).toBe(true);
    const track = out.result.tools.find((t: { name: string }) => t.name === 'shalom_track');
    expect(track.inputSchema).toMatchObject({ type: 'object', required: ['orderNumber', 'orderCode'] });
    expect(track.inputSchema.$schema).toBeUndefined();
    expect(track.annotations).toMatchObject({ readOnlyHint: true, title: 'Rastrear guía de Shalom' });
    const create = out.result.tools.find((t: { name: string }) => t.name === 'shalom_create_shipment');
    expect(create.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false });
  });

  it('todas las herramientas tienen nombre único, prefijo de su API y un esquema de objeto', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of MCP_TOOLS) {
      expect(t.name.startsWith(`${t.product}_`)).toBe(true);
      expect(t.name).toMatch(/^[a-z0-9_]{1,64}$/);
      expect(inputSchema(t).type).toBe('object');
    }
    expect(toolsFor(undefined)).toHaveLength(MCP_TOOLS.length);
  });

  it('tools/call valida los argumentos antes de llamar a la API', async () => {
    let called = false;
    const out = (await handleMcpBody(rpc('tools/call', { name: 'shalom_track', arguments: { orderNumber: '123' } }), ctx({ run: async () => ((called = true), { content: [] }) }))) as any;
    expect(called).toBe(false);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toMatch(/orderCode/);
  });

  it('tools/call de una herramienta de otro servidor es un error de parámetros', async () => {
    const out = (await handleMcpBody(rpc('tools/call', { name: 'sunat_ruc', arguments: { ruc: '20100066603' } }), ctx())) as any;
    expect(out.error.code).toBe(-32602);
  });

  it('si la ejecución revienta, el modelo recibe un error de herramienta, no un 500', async () => {
    const out = (await handleMcpBody(
      rpc('tools/call', { name: 'shalom_quote', arguments: { origin: '220', destination: '7' } }),
      ctx({ run: async () => { throw new Error('boom'); } }),
    )) as any;
    expect(out.result).toMatchObject({ isError: true });
  });
});

describe('MCP: cómo se arma cada request REST', () => {
  it('agencias: lat/lng van como near y air como flag', () => {
    const t = tool('shalom_search_agencies');
    const args = t.input.parse({ department: 'AREQUIPA', lat: -16.4, lng: -71.5, air: true, limit: 5 });
    expect(t.request(args as never)).toEqual({
      method: 'GET',
      path: '/v1/shalom/agencies/search',
      query: { q: undefined, department: 'AREQUIPA', province: undefined, district: undefined, near: '-16.4,-71.5', radiusKm: undefined, air: '1', limit: 5 },
    });
    expect(t.input.safeParse({ lat: -16.4 }).success).toBe(false);
  });

  it('Olva: la cotización traduce tipo y entrega a los códigos de Olva', () => {
    const t = tool('olva_quote');
    const call = t.request(t.input.parse({ origin: '150101', destination: '040101', type: 'package', weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 10, delivery: 'home' }) as never);
    expect(call.body).toEqual({ origin: '150101', destination: '040101', shipmentType: 2, weight: 2, length: 30, width: 20, height: 10, deliveryType: 'D' });
  });

  it('Olva: el destino plano se convierte en el de la API', () => {
    const t = tool('olva_create_shipment');
    const person = { documentType: 'dni', document: '12345678', firstNames: 'ANA', lastName: 'PEREZ', phone: '987654321' };
    const args = t.input.parse({
      origin: '43',
      payment: 'pagoefectivo',
      sender: { ...person, email: 'a@b.pe' },
      recipient: person,
      destination: { type: 'store', officeId: '500', ubigeo: '150101' },
      package: { weightKg: 1, lengthCm: 10, widthCm: 10, heightCm: 10, categoryId: 227, declaredValue: 50 },
    });
    expect((t.request(args as never).body as any).destination).toEqual({ type: 'store', officeId: '500' });
  });

  it('SUNAT: la empresa va en x-ruc, la idempotencia en su cabecera y no en el cuerpo', () => {
    const t = tool('sunat_issue_document');
    const call = t.request(t.input.parse({ documento: 'boleta', serie: 'B001', items: [{ descripcion: 'Polo', cantidad: '1', precio_unitario: '50' }], empresa_ruc: '20123456789', idempotency_key: 'pedido-1', cuotas: [] }) as never);
    expect(call.headers).toEqual({ 'x-ruc': '20123456789', 'idempotency-key': 'pedido-1' });
    expect(call.body).toEqual({ documento: 'boleta', serie: 'B001', items: [{ descripcion: 'Polo', cantidad: '1', precio_unitario: '50' }], cuotas: [] });
  });

  it('SUNAT: la baja arma documento_afectado y el RUC no puede salir de la ruta', () => {
    const v = tool('sunat_void_document');
    expect(v.request(v.input.parse({ documento: 'factura', serie: 'F001', numero: 5 }) as never).body).toEqual({ documento_afectado: { documento: 'factura', serie: 'F001', numero: 5 } });
    expect(tool('sunat_ruc').input.safeParse({ ruc: '../companies' }).success).toBe(false);
    const sire = tool('sunat_sire_report');
    expect(sire.request(sire.input.parse({ registro: 'ventas', period: '202611' }) as never).path).toBe('/v1/sunat/rvie');
  });
});

describe('MCP: respuesta de la API → resultado de la herramienta', () => {
  const panel = 'https://apis.example.com';

  it('un 200 va como texto JSON; una lista larga se recorta', () => {
    const ok = toToolResult(tool('shalom_quote'), {}, { status: 200, headers: {}, body: '{"price":10}' }, panel);
    expect(ok).toEqual({ content: [{ type: 'text', text: '{"price":10}' }] });
    const big = toToolResult(tool('shalom_quote'), {}, { status: 200, headers: {}, body: JSON.stringify({ x: 'a'.repeat(MAX_TEXT * 2) }) }, panel);
    expect(big.content[0].text.length).toBeLessThan(MAX_TEXT + 200);
    expect(big.content[0].text).toMatch(/recortada/);
  });

  it('los errores llevan el mensaje, los campos y qué hacer', () => {
    const v = toToolResult(tool('shalom_track'), {}, { status: 400, headers: {}, body: JSON.stringify({ message: 'Los datos enviados no son válidos', errors: [{ path: 'orderNumber', message: 'La guía debe tener entre 6 y 12 dígitos' }] }) }, panel);
    expect(v.isError).toBe(true);
    expect(v.content[0].text).toMatch(/Error 400.*\n.*orderNumber: La guía debe tener/);
    const s = toToolResult(tool('sunat_issue_document'), {}, { status: 422, headers: {}, body: JSON.stringify({ message: 'serie inválida', payload: { serie: ['serie debe tener 4 caracteres'] } }) }, panel);
    expect(s.content[0].text).toMatch(/serie: serie debe tener 4 caracteres/);
    const auth = toToolResult(tool('shalom_track'), {}, { status: 401, headers: {}, body: JSON.stringify({ message: 'Falta la cabecera x-api-key con tu API key.' }) }, panel);
    expect(auth.content[0].text).toContain(`${panel}/dashboard/keys`);
    expect(auth.content[0].text).toContain('?key=');
    const busy = toToolResult(tool('shalom_track'), {}, { status: 503, headers: { 'retry-after': '900' }, body: JSON.stringify({ message: 'Shalom limita', detail: { reason: 'pro_unavailable' } }) }, panel);
    expect(busy.content[0].text).toMatch(/Motivo: pro_unavailable\nReintenta en 900 segundos/);
  });

  it('SUNAT catálogos: con catalogo devuelve solo ese', () => {
    const body = JSON.stringify({ success: true, payload: { unidades_de_medida: [{ codigo: 'NIU' }], detracciones: [] } });
    const r = toToolResult(tool('sunat_catalogs'), { catalogo: 'unidades_de_medida' }, { status: 200, headers: {}, body }, panel);
    expect(JSON.parse(r.content[0].text)).toEqual({ unidades_de_medida: [{ codigo: 'NIU' }] });
  });
});

describe('MCP: utilidades', () => {
  it('ubigeos de Olva: coincidencia por palabras, el distrito exacto primero', () => {
    const rows = [
      { ubigeo_code: '150122', department: 'LIMA', province: 'LIMA', district: 'MIRAFLORES' },
      { ubigeo_code: '040112', department: 'AREQUIPA', province: 'AREQUIPA', district: 'MIRAFLORES' },
      { ubigeo_code: '040101', department: 'AREQUIPA', province: 'AREQUIPA', district: 'AREQUIPA' },
      { ubigeo_code: '040103', department: 'AREQUIPA', province: 'AREQUIPA', district: 'CAYMA' },
    ];
    expect(findUbigeos(rows, 'miraflores lima', 5).map((u) => u.ubigeo)).toEqual(['150122']);
    expect(findUbigeos(rows, 'Arequipa', 2)[0]).toEqual({ ubigeo: '040101', department: 'AREQUIPA', province: 'AREQUIPA', district: 'AREQUIPA' });
    expect(findUbigeos(rows, 'cáyma', 5).map((u) => u.ubigeo)).toEqual(['040103']);
  });

  it('la ruta dice de qué API es el servidor', () => {
    expect(productOfPath('/v1/mcp')).toBeUndefined();
    expect(productOfPath('/v1/shalom/mcp?key=x')).toBe('shalom');
    expect(productOfPath('/v1/sunat/mcp')).toBe('sunat');
  });

  it('la key sale de la cabecera, del Bearer o de ?key=, y nunca queda en los logs', () => {
    expect(mcpApiKey({ headers: { 'x-api-key': 'h' }, query: { key: 'q' } })).toBe('h');
    expect(mcpApiKey({ headers: { authorization: 'Bearer b' } })).toBe('b');
    expect(mcpApiKey({ headers: {}, query: { key: ' q ' } })).toBe('q');
    expect(mcpApiKey({ headers: {}, query: { api_key: 'z' } })).toBe('z');
    expect(mcpApiKey({ headers: {}, query: {} })).toBeNull();
    expect(maskUrlSecrets('/v1/shalom/mcp?key=sk_live_123&x=1')).toBe('/v1/shalom/mcp?key=[redacted]&x=1');
    expect(maskUrlSecrets('/v1/mcp?a=1&api_key=sk')).toBe('/v1/mcp?a=1&api_key=[redacted]');
  });
});
