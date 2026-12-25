import { getSiteById, type SiteId } from './brands';

/**
 * Panel central (cuenta, keys y pagos de todas las APIs). Con dominios propios,
 * NEXT_PUBLIC_PANEL_URL (https://apis.mathyusolutions.com): las landings de cada API
 * mandan ahí y proxy.ts redirige el panel de los otros dominios. Sin él (preview
 * en un solo dominio), todo es relativo.
 */
export const PANEL_URL = (process.env.NEXT_PUBLIC_PANEL_URL ?? '').replace(/\/+$/, '');

export function panelHref(path: string): string {
  return `${PANEL_URL}${path}`;
}

/** Ruta del panel para pagar un plan de una API (o un pack); con `annual`, el plan anual ya elegido. */
export function billingPath(choice: { product: string; plan: string } | { bundle: string }, annual = false): string {
  const qs = 'bundle' in choice ? `bundle=${choice.bundle}` : `product=${choice.product}&plan=${choice.plan}`;
  return `/dashboard/billing?${qs}${annual ? '&ciclo=anual' : ''}`;
}

/** Pagar un plan de una API (o un pack) desde cualquier landing. */
export function billingHref(choice: { product: string; plan: string } | { bundle: string }): string {
  return panelHref(billingPath(choice));
}

/**
 * Landing de un sitio. Con dominios propios, su dominio; sin ellos, /sitio/<id>,
 * que elige el sitio con la misma cookie que el switcher de preview.
 */
export function siteHref(id: SiteId, path = '/'): string {
  if (PANEL_URL) return `https://${getSiteById(id).hosts[0]}${path}`;
  return path === '/' ? `/sitio/${id}` : `/sitio/${id}?next=${encodeURIComponent(path)}`;
}
