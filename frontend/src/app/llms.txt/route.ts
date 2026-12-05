import { getSite } from '@/lib/brand-server';
import { API_URL, BRAND_IDS, BRANDS, HUB, type Brand } from '@/lib/brands';
import { MCP_TOOLS, mcpSeo, mcpUrl } from '@/lib/mcp';
import { requestOrigin } from '@/lib/seo';

/**
 * /llms.txt (llmstxt.org): el resumen del sitio para asistentes de IA, con la API, el
 * servidor MCP y sus herramientas. Cada dominio publica el suyo.
 */
function brandSection(brand: Brand, origin: string): string[] {
  return [
    `## ${brand.name}`,
    '',
    `${brand.heroSubtitle} Servicio independiente de Mathyu's Solutions, no afiliado a ${brand.owner}.`,
    '',
    `- [Documentación de ${brand.name}](${origin}/docs): API REST en ${API_URL}${brand.apiPrefix}, autenticación con la cabecera x-api-key.`,
    `- [${brand.product} MCP](${origin}/mcp): ${mcpSeo(brand.id).description}`,
    `- [Precios](${origin}/pricing): plan de prueba gratis; pagos con Yape o Plin.`,
    '',
    `Servidor MCP (Streamable HTTP): ${mcpUrl(brand.id)} — API key en x-api-key, Authorization: Bearer o ?key=. Herramientas:`,
    ...MCP_TOOLS[brand.id].map((t) => `- ${t.name}: ${t.title}. ${t.description}`),
  ];
}

export async function GET(): Promise<Response> {
  const [site, origin] = await Promise.all([getSite(), requestOrigin()]);
  const lines =
    site.id === 'hub'
      ? [
          `# ${HUB.name}`,
          '',
          `> ${HUB.heroSubtitle}`,
          '',
          `APIs y servidores MCP para ecommerce en Perú: Shalom, Olva Courier y SUNAT. Conéctalas con ChatGPT, Claude o Codex: ${origin}/mcp (servidor de todas las APIs: ${mcpUrl('hub')}).`,
          '',
          ...BRAND_IDS.flatMap((id) => [...brandSection(BRANDS[id], `https://${BRANDS[id].hosts[0]}`), '']),
        ]
      : [`# ${site.name}`, '', `> ${site.seo?.description ?? site.heroSubtitle}`, '', ...brandSection(site, origin)];
  return new Response(`${lines.join('\n').trim()}\n`, {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}
