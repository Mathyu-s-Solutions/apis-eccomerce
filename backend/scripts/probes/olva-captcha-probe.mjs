// Diagnóstico: ¿Olva exige reCAPTCHA Enterprise en las ESCRITURAS del registro
// de envíos, o también responden sin token como los catálogos?
//
// Su front manda X-Recaptcha-Token por acción, pero el servidor hoy no lo exige:
// este probe llega hasta crear el carrito y ponerle origen SIN mandar token y
// Olva responde 200. No paga nada (un carrito sin pagar es efímero, no genera
// envío real). Correr con: node scripts/probes/olva-captcha-probe.mjs
const API = 'https://service-registro-envios-prod.olvacourier.com';
const WEB = 'https://registrodeenvios.olvacourier.com';
// Credenciales públicas del flujo de invitado (vienen en el front de registrodeenvios).
const GUEST = { grant_type: 'client_credentials', client_id: 'app_web_id', client_secret: '123456' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const CAPTCHA_WORDS = ['captcha', 'recaptcha', 're-captcha', 'score'];

const mentionsCaptcha = (body) =>
  CAPTCHA_WORDS.some((w) => (typeof body === 'string' ? body : JSON.stringify(body ?? '')).toLowerCase().includes(w));

async function raw(method, path, body, extra = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'user-agent': UA, accept: 'application/json', origin: WEB, referer: `${WEB}/`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* texto */ }
  return { status: res.status, body: parsed };
}

function verdict(label, res) {
  const cap = res.status >= 400 && mentionsCaptcha(res.body);
  const ok = res.status < 400;
  console.log(`\n${label} -> ${res.status} ${ok ? '✅' : cap ? '❌ PIDE CAPTCHA' : '⚠️ otro error'}`);
  console.log(JSON.stringify(res.body).slice(0, 300));
  return { ok, cap, body: res.body };
}

// 1) Token de invitado SIN captcha.
const tok = verdict('POST /v1/token (sin captcha)', await raw('POST', '/v1/token', GUEST));
const access = tok.body?.access_token;
if (!access) { console.log('\nSin token de acceso, no sigo.'); process.exit(1); }
const auth = { authorization: `Bearer ${access}` };

// 2) Catálogo (lectura), de referencia.
const hqRes = verdict('GET /v1/shipping-records/headquarters (sin captcha)',
  await raw('GET', '/v1/shipping-records/headquarters', undefined, auth));

// 3) ESCRITURA: crear carrito SIN x-recaptcha-token.
const sender = { document_type: 'dni', document_number: '12345678', first_names: 'PRUEBA', last_name: 'DIAGNOSTICO', phone: '999999999', email: 'diagnostico@example.com' };
const cart = verdict('POST /v1/cart (ESCRITURA, sin captcha)',
  await raw('POST', '/v1/cart', { shipment_modality: 'package', person: sender }, auth));

// 4) ESCRITURA: ponerle origen SIN captcha (no compromete nada).
let originRes;
const cartId = cart.body?.session_id;
const hq = hqRes.body?.data?.[0];
if (cart.ok && cartId && hq) {
  originRes = verdict('PUT /v1/cart/{id}/origin (ESCRITURA, sin captcha)',
    await raw('PUT', `/v1/cart/${cartId}/origin`, {
      headquarter_id: hq.headquarter_id, ubigeo_id: hq.ubigeo_id, headquarter_name: hq.headquarter_name,
      address: hq.address, ubigeo: hq.ubigeo_concatenated, name: hq.name, show_insurance_option: hq.show_insurance_option,
    }, auth));
}

console.log('\n================ VEREDICTO ================');
const writes = [['crear carrito', cart], ['origen', originRes]].filter(([, r]) => r);
if (writes.every(([, r]) => r.ok)) {
  console.log(`✅ Olva ACEPTA ${writes.length} escrituras SIN token de captcha (${writes.map(([n]) => n).join(', ')}).`);
  console.log('   => El registro de Olva funciona en modo on-demand, SIN bypass. No se probó el pago final (crea envío real).');
} else if (writes.some(([, r]) => r.cap)) {
  console.log('❌ Alguna escritura EXIGE captcha: ' + writes.filter(([, r]) => r.cap).map(([n]) => n).join(', '));
} else {
  console.log('⚠️ Alguna escritura falló por otra razón (no captcha): ' + writes.filter(([, r]) => !r.ok).map(([n]) => n).join(', '));
}
