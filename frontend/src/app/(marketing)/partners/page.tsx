import type { Metadata } from "next";
import PartnersPage from "@/components/partners/PartnersPage";
import { copy } from "@/components/partners/content";

const BASE = "https://apis.mathyusolutions.com";

export const metadata: Metadata = {
  title: { absolute: copy.es.meta.title },
  description: copy.es.meta.description,
  alternates: {
    canonical: `${BASE}/partners`,
    languages: { "es-PE": `${BASE}/partners`, en: `${BASE}/en/partners`, "x-default": `${BASE}/partners` },
  },
  openGraph: { title: copy.es.meta.title, description: copy.es.meta.description, url: `${BASE}/partners`, locale: "es_PE", type: "website" },
};

export default function Page() {
  return <PartnersPage locale="es" />;
}
