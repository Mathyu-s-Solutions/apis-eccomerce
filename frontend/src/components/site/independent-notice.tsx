import { Info } from 'lucide-react';
import type { Site } from '@/lib/brands';

/**
 * Aviso arriba de las páginas públicas: no somos el courier ni la SUNAT, y para quién es el
 * servicio. Hay gente que llega desde Google a una agencia o al tipo de cambio y cree que
 * está en la web oficial; el footer ya lo dice, pero casi nadie llega hasta ahí.
 */
const NOTICE: Record<Site['id'], { title: string; text: string; help?: string }> = {
  shalom: {
    title: 'No somos Shalom.',
    text: "Shalom API es un servicio independiente de Mathyu's Solutions para tiendas online y personas que quieren automatizar con IA el manejo de sus envíos por Shalom.",
    help: 'Si necesitas enviar, recoger o reclamar un paquete, comunícate directamente con Shalom.',
  },
  olva: {
    title: 'No somos Olva Courier.',
    text: "Olva API es un servicio independiente de Mathyu's Solutions para tiendas online y personas que quieren automatizar con IA el manejo de sus envíos por Olva.",
    help: 'Si necesitas enviar, recoger o reclamar un paquete, comunícate directamente con Olva Courier.',
  },
  sunat: {
    title: 'No somos la SUNAT.',
    text: "SUNAT API es un servicio independiente de Mathyu's Solutions para tiendas online y personas que quieren automatizar con IA su facturación electrónica y sus consultas a la SUNAT.",
  },
  hub: {
    title: 'No somos Shalom, Olva ni la SUNAT.',
    text: "Mathyu's APIs es un servicio independiente de Mathyu's Solutions para tiendas online y personas que quieren automatizar con IA el manejo de sus couriers y de la SUNAT.",
  },
};

export function IndependentNotice({ site }: { site: Site }) {
  const n = NOTICE[site.id];
  return (
    <aside aria-label="Aviso" className="border-b border-[var(--border)] bg-[var(--accent-soft)]">
      <div className="mx-auto flex max-w-6xl gap-3 px-4 py-3 text-[15px] leading-relaxed text-[var(--foreground)]">
        <Info size={20} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden />
        <p>
          <strong>{n.title}</strong> {n.text}
          {n.help && <> {n.help}</>}
        </p>
      </div>
    </aside>
  );
}
