import type { Metadata } from "next";
import PartnersPage from "@/components/partners/PartnersPage";
import { copy } from "@/components/partners/content";

const BASE = "https://apis.mathyusolutions.com";

// The root layout sets <html lang="es-PE">. This page is short and has no EN
// layout yet; if you add app/en/layout.tsx with lang="en", move it there.
export const metadata: Metadata = {
  title: { absolute: copy.en.meta.title },
  description: copy.en.meta.description,
  alternates: {
    canonical: `${BASE}/en/partners`,
    languages: { "es-PE": `${BASE}/partners`, en: `${BASE}/en/partners`, "x-default": `${BASE}/partners` },
  },
  openGraph: { title: copy.en.meta.title, description: copy.en.meta.description, url: `${BASE}/en/partners`, locale: "en_US", type: "website" },
};

export default function Page() {
  return (
    <div lang="en">
      <PartnersPage locale="en" />
    </div>
  );
}
