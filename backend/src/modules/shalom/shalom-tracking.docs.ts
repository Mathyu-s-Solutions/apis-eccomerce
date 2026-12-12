/**
 * Lo que dice la documentación (Swagger) del rastreo de Shalom desde que pide iniciar sesión (30-nov-2026).
 * Lo mismo está en la documentación pública (frontend/src/lib/brands.ts, Shalom → Rastreo).
 */
export const SHALOM_TRACKING_FALLBACK_DOC =
  'Desde el 30-nov-2026 Shalom pide iniciar sesión para rastrear y la API lo hace por su lado: ' +
  'rastreas cualquier guía con su número y clave, aunque no la hayas creado con la API, y la respuesta trae cada movimiento con su fecha y hora. ' +
  'Las guías que creaste con POST /v1/shalom/shipments se consultan primero con la cuenta de Shalom Pro que las creó: ' +
  'esa respuesta trae `source: "shalom-pro"` y solo la etapa actual (registrada, en origen, en tránsito, en destino, en reparto o entregada), ' +
  'sin el detalle de cada movimiento. Por `ose_id` (POST /v1/shalom/track/status) se rastrean las guías que creaste con la API; las demás, por número y clave.';

export const SHALOM_TRACKING_503_DOC =
  'Shalom no deja rastrear la guía ahora. Trae el header `Retry-After` y `detail.reason`: ' +
  '`not_created_with_api` (Shalom rechazó la consulta en este momento y la guía no se creó con POST /v1/shalom/shipments desde tu cuenta: reintenta después de `Retry-After`), ' +
  '`pro_account_disconnected` (se creó con una cuenta de Shalom Pro que ya no está conectada: vuelve a conectarla; con el plan Plataforma, como una cuenta más con PUT /v1/shalom/pro/accounts/{account}), ' +
  '`pro_guide_not_listed` (la cuenta que la creó no la muestra entre sus envíos: pudo anularse) o ' +
  '`pro_unavailable` (no se pudo consultar esa cuenta de Shalom Pro). Sin `detail.reason`: Shalom está limitando las consultas; reintenta después de `Retry-After`. Un 503 no gasta cuota.';
