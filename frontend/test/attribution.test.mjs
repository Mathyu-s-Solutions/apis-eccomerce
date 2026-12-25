// node --test (Node >= 22.6 con --experimental-strip-types, o tras compilar)
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromSearch, sanitize, parseCookieValue, serializeCookieValue } from "../src/lib/attribution.ts";

const NOW = new Date("2026-12-24T12:00:00Z");

test("lee las UTM del botón hero de la landing SUNAT 2027", () => {
  const a = fromSearch("?utm_source=mathyusolutions&utm_medium=landing&utm_campaign=sunat-2027&utm_content=hero", {
    path: "/register",
    referrer: "https://mathyusolutions.com/es/facturacion-electronica-sunat-2027/?x=1",
    now: NOW,
  });
  assert.deepEqual(a, {
    utm_source: "mathyusolutions",
    utm_medium: "landing",
    utm_campaign: "sunat-2027",
    utm_content: "hero",
    landing_path: "/register",
    referrer_host: "mathyusolutions.com",
    captured_at: NOW.toISOString(),
  });
});

test("sin UTM devuelve null (no pisa lo guardado)", () => {
  assert.equal(fromSearch("?next=/dashboard"), null);
});

test("normaliza mayúsculas/espacios y descarta basura", () => {
  const a = fromSearch("?utm_campaign=SUNAT 2027&utm_source=<script>", { now: NOW });
  assert.equal(a.utm_campaign, "sunat-2027");
  assert.equal(a.utm_source, undefined);
});

test("ida y vuelta por la cookie", () => {
  const a = fromSearch("?utm_campaign=sunat-2027&utm_content=closing", { path: "/sunat-2027", now: NOW });
  assert.deepEqual(parseCookieValue(serializeCookieValue(a)), a);
});

test("cookie manipulada o rota: se limpia o se ignora", () => {
  assert.equal(parseCookieValue("%7Bnot-json"), null);
  assert.equal(parseCookieValue(undefined), null);
  const s = sanitize({ utm_campaign: "sunat-2027", email: "x@y.pe", landing_path: "javascript:alert(1)" });
  assert.deepEqual(s, { utm_campaign: "sunat-2027" });
});
