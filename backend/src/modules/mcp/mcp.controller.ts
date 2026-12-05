import { Body, Controller, Delete, Get, Inject, Logger, Post, Req, Res } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ApiExcludeController } from '@nestjs/swagger';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { extractApiKey } from '../../auth/api-key.guard';
import { PRODUCTS, type Product } from '../../auth/product.decorator';
import { Public } from '../../auth/public.decorator';
import { CONFIG_TOKEN, type AppConfig } from '../../config/configuration';
import { handleMcpBody, serverInfo, toToolResult, type ToolCallResult } from './mcp.protocol';
import { type McpTool, type RestCall, toolsFor } from './mcp.tools';

/** /v1/mcp (todas las APIs) y /v1/{shalom,olva,sunat}/mcp. */
const PATHS = ['mcp', ...PRODUCTS.map((p) => `${p}/mcp`)];

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** La API del servidor según la ruta; sin ella, el de todas. */
export function productOfPath(url: string): Product | undefined {
  const m = /^\/v1\/(shalom|olva|sunat)\/mcp(?:[/?]|$)/.exec(url);
  return m ? (m[1] as Product) : undefined;
}

/**
 * La API key del cliente MCP: la cabecera x-api-key, Authorization: Bearer o, para los
 * clientes que solo dejan poner una URL (los conectores de ChatGPT y de Claude), ?key=.
 */
export function mcpApiKey(req: { headers: Record<string, string | string[] | undefined>; query?: unknown }): string | null {
  const fromHeader = extractApiKey(req.headers);
  if (fromHeader) return fromHeader;
  const q = (req.query ?? {}) as Record<string, unknown>;
  const raw = q.key ?? q.api_key;
  const key = typeof raw === 'string' ? raw.trim() : '';
  return key && key.length <= 200 ? key : null;
}

function withQuery(path: string, query: RestCall['query']): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * Servidor MCP remoto (Streamable HTTP, sin estado). Es público para que cualquier cliente
 * (o un directorio de servidores MCP) pueda conectarse y listar las herramientas; la API key
 * se exige al usar una, porque cada herramienta llama por dentro (fastify.inject) a su
 * endpoint REST con la key del cliente: el guard, la cuota, el límite por minuto y el
 * registro de requests son los de siempre.
 */
@ApiExcludeController()
@Public()
@Controller()
export class McpController {
  private readonly logger = new Logger('MCP');

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    @Inject(CONFIG_TOKEN) private readonly config: AppConfig,
  ) {}

  @Post(PATHS)
  async post(@Req() req: FastifyRequest, @Res() reply: FastifyReply, @Body() body: unknown): Promise<void> {
    const product = productOfPath(req.url);
    const out = await handleMcpBody(body, {
      server: serverInfo(product),
      tools: toolsFor(product),
      run: (tool, args) => this.run(req, tool, args),
      onError: (err, tool) => this.logger.error(`${tool.name} falló: ${err instanceof Error ? err.stack : String(err)}`),
    });
    if (out === undefined) {
      await reply.status(202).send();
      return;
    }
    await reply.status(200).header('cache-control', 'no-store').send(out);
  }

  /** Sin stream SSE ni sesiones: la especificación pide 405 para GET y DELETE. */
  @Get(PATHS)
  getNotAllowed(@Req() req: FastifyRequest, @Res() reply: FastifyReply): void {
    this.notAllowed(req, reply);
  }

  @Delete(PATHS)
  deleteNotAllowed(@Req() req: FastifyRequest, @Res() reply: FastifyReply): void {
    this.notAllowed(req, reply);
  }

  private notAllowed(req: FastifyRequest, reply: FastifyReply): void {
    const info = serverInfo(productOfPath(req.url));
    void reply
      .status(405)
      .header('allow', 'POST')
      .send({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32000,
          message: `Este es el servidor MCP "${info.title}" (Streamable HTTP, solo POST). Agrégalo a Claude, ChatGPT, Codex o Cursor con esta URL. Guía: ${info.websiteUrl}`,
        },
      });
  }

  private async run(req: FastifyRequest, tool: McpTool, args: unknown): Promise<ToolCallResult> {
    const call = tool.request(args as never);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': `${first(req.headers['user-agent']) ?? 'mcp-client'} (mcp:${tool.name})`.slice(0, 300),
    };
    const key = mcpApiKey(req);
    if (key) headers['x-api-key'] = key;
    // El límite por IP sigue siendo el del cliente, no el de la propia instancia.
    if (req.ip) headers['x-forwarded-for'] = req.ip;
    const ruc = first(req.headers['x-ruc']);
    if (ruc) headers['x-ruc'] = ruc;
    for (const [k, v] of Object.entries(call.headers ?? {})) if (v) headers[k] = v;

    const fastify = this.adapterHost.httpAdapter.getInstance<FastifyInstance>();
    const started = Date.now();
    const res = await fastify.inject({
      method: call.method,
      url: withQuery(call.path, call.query),
      headers,
      ...(call.body !== undefined ? { payload: JSON.stringify(call.body) } : {}),
    });
    this.logger.log(`${tool.name} -> ${res.statusCode} (${Date.now() - started} ms)`);
    return toToolResult(tool, args, { status: res.statusCode, headers: res.headers, body: res.body }, this.config.email.panelUrl);
  }
}
