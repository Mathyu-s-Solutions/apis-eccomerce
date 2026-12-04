import type { MetadataRoute } from 'next';
import { requestOrigin } from '@/lib/seo';

// Cada dominio publica su propio robots.txt y sitemap.
//
// ?_rsc= son los payloads de React Server Components que pide <Link> al precargar: el HTML
// ya trae la página completa, así que Google no los necesita para renderizar. Sin bloquearlos
// eran el 65 % de su rastreo (Search Console, nov-2026) y cambian de URL en cada deploy, y
// Google gastaba ahí lo que no gastaba en descubrir páginas nuevas.
export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = await requestOrigin();
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/dashboard', '/admin', '/api/', '/sitio/', '/*?_rsc=', '/*&_rsc='] },
    sitemap: `${origin}/sitemap.xml`,
  };
}
