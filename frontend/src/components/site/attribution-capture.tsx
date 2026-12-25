"use client";

// Montado una vez en app/layout.tsx (dentro de <body>).
// Captura las UTM en cualquier página de apis.mathyusolutions.com (landing, /sunat-2027, /register...)
// y las guarda en sessionStorage + cookie de primera parte, para que sobrevivan si el usuario
// navega (o vuelve otro día, hasta 30 días) antes de crear la cuenta.
// Regla: la última visita CON UTM gana; una visita sin UTM no borra lo guardado.

import { useEffect } from "react";
import { ATTR_COOKIE, ATTR_MAX_AGE_SECONDS, ATTR_STORAGE_KEY, fromSearch, serializeCookieValue } from "@/lib/attribution";

export default function AttributionCapture() {
  useEffect(() => {
    const attr = fromSearch(window.location.search, {
      path: window.location.pathname,
      referrer: document.referrer || undefined,
    });
    if (!attr) return;
    const value = serializeCookieValue(attr);
    try {
      sessionStorage.setItem(ATTR_STORAGE_KEY, value);
    } catch {
      /* modo privado / storage bloqueado */
    }
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${ATTR_COOKIE}=${value}; Path=/; Max-Age=${ATTR_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
  }, []);
  return null;
}
