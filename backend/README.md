# Mathyu's APIs — Couriers & SUNAT

API propia (gateway) para integrar **Shalom**, **Olva** y **SUNAT** desde los
ecommerce de Mathyu's Solutions, y para venderla como servicio a terceros.

Monolito modular en **NestJS 12 + Fastify 5**, gestionado con **pnpm**.

- Investigación de los upstreams: [docs/investigacion-upstreams.md](docs/investigacion-upstreams.md)
- Arquitectura y roadmap: [docs/arquitectura.md](docs/arquitectura.md)

## Requisitos

- Node.js ≥ 20 (probado en 26)
- pnpm 11

## Puesta en marcha

```bash
pnpm install             # también genera el cliente Prisma (postinstall)
cp .env.example .env     # local: store en memoria + DEV_API_KEY
pnpm start:dev           # desarrollo con watch
```

**Dos archivos de entorno, ambos fuera de git:**

| Archivo | Para qué | Base de datos |
|---|---|---|
| `.env` | correr la app en local | ninguna (store en memoria) o una rama `dev` de Neon |
| `.env.prod` | scripts de administración (`key:*`, `db:*`) | Neon producción |

El `.env` local **nunca** apunta a la base de producción: así una key de prueba
no puede terminar siendo válida en la API pública.

## API keys de clientes (producción)

```bash
pnpm key:create -- --name "Tienda X" --limit 5000   # o --limit unlimited
pnpm key:list                                       # uso del mes por key
pnpm key:revoke -- --prefix sk_live_abcd            # corta el acceso al instante
pnpm db:status                                      # estado de migraciones
```

La key completa se muestra **una sola vez** al crearla. En la BD solo se guarda
su SHA-256 y un prefijo visible: si la BD se filtrara, las keys no quedan expuestas.

**Cuota:** cada endpoint declara su costo con `@Cost(n)`. La unidad se reserva
antes de ejecutar (si no hay saldo → 429 sin llamar al upstream) y se devuelve
si la operación falla: solo se cobran respuestas exitosas. El conteo es atómico
en Postgres (verificado: 10 requests simultáneos contra límite 3 → exactamente 3 pasan).

- API: `http://localhost:3000/v1`
- Swagger: `http://localhost:3000/docs`
- Health (sin auth): `http://localhost:3000/health`

Todas las rutas bajo `/v1` requieren la cabecera `x-api-key`.

## Estado de los módulos

| Módulo | Endpoint | Estado |
|---|---|---|
| Olva | `POST /v1/olva/track`, `/track/batch` (hasta 50, 1 consulta) | ✅ |
| Olva | `GET /v1/olva/agencies`, `/agencies/search`, `/locations/*`, `/locations/ubigeos` | ✅ |
| Olva | `POST /v1/olva/quote` | ✅ (cotización real) |
| Shalom | `GET /v1/shalom/agencies`, `/agencies/search`, `/locations/*` | ✅ (proxy web + descifrado AES) |
| Shalom | `POST /v1/shalom/track/status` (por ose_id) | ✅ con captcha, como `/track` (si no, 501) |
| Shalom | `POST /v1/shalom/track`, `/track/batch` (hasta 20, 1 por guía) | ✅ con `SHALOM_CAPTCHA_PROVIDER=playwright` (si no, 501) |
| Shalom | `POST /v1/shalom/quote` (terrestre o aéreo, recargo a domicilio) | ✅ captcha `tarifa_mostrar`, una vez por ruta cada 6 h |
| Webhooks | `/v1/webhooks`, `/v1/{shalom,olva}/tracking/subscriptions` | ✅ worker cada 30 min (Cloud Scheduler) |
| Demo | `GET /v1/public/{shalom,olva}/agencies?q=` (sin key, 30/min por IP) | ✅ |
| SUNAT | `POST /v1/sunat/documents` (factura, boleta, nota de crédito y débito) | ✅ XML UBL 2.1 firmado, `sendBill`, CDR y PDF |
| SUNAT | `POST /v1/sunat/voided`, `/daily-summary`, `/status`, `GET /documents` | ✅ baja, resumen diario y estado (reintenta los pendientes) |
| SUNAT | `POST /v1/sunat/dispatches` (guía de remitente y de transportista) | ✅ API REST de SUNAT (token, ticket, CDR) |
| SUNAT | `GET/POST/DELETE /v1/sunat/companies` | ✅ empresas emisoras con credenciales cifradas |
| SUNAT | `GET /v1/sunat/ruc/:ruc`, `/dni/:dni`, `/exchange-rate`, `/catalogs` | ✅ padrón reducido (`PADRON_URL`) y BCRP |
| SUNAT | `POST /v1/sunat/cpe/validez` | ✅ consulta integrada oficial (credenciales de API de la empresa) |
| SUNAT | `GET /v1/sunat/rce`, `/rvie` (`?period=AAAAMM`) | ✅ propuestas del SIRE (credenciales de API + usuario SOL); sin probar con una cuenta real |
| SUNAT | `POST /v1/sunat/rce/files` (hasta 50), `GET /v1/sunat/rce/files?period=AAAAMM` | 🧪 XML, CDR y PDF de las compras desde la consulta de comprobantes de SUNAT (no publicada); sin probar con una cuenta real |
| Portal | `/v1/internal/portal/sunat/*` (sin Swagger) | ✅ panel de empresas del portal (`PORTAL_API_SECRET`) |
| SUNAT | `GET /v1/sunat/files/:token/:archivo` (sin key) | ✅ XML firmado, CDR y PDF (A4 y ticket) |
| Auth | `GET /v1/validate` | ✅ valida key y cuota |

Límite por minuto: 1.000 requests por API key (y 3.000 por IP), aparte de la cuota mensual del plan.
Los planes Básico de Shalom y Olva son **ilimitados** (sin cuota mensual): el uso razonable lo
ponen estos límites. En Shalom, lo caro es el captcha, así que `/track`, `/quote` y la suscripción
van a 60 por minuto por key y `/track/batch` a 6.

**Un captcha por rastreo en Shalom:** desde el 19-nov-2026, `rastrea/estados` solo responde la
orden que buscó esa misma sesión ("Busque nuevamente la orden de servicio." si no). Cada rastreo
resuelve el captcha de `rastrea/buscar` (por guía + clave o por `ose_id`) y lee los estados en una
sesión de Shalom que nadie más usa mientras tanto. Esas sesiones se reutilizan hasta que vencen
(120 s): Shalom deja abrir unas 20 por minuto por IP, y cada ruta (`buscar`, `estados`) acepta
unas 20 consultas por minuto por IP: unos 20 rastreos por minuto entre todos los clientes. Pasado
eso, Shalom corta esa IP **60 s** (429 "Too many requests") y cada intento en el corte igual gasta un
captcha. Por eso los rastreos van por turno (`ShalomWebClient.trackSlot`): 3 seguidos y luego uno cada
4 s (`SHALOM_TRACK_PER_MINUTE=15` por instancia; a lo más 18 en un minuto). Un rastreo espera su turno
hasta 20 s y cada guía de `/track/batch` hasta 150 s; si no alcanza, o si Shalom cortó, responde
**503** con `Retry-After` sin llamar a Shalom ni gastar captcha. Tras un 429 esa ruta no se vuelve a
llamar hasta que vence el corte. Las llamadas a Shalom cortan a los 20 s (504). En las suscripciones, un
503 no cuenta como fallo de la guía. El `ose_id` se guarda en
`shalom_guides` (con un hash scrypt de guía + clave; la clave nunca se guarda) y el estado de una
guía (Shalom y Olva) se guarda 60 s en memoria: repetir la consulta dentro del minuto no gasta captcha. Unos días después
de entregada, Shalom deja de mostrar la guía (ni por `ose_id`): si una que ya encontró deja de
aparecer, se marca `gone_at` y por 6 h responde 404 sin preguntarle (sin captcha ni cupo). Una guía
que Shalom nunca encontró (clave mal escrita, o entregada antes de consultarla) queda en
`shalom_missing_guides` (solo el hash) y responde 404 por 2 h; esas marcas se borran al día.
Agencias, ubigeos y ubicaciones se guardan en memoria (6 h y 24 h): los endpoints gratuitos no le pegan a las webs de los couriers en cada request.

### SUNAT: facturación electrónica

El JSON de entrada y la respuesta (`success`, `message`, `payload`) son los de
apisunat.pe, para que migrar sea cambiar la URL y la key (se acepta `x-api-key`
o `Authorization: Bearer`). Lo que hacemos de más: correlativo automático si no
mandas `numero`, `GET /documents` y ticket de 80 mm.

1. **Empresa emisora** (`POST /v1/sunat/companies`): RUC, razón social y dirección
   (con el `ubigeo` se completan departamento, provincia y distrito). Una cuenta
   puede tener varias; con más de una, la request indica cuál con la cabecera `x-ruc`.
2. **Beta primero:** una empresa nueva queda en `ambiente: "beta"` y emite de
   inmediato contra SUNAT beta, con el usuario de pruebas de SUNAT y un
   certificado autofirmado. En beta **no se consume cuota**.
3. **Producción:** se cargan `sol_usuario` + `sol_clave` (usuario secundario SOL)
   y `certificado` (.pfx/.p12 en base64 o PEM) + `certificado_clave`, y se pasa a
   `ambiente: "produccion"`. Las guías, además, usan `api_client_id` y
   `api_client_secret` (credenciales de API de SUNAT). Todo se guarda cifrado con
   `SUNAT_SECRETS_KEY` (AES-256-GCM) y nunca se devuelve.
4. **Emisión:** se calcula (decimales exactos, IGV por ítem), se firma (XMLDSig
   RSA-SHA256) y se guarda como `PENDIENTE` *antes* de enviarlo. La respuesta de
   SUNAT lo deja en `ACEPTADO` o `RECHAZADO` (un rechazado no existe para SUNAT:
   el número se puede volver a usar y no gasta cuota). Si SUNAT no responde,
   queda `PENDIENTE` y el worker lo reintenta (en producción primero pide el CDR
   por si SUNAT ya lo tenía).
   - **Precio con IGV:** cada ítem lleva `valor_unitario` (sin IGV) o, para un
     POS, `precio_unitario` (con IGV): el ítem cuesta exacto precio × cantidad y
     el IGV sale por diferencia (con los dos, manda `valor_unitario`, como en
     apisunat.pe).
   - **`Idempotency-Key`:** con esa cabecera, repetir el mismo pedido (tras un
     corte de red) devuelve el mismo comprobante sin emitir otro ni cobrarlo dos
     veces. Un rechazado libera la clave. La misma clave para otro comprobante da 409.
5. **Anular:** facturas con `/voided` (comunicación de baja), boletas con
   `/daily-summary` (o `/voided`, que las deriva). Al aceptar SUNAT, pasan a `ANULADO`.

**Verificado contra SUNAT:** los 30 ejemplos de la documentación de apisunat.pe y 2 boletas de POS (precio con IGV y clientes varios)
(crédito, detracción, anticipos, exportación, gratuitas, descuentos, retención,
notas…) salen aceptados y sin observaciones en beta, igual que las bajas, los
resúmenes y las 8 variantes de guía. Se repite con `SUNAT_BETA=1 pnpm test`
(`test/sunat-beta.int.spec.ts`; va a la red, por eso no corre en el CI).

**Consulta RUC y DNI:** no se raspa la web de SUNAT (está tras un desafío
anti-bots). Se usa el [padrón reducido](https://www2.sunat.gob.pe/padron_reducido_ruc.zip)
que SUNAT publica cada día: `scripts/padron-build.mjs` lo convierte (18 millones
de RUC, 1,6 GB) en un índice por bloques de ~370 MB y la API lo lee por rangos
desde `PADRON_URL` (`gs://bucket/prefijo` o una carpeta): el directorio de bloques
vive en memoria (~700 KB) y cada consulta trae un bloque de ~10 KB. El padrón no
trae nombre comercial ni actividades económicas, y de las personas naturales
SUNAT no publica el domicilio. El DNI se busca como RUC `10 + DNI + verificador`:
solo aparece quien tiene RUC.

**Tipo de cambio:** el que publica la SBS (dólar y euro), tomado de la API del
BCRP y guardado en `sunat_exchange_rates`. En fines de semana y feriados devuelve
el del último día hábil. Si el BCRP no responde, devuelve lo último guardado (para
hoy, el del día guardado más reciente de los 3 anteriores; el campo `date` dice de
qué día es la cotización).

**Cuota:** los comprobantes de producción cuestan 1 (bajas y resúmenes también);
`/status`, `/documents`, `/catalogs` y `/exchange-rate` son gratis; `/ruc` y
`/dni` van incluidos en los planes de pago y cuestan 1 en el plan gratis.
La descarga de compras (`/rce/files`) cuesta 1 por comprobante que trae archivos,
en todos los planes: se reserva uno por comprobante pedido y se devuelve lo que
quedó en `no_encontrado`, `no_disponible`, `error` o `pendiente`.

**Validez y SIRE:** `/cpe/validez` usa la [consulta integrada](https://cpe.sunat.gob.pe/sites/default/files/inline-files/Manual-de-Consulta-Integrada-de-Comprobante-de-Pago-por-ServicioWEB_v2_0.pdf)
de SUNAT (token `clientesextranet`, `client_credentials`). `/rce` y `/rvie` leen la
propuesta del SIRE por sus endpoints JSON paginados (`.../rce/propuesta/web/propuesta/{periodo}/busqueda`
y `.../rvie/propuesta/web/propuesta/{periodo}/comprobantes`, máximo 100 por página;
422 = sin propuesta) y la guardan 10 minutos para filtrar y paginar. Los nombres
de campo salen de clientes de código abierto que los usan con cuentas reales; no
hay forma de probarlos sin las credenciales de un contribuyente.

**Panel del portal:** el portal no toca las credenciales: llama a
`/v1/internal/portal/sunat/*` con `PORTAL_API_SECRET` y el usuario de la sesión,
y la API cifra todo con `SUNAT_SECRETS_KEY`.

**XML, CDR y PDF de las compras (experimental):** SUNAT no publica un servicio
para bajar los archivos de los comprobantes recibidos (el manual del SIRE solo
tiene propuestas y reportes). `/rce/files` usa el que hay detrás de "Consulta de
comprobantes" del Menú SOL: `GET https://api-cpe.sunat.gob.pe/v1/contribuyente/consultacpe/comprobantes/{ruc}-{tipo}-{serie}-{numero}-2/{archivo}`
(`2` = receptor; archivo `02` XML, que llega en un ZIP a veces con el CDR, `03`
CDR y `01` PDF; las notas usan `F7`, `B7`, `F8`, `B8` según la serie). El token
es el de `clientessol` con `scope=https://api-cpe.sunat.gob.pe` y las credenciales
de API + usuario SOL de la empresa, y solo sirve si SUNAT incluyó
`/v1/contribuyente/consultacpe` en el `aud` de esas credenciales: a unas sí y a
otras no, sin forma publicada de pedirlo (si no, 401/403 y la API responde 422 con
`token_incluye_consulta_de_comprobantes`). Responde 500 al azar en una parte de las
llamadas: se reintenta 3 veces. Va de a 3 comprobantes a la vez, con 100 s por
llamada (lo que no alcanza vuelve `pendiente`) y 4 llamadas por minuto por key.
Solo facturas, boletas y sus notas electrónicas; el PDF es el que genera SUNAT y
no se arma uno propio si falta. Todo esto sale de clientes de código abierto y
proveedores que lo usan: falta probarlo con las credenciales de un contribuyente.

**Lo que no tiene API oficial (y apisunat.pe ofrece igual):** el detalle por ítem
de comprobantes de terceros y los recibos por honorarios recibidos. Solo están en
la web de SOL (habría que automatizar el portal con la clave SOL del cliente):
quedan fuera por ahora. De la "plataforma de confirmación de RHE y FE" SUNAT solo
publica la carga de proveedores habituales.

### Agencias y ubicaciones

- `GET /agencies?q=&department=&province=&district=` filtra por nombre (sin tildes).
- `GET /agencies/search?near=lat,lng&radiusKm=&air=1&limit=` ordena por distancia
  (`distanceKm`); por defecto solo las que reciben envíos. `air` solo lo informa Shalom.
- `GET /locations/departments` → `/departments/{dep}/provinces` → `/provinces/{prov}/districts`:
  `id` es el ubigeo del INEI (2, 4 y 6 dígitos), igual en Shalom y Olva; `15` o `1501` / `01` valen.

### Cotización de Shalom

`POST /v1/shalom/quote {"origin":"220","destination":"7","air":false,"homeDelivery":false}`:
`origin` y `destination` son el `code` de las agencias. Devuelve `minimumCharge` (mínimo por
carga), `packages` (sobre, XXS a L), `leadTime` y `distanceKm`; con `homeDelivery` suma
`homeDelivery` (recargo a domicilio por tamaño, de `tarifa/reparto`, sin captcha). Se valida que
el origen despache y el destino reciba (y acepte aéreo) antes de gastar un captcha.

### Guías de Shalom (Shalom Pro)

Las guías se crean con la cuenta de **Shalom Pro** (pro.shalom.pe) del cliente, como en
su formulario "Envía ya": la guía sale a nombre del titular de la cuenta (remitente) y
se paga en la agencia (`payer: "sender"`) o al recogerla (`payer: "recipient"`).
Necesita BD, `SUNAT_SECRETS_KEY` (cifra la contraseña y la sesión) y el captcha en
`playwright` (el login resuelve un reCAPTCHA en pro.shalom.pe). Solo keys con dueño.

1. `PUT /v1/shalom/pro/account {"email","password"}`: entra en Shalom Pro para probar
   la contraseña y la guarda cifrada (`shalom_pro_accounts`). `GET` la muestra sin la
   contraseña; `DELETE` la borra.
2. `POST /v1/shalom/shipments` (1 consulta): `origin` y `destination` (code de
   `/agencies`), `air`, `package` (`envelope`, `xxs`…`l` o `custom` con `weightKg` o
   medidas), `quantity`, `payer`, `recipient` (`document`, `name`, apellidos salvo RUC,
   `phone`), `declaration` y opcionales `senderPhone`, `securityCode` (si falta se
   genera) y `referralGuides`. Valida la ruta con las agencias de Shalom Pro, pide
   la tarifa y registra la guía. Devuelve `orderNumber` + `orderCode` (ya quedan en el
   caché de guías), `securityCode`, `oseId` y `price`.
   `declaration` es la declaración jurada ("Usted declara enviar"), que Shalom Pro exige
   desde el 4-dic-2026 cuando ni el remitente ni el destinatario tienen RUC (11 dígitos),
   con o sin guías de remisión: `documents`, `clothes`, `appliances`, `shoes`, `parts`,
   `toys`, `cosmetics`, `tools` (`SHALOM_DECLARATIONS` tiene el texto exacto de cada una).
   Si falta y hace falta, 400 antes de registrar nada; con RUC de un lado no se manda.
   `custom` ("Otra medida" en Shalom Pro) es para lo que no entra en las cajas: manda
   `weightKg` y `lengthCm`, `widthCm`, `heightCm`. Shalom Pro las recibe en metros (2
   decimales) y la API en cm: se convierten (`cmToMeters`). Topes de su formulario: cada
   lado hasta 1.5 m y el peso hasta 500 kg.
   `POST /v1/shalom/shipments/quote` (1 consulta) cotiza con los mismos campos de ruta y
   bulto, sin crear la guía: es la tarifa de Shalom Pro (`/envia_ya/tariff/calculate`), la
   única que calcula "otra medida" (POST /quote, la pública, solo da las cajas).
   **Cobro Seguro**: `collectAmount` (soles, hasta 2000, 2 decimales) es lo que el destinatario
   paga por el producto al recoger. Shalom se lo deposita al titular en 48 h hábiles, con 5% de
   comisión. Solo con `quantity: 1`, hasta el Paquete L (no `custom`) y entrega en agencia.
   Va en `servicio_cobranza: 1` y `servicio_cobranza_costo` (el monto, no la comisión). Antes de
   registrar al destinatario se frena si el perfil (`/auth/me` → `collection_management.authorization_status`)
   está en revisión o denegado, y se pregunta a `GET /envia_ya/service_order/validar-servicio-cobranza`,
   como el portal: si no deja, 400 sin registrar nada. La cuenta lo activa una vez en
   pro.shalom.pe/cobroseguro (cuenta BCP o BBVA a nombre del titular; Shalom valida en ~48 h).
   `GET /v1/shalom/pro/account/secure-collection` (o `/pro/accounts/{account}/secure-collection`)
   dice en vivo si la cuenta puede usarlo: `status` y `enabled` + `message` de Shalom.
3. `GET /v1/shalom/shipments/{oseId}/label` y `/ticket`: rótulo y ticket en PDF, solo
   de guías que ese cliente creó con la API (`shalom_pro_shipments`). Los `ose_id` son
   correlativos: así la API no sirve para pedir PDFs de guías ajenas. Se piden con la
   cuenta con la que se creó la guía (`account_ref`) o con la de `?account=` (una de las
   del cliente): sirve para guías creadas reconectando una sola cuenta con otro correo
   antes de cada guía, que quedaron como `default`.

**Varias cuentas (planes Plataforma y Empresarial)**: una plataforma con varios negocios conecta una
cuenta de Shalom Pro por negocio, cada una con el identificador que elige:
`PUT /v1/shalom/pro/accounts/{account}` (y `GET`/`DELETE`; `GET /v1/shalom/pro/accounts`
las lista). En `POST /v1/shalom/shipments` manda `account`; si hay una sola conectada no
hace falta. La de `PUT /v1/shalom/pro/account` es `default`. Con Shalom Plataforma vigente
(S/ 49, o en el Pack Plataforma con Olva, S/ 65) se pueden conectar hasta 20; con bloques de 10
cuentas por S/ 20 al mes (planes `plataforma-30`, `-40` y `-50`: S/ 69, 89 y 109), hasta 50; y con
Empresarial hasta 100 (`PRO_ACCOUNTS_LIMIT`, `PRO_ACCOUNTS_BLOCK`); con los demás planes, 1 (se puede
reconectar con otro correo, pero no agregar otra). Si el plan vence con varias conectadas,
no se crean guías hasta renovarlo o desconectar las que sobran; los PDFs de guías ya
creadas se siguen entregando.

Cada conexión y desconexión queda en `shalom_pro_connections` (desde el 25-nov-2026), sin
credenciales ni datos: solo huellas HMAC (con `SUNAT_SECRETS_KEY`, que no está en la base) del
correo de la cuenta y del documento del remitente. Dicen si dos conexiones son la misma cuenta
sin poder recuperarla, y el admin ve en la ficha del cliente cuántas cuentas distintas conectó:
turnar negocios en una sola cuenta en vez de usar el plan Plataforma se nota ahí. Una cuenta
conectada antes del historial se anota, con su fecha, en su primer cambio.

La sesión (cookies de Laravel Sanctum con "recordarme") se reutiliza, una por cuenta; si
Shalom responde 401 se vuelve a entrar con la contraseña guardada (un captcha) y se
reintenta una vez. Si la cuenta se reconecta en otra instancia, la sesión en memoria se
descarta (se compara la contraseña cifrada guardada) y se toma la de la BD. Para revisar las respuestas con una cuenta real sin crear guías:
`SHALOM_PRO_EMAIL=… SHALOM_PRO_PASSWORD=… node scripts/probes/shalom-pro-probe.mjs`.

### Envíos de Olva (registro web)

Olva no necesita cuenta del cliente: se usa el flujo de invitado de
registrodeenvios.olvacourier.com (token `client_credentials` de 15 min). Cada paso
lleva un **reCAPTCHA Enterprise** con su `action`, resuelto por el mismo Chromium del
captcha de Shalom (`CaptchaModule`, en `src/common/captcha/`) en una página de
registrodeenvios. Necesita BD y `SHALOM_CAPTCHA_PROVIDER=playwright`. Solo keys con dueño.

1. Catálogos (gratis): `GET /v1/olva/shipments/origins` (sedes y formas de pago),
   `GET /v1/olva/shipments/destinations?origin=&type=store|home&payment=store|destination|pagoefectivo`
   (tiendas con `officeId` o distritos a domicilio con `ubigeo`) y `/categories`.
2. `POST /v1/olva/shipments` (1 consulta): `origin`, `payment` (`store`: pagas al dejarlo
   en la tienda, solo en 16 de 23 sedes y no en Lima; `destination`: paga el destinatario;
   `pagoefectivo`: devuelve un código CIP y su enlace para pagar), `sender` (con email), `recipient`,
   `destination` (`store` + `officeId`, o `home` + `ubigeo`, `address`, `reference`) y
   `package` (peso y medidas en cm, `categoryId`, `declaredValue` hasta S/ 500). Hace los
   pasos del registro: carrito → origen → quién paga → paquete (a domicilio se geocodifica
   con Olva) → precio → clave (`pin`, si se recoge en tienda) → pago (tienda, destino o
   CIP). Devuelve `orderNumber` (N° de registro), `tracking` (`{ orderNumber, orderCode }`,
   el "TRACKING 3123602-26" del rótulo: sirve tal cual para `/v1/olva/track` y los
   webhooks; Olva lo muestra en su rastreo cuando recibe el paquete), `cartId`, `total`,
   el `pin` y, con PagoEfectivo, `pagoEfectivo.cip` y `pagoEfectivo.url`.

   Probado en vivo el 2026-11-20 con la identidad de prueba de Olva (DNI 00000000), Lima →
   Tienda Parra (Arequipa), pago en destino: N° de registro 202600808086, tracking
   3123602-26, S/ 12.00 y rótulo en PDF. Con PagoEfectivo todo pasó hasta el pago, que
   respondió 502 «Error del proveedor» (probablemente por el correo de prueba `.example`):
   falta confirmarlo con un correo real.
3. `GET /v1/olva/shipments/{cartId}/label`: rótulo en PDF, solo de envíos que ese cliente
   creó (`olva_shipments`).

Pendiente: pago con tarjeta (Niubiz, pide el formulario de la tarjeta), tamaños estándar
y declaración jurada (valor declarado de más de S/ 500).

### Webhooks y guías vigiladas

1. `PUT /v1/webhooks {"url":"https://…"}`: el webhook es de la cuenta (una key con
   dueño). La primera vez, o con `"rotateSecret": true`, devuelve el secreto `whsec_…`
   completo: no se vuelve a mostrar. Solo https a hosts públicos (se bloquean IPs
   privadas y de metadatos al guardar y al enviar).
2. `POST /v1/{shalom,olva}/tracking/subscriptions {"orderNumber","orderCode"}` (1 consulta):
   valida la guía y la vigila hasta que se entrega o devuelve (máx. 60 días). En Shalom
   se guarda el `ose_id`, **no la clave**, y cada revisión resuelve un captcha. Plan gratis:
   5 guías a la vez por API.
3. El worker (`POST /v1/internal/cron/tick` con `x-cron-secret`, Cloud Scheduler cada
   30 min) revisa cada guía según su estado (30 min a 2 h) y, si cambió, manda
   `tracking.updated` con el seguimiento normalizado (sin datos personales).
4. Reintentos: 1 min, 5 min, 30 min, 2 h y 12 h; después queda `dead`.
   `GET /v1/webhooks/deliveries` muestra el historial y
   `POST /v1/webhooks/deliveries/{id}/redeliver` lo reenvía. `POST /v1/webhooks/test` prueba la URL.
   Si una entrega queda `dead`, al cliente le llega un correo (a lo más uno al día).

Verificar la firma en el receptor (Node):

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
// rawBody: el cuerpo tal como llegó (sin parsear); header: x-mathyu-signature
function verify(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // más de 5 min: reenvío
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

### API keys, planes y cuota

- Cada key es de una API (`shalom`, `olva`, `sunat`) o de todas (`all`). Una key
  de otra API recibe **403**.
- La **cuota es del plan del cliente en cada API**, no de la key: la comparten
  todas sus keys (`subscriptions` = plan y vencimiento, `plan_usage` = consumo del
  mes, contado de forma atómica). Sin plan, o vencido, rige el gratis
  (`FREE_MONTHLY_LIMIT` en `src/auth/plan-quota.ts`, igual que en
  `frontend/src/lib/plans.ts`). `usage_counters` sigue contando por key (informativo).
- Una key **sin dueño** (creada a mano sin `--email`) usa su propio límite.
- `GET /v1/validate` devuelve el plan y el consumo de la API de la key (o de cada
  API en una key de todas).
- Planes a mano: `pnpm plan:list` y `pnpm plan:set -- --email E --product P --plan X --limit N [--months N | --until AAAA-MM-DD | --forever]`
  (o desde el admin del portal, que también asigna packs). Los pagos aprobados en el portal los activan solos.
- **Renovación en día fijo:** un plan vence al final de un día de Lima y cada pago lo
  pasa al mismo día del mes siguiente, aunque se pague tarde (`frontend/src/lib/renewal.ts`).
  Con `--until 2026-10-25` el cliente queda renovando cada 25.
- Test contra Postgres real: `TEST_DATABASE_URL=… pnpm test` (corre
  `test/prisma-store.int.spec.ts`; sin la variable se salta).

### Contrato común de Shalom y Olva

- **Agencias** (`GET /agencies`): `code`, `name`, `department`, `province`,
  `district`, `address`, `ubigeo` (INEI), `latitude`, `longitude`,
  `schedule` (`{ monday: { open: "08:00", close: "20:00" }, … }` o `null`) y
  `receivesShipments` (en Shalom ~60 agencias solo despachan: no sirven como destino).
  Shalom además da `receiveLimit` y `sendLimit` (de `ter_categoria_recibe`/`_envia`):
  `{ label, maxPackage, maxWeightKg, maxVolumeM3 }`, p. ej. "HASTA PAQUETE M" (no reciben
  L ni otra medida) o "HASTA 25 KG / 0.12 M3" (por bulto); `null` si no lo informa.
- **Rastreo** (`POST /track`): `status` normalizado, `delivered`, `deliveredAt`,
  `transitTime` (Shalom: "24 horas"), `destination` (Olva) y `events` del más
  antiguo al más reciente (`status`, `rawStatus`, `location`, `at` en hora de Lima).
  **404** si el courier no tiene la guía (no gasta cuota). En `/olva/track/batch`,
  esas guías salen como `null`, en el mismo orden.
- **`?raw=1`** agrega la respuesta cruda del courier. Va apagado por defecto: la
  lista de Shalom pasa de ~0,35 MB a ~3 MB y en el rastreo trae nombres y
  documentos del remitente y del destinatario.

> **Captcha de Shalom**: el tracking por guía resuelve reCAPTCHA v3 con un
> Chromium headless (Playwright) que carga una página real de shalom.com.pe —
> el token v3 está atado a ese dominio. Para activarlo:
> ```bash
> pnpm exec playwright install chromium   # una vez
> SHALOM_CAPTCHA_PROVIDER=playwright pnpm start
> ```
> Con `none` (por defecto) esos endpoints devuelven 501. Verificado end-to-end:
> `scripts/probes/captcha-probe.mjs`.

## Avisos por correo

El worker (`/v1/internal/cron/tick`, cada 30 min) también manda correos con Resend
desde `avisos@mathyusolutions.com` (`src/modules/notifications/`):

| Correo | Cuándo |
|---|---|
| Cuota al 80% / agotada | El consumo del mes pasa el 80% o el 100% de un plan con límite (el gratis incluido). Si pasa los dos entre dos ticks, va solo el del 100%. No avisa si el plan pagado venció ese mes (ya le llega el aviso de plan vencido del portal). |
| Webhook caído | Una entrega agotó sus reintentos (`dead`). Cada entrega se cuenta una vez; a lo más un correo al día por cliente. |
| Certificado digital de SUNAT | 30 días y 7 días antes de que venza, y cuando vence. |

Cada aviso se anota en `sent_emails` antes de enviarse (dos ticks a la vez no lo
duplican) y se libera si Resend falla, para reintentarlo en el siguiente tick.
Sin `RESEND_API_KEY` no se manda nada. Los avisos de pagos y vencimiento de planes
los manda el portal (ver `frontend/README.md`).

## Registro de requests

Cada request de un cliente a la API queda en `api_requests` 30 días
(`src/common/request-log/`), para el panel de admin: cliente, key (prefijo), API, método,
la ruta con sus parámetros (`/v1/sunat/dni/:dni`, nunca el DNI), status, tiempo, cuota
cobrada y, si falló, el mensaje que recibió el cliente (en una validación, qué campo y por
qué) y el upstream (`shalom`, `olva`…). **Nunca los cuerpos ni la query string**: llevan la
clave de las guías de Shalom y datos de personas.

- Es un hook `onSend` de Fastify (se engancha en `main.ts`): ve también lo que se frena
  antes del controller, como el límite por minuto (429) o una ruta que no existe (404), y
  busca la key para saber de quién es. Sin key o con una inválida no se registra.
- El guard deja la key y la API en la request, `QuotaInterceptor` lo cobrado y
  `AllExceptionsFilter` el error (`logProps`).
- No demora la respuesta: el insert empieza antes de enviarla y no se espera.
- Topes, por la base del plan gratis de Neon (0,5 GB): 60 por minuto y 2.000 al día por
  key, y 5.000 al día por instancia. Una fila son ~300 bytes: el peor caso son ~90 MB; el
  uso normal, cientos de filas al mes. El worker borra lo de más de 30 días.

## Página de estado

El mismo worker prueba, en paralelo con lo demás, la API y cada servicio del que
depende (`src/modules/status/`) y guarda el resultado en `status_checks` (90 días).
El portal muestra esa tabla en `/status` leyéndola directo de Neon, así la página
sigue funcionando aunque la API esté caída.

| Componente | Qué se prueba (sin cuota) |
|---|---|
| `api` | `SELECT 1` en la base; si el chequeo llega, la API y el worker corren. Los huecos entre chequeos cuentan como caída. |
| `shalom-tracking` | El rastreo completo de una guía real, sin cachés: captcha, `rastrea/buscar` y `rastrea/estados` en la misma sesión (un captcha cada 30 min, o ninguno si un cliente rastreó hace poco). La guía es `SHALOM_STATUS_GUIDE` (`numero:clave` u ose_id) o, sin ella, la última que alguien rastreó en 30 días. 45 s por intento (puede abrir Chromium). Solo con captcha configurado. |
| `shalom-web` | Sesión en shalom.com.pe + `agencias/version` (el proxy de agencias y cotización). Sigue en verde aunque el rastreo falle: para eso está `shalom-tracking`. |
| `shalom-pro` | `GET /sanctum/csrf-cookie` de pro.shalom.pe. |
| `olva-tracking` | Una guía que no existe: Olva debe responder 404 (con la apikey vencida sería 403). |
| `olva-web` | Cotización de un sobre Lima → Lima en olvacourier.com. |
| `sunat-cpe`, `sunat-beta` | El WSDL del `billService` de producción y de beta. |
| `sunat-api` | El servidor de tokens de las APIs REST (a un cliente inexistente le responde 400). |
| `sunat-padron` | Un RUC conocido y otro al azar (lee el bucket). Con un padrón de más de 7 días: "con demoras". Solo con `PADRON_URL`. |
| `sunat-exchange` | Lo que recibe un cliente en `/exchange-rate`: la cotización del BCRP o, si no responde (su firewall rechaza a ratos con 403 las IP de Google Cloud), la última guardada; de paso guarda la de hoy. Cae solo si no hay ninguna; con una de más de 5 días, "con demoras". 30 s por intento. |

Cada chequeo tiene 10 s; si falla se reintenta una vez a los 2 s (si responde, queda
"con demoras"), y más de 5 s también es "con demoras". El motivo que se guarda es
público ("HTTP 503", "No respondió en 10 s"): nunca el error crudo. Un componente
nuevo se agrega aquí, en `COMPONENTS` de `frontend/src/lib/status.ts` (mismo id) y en
`NAMES` de `src/modules/status/status-alerts.ts`.
`STATUS_LIVE=1 pnpm test` corre los chequeos contra los servicios reales.

**Alertas al admin** (`status-alerts.ts`): cuando un componente lleva 2 chequeos seguidos
caído (unos 30 min; una falla suelta no avisa), un correo a `ADMIN_EMAILS` (separados por
`;`; sin ella, `EMAIL_REPLY_TO`) con el motivo público y el error interno. Otro cuando
vuelve, con cuánto estuvo caído. Varios caídos a la vez van en un solo correo, y cada
caída se avisa una vez (`sent_emails`). Necesita `RESEND_API_KEY`. Si la API o el worker
se caen, no hay quién avise: eso solo se ve como hueco en `/status`.

## Prueba rápida

```bash
curl -H "x-api-key: dev-local-key" \
  "http://localhost:3000/v1/olva/agencies?province=AREQUIPA"

curl -H "x-api-key: dev-local-key" -H 'content-type: application/json' \
  -d '{"origin":"150101","destination":"040101","shipmentType":1,"weight":0.5}' \
  http://localhost:3000/v1/olva/quote
```

## Despliegue (GCP Cloud Run, capa gratuita)

Cada push a `main` dispara [deploy.yml](.github/workflows/deploy.yml):
CI → migraciones Prisma en Neon → imagen → Cloud Run → smoke test de `/health`.
Los PRs solo corren [ci.yml](.github/workflows/ci.yml).

| Pieza | Configuración |
|---|---|
| Proyecto | `mathyu-apis`, región `southamerica-east1` (misma ciudad que Neon `sa-east-1`) |
| Cloud Run | servicio `mathyu-apis`, 1 vCPU / 1 GiB, facturación por request, 0–2 instancias |
| Imágenes | Artifact Registry `apis`; conserva las 3 últimas y `latest`, borra las de +7 días (~350 MB por imagen, capas compartidas; límite gratis 0,5 GB) |
| Secretos | Secret Manager `database-url`, `direct-database-url`, `cron-secret`, `sunat-secrets-key`, `portal-api-secret` y `resend-api-key` (réplica única) |
| Padrón RUC | bucket `mathyu-apis-padron` (us-east1, capa gratis); [padron-ruc.yml](../.github/workflows/padron-ruc.yml) lo regenera cada día si SUNAT publicó uno nuevo |
| Auth CI→GCP | Workload Identity Federation, sin llaves JSON; solo `refs/heads/main` de este repo |
| Costos | Presupuesto de 1 USD con alertas al 50/90/100 % (avisa, no corta) |

URL: https://mathyu-apis-vzuxpxsama-rj.a.run.app (docs en `/docs`).
Desplegar a mano sin push: *Actions → Deploy → Run workflow*.

Latencias medidas en producción: cotización Olva < 1 s; tracking Shalom con
captcha ~9 s si Chromium arranca en frío y ~2,3 s en caliente.

Las migraciones nuevas (`prisma/migrations/`) las aplica el CD antes de cada
despliegue. En producción **no** se define `DEV_API_KEY`.

> Sin Redis/BullMQ para mantenernos en capa gratis: la caché vive en memoria de
> cada instancia y el estado durable en Postgres. Tareas periódicas futuras
> (refresco de tracking, webhooks) irán por Cloud Scheduler → endpoint interno.

## Scripts

- `pnpm start:dev` — desarrollo con recarga
- `pnpm build` / `pnpm start` — compilar y correr
- `pnpm test` — tests (vitest)
- `pnpm typecheck` — chequeo de tipos
- `pnpm db:migrate` / `pnpm db:status` — migraciones Prisma
- `pnpm key:create|list|revoke` — gestión de API keys
- `node scripts/padron-build.mjs <padron.txt> <salida>` — índice del padrón RUC
- `SUNAT_BETA=1 pnpm test` — además, envíos reales a SUNAT beta
- `STATUS_LIVE=1 pnpm test` — además, los chequeos de la página de estado contra los servicios reales
- `TEST_DATABASE_URL=… pnpm test` — además, tests de integración con Postgres

## Diseño (resumen)

```
Cliente ──x-api-key──> Gateway (auth, cuota, rate-limit, swagger)
                           │
         ┌─────────────────┼──────────────────┐
     OlvaModule        ShalomModule        SunatModule
   (upstream WP +    (proxy web AES +     (UBL 2.1 + firma,
    tracking +        captcha seam)        SOAP y REST de SUNAT,
    cotización)                            padrón RUC por rangos)
```

Cada courier implementa `CourierAdapter` (`src/common/courier/`), lo que permite
extraer un módulo a su propio servicio más adelante sin tocar a los consumidores.

### Pendiente antes de producción

- **Persistencia**: ✅ Postgres (Neon) con Prisma 6, keys hasheadas y cuota atómica.
  Para producción: quitar `DEV_API_KEY` del entorno y rotar la contraseña de Neon
  si la connection string se compartió por canales no seguros.
- **Captcha**: ✅ implementado con Playwright. Pendiente para producción: correrlo
  desde una **IP peruana** (mejor score reCAPTCHA) y vigilar el consumo de RAM.
- **Caché y workers**: Redis + BullMQ para cachear agencias/tarifas y refrescar
  tracking con webhooks.
- **Legal / datos personales**: ver [docs/investigacion-upstreams.md](docs/investigacion-upstreams.md) §4.
