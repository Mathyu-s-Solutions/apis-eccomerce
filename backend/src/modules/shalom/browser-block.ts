import type { BrowserContext, Page } from 'patchright';

/**
 * Lo que los navegadores hacia Shalom (rastreo y login de Shalom Pro) no necesitan: no se baja, para
 * ahorrar ancho de banda del proxy (se paga por GB) y tiempo en IPs residenciales lentas. Va por CDP
 * (Network.setBlockedURLs) y NO con context.route: route desactiva la caché HTTP de Chromium y cada
 * búsqueda volvía a bajar ~2.1 MB de JS (con caché: ~55 KB). El reCAPTCHA no entra en ningún patrón.
 * Medido el 3-dic-2026: login de rastreo 4.9 → 1.8 MB.
 */
export const BLOCKED_URLS = [
  // Imágenes, fuentes y media.
  '*.png*', '*.jpg*', '*.jpeg*', '*.gif*', '*.webp*', '*.svg*', '*.ico*', '*.woff*', '*.ttf*', '*.otf*', '*.mp4*', '*.webm*',
  // Analítica y chat.
  '*googletagmanager.com*', '*google-analytics.com*', '*doubleclick.net*', '*metricool.com*', '*botmaker.com*',
  // La lista de agencias (2.7 MB) que shalom.com.pe pide al cargar; el login y el rastreo no la usan.
  '*/api/v1/web/agencias/listar*',
  // SDKs de pago que shalom.com.pe carga en todas las páginas: Izipay no se cachea y eran 24 de los 54 KB
  // de cada búsqueda (medido el 7-dic-2026); Openpay, 31 KB en frío.
  '*izipay.pe*', '*openpay.pe*',
];

/** Bloquea BLOCKED_URLS en la página. `false` si CDP falló (se sigue igual, solo gasta más). */
export async function blockUnneeded(context: BrowserContext, page: Page): Promise<boolean> {
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs', { urls: BLOCKED_URLS });
    return true;
  } catch {
    return false;
  }
}
