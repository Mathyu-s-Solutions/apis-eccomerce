# Arquitectura

Monolito modular NestJS. Un solo proceso y un solo deploy para el MVP; fronteras
limpias para poder extraer módulos a servicios propios cuando el volumen lo pida.

## Capas

```
src/
  main.ts                  arranque Fastify, helmet, swagger, filtro global
  app.module.ts            compone todo
  config/                  validación de entorno (zod) + config tipada global
  common/
    http/                  HttpClientService: fetch + timeout + reintentos
    zod/                   ZodValidationPipe
    filters/               AllExceptionsFilter (JSON de error uniforme)
    errors/                UpstreamError (502/504)
    courier/               CourierAdapter + modelo de estados normalizado
  auth/                    API keys (hash SHA-256), cuota (@Cost), guard, /validate
                           stores: memoria (sin BD) | Prisma (con DATABASE_URL)
  prisma/                  PrismaService (conecta solo si hay DATABASE_URL)
  health/                  liveness/readiness (sin auth)
  modules/
    olva/                  controller → service → upstream → mapper
    shalom/                + shalom-web.client (sesión/AES) + captcha seam
    sunat/                 stub documentado
```

## Decisiones

- **Monolito modular, no microservicios**: menos infra y operación para un
  equipo chico. El trabajo es I/O-bound (esperar a los upstreams), que Node
  maneja en un proceso. Lo único que escala distinto —captcha con navegadores y
  los workers de polling— se piensa como proceso aparte desde el diseño.
- **Adaptador por courier detrás de `CourierAdapter`**: frontera estable; migrar
  a servicio propio es mover el módulo, no reescribir consumidores.
- **Auth y cuota transversales**: una sola vez en `auth/`, reutilizadas por todos
  los módulos. `@Cost(n)` marca cuántas unidades consume cada endpoint.
- **Errores**: `UpstreamError` separa fallos del proveedor (502/504) de errores
  nuestros; `AllExceptionsFilter` da una forma JSON única.
- **Validación con Zod**: un `ZodValidationPipe` evita peer-deps inmaduros y
  reúsa los esquemas en tests.

## Bot de WhatsApp (`modules/whatsapp`)

Bot con IA para las tiendas de los clientes, sobre la Cloud API de WhatsApp en
coexistencia con la app WhatsApp Business (el negocio sigue respondiendo desde su
teléfono). Un solo webhook para todos los números (`/v1/whatsapp/webhook`, firmado
por Meta con la clave de la app).

- **Cada tienda expone un conector** (su propia API) con las herramientas del bot:
  `GET {url}/tools` y `POST {url}/tools/{nombre}`. El bot no conoce la base de la
  tienda; la tienda no conoce a la IA.
- **IA por cliente**: Anthropic, OpenAI o Google detrás de `LlmProvider` (hoy Anthropic,
  por la API de Mensajes, y OpenAI, por la de Responses con `store: false`). Modelo,
  esfuerzo y llave propia son por número; sin llave propia se usa la de la plataforma
  (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`). Por defecto, OpenAI con `gpt-5.6-luna` (probado
  en una venta completa por chat: correcto y el más barato, ~US$ 0,003 por conversación).
- **Se responde dentro del request** del webhook (con `--cpu-throttling` no hay CPU
  después). Los reintentos de Meta se reconocen por el id del mensaje.
- **Chats en memoria, escritos con `DeferredWrites`**: un mensaje cada pocos minutos
  no despierta Neon. Se guardan los últimos 40 mensajes y se borran a los 30 días.
- **Derivación**: si alguien del negocio responde desde su app, o la IA usa
  `derivar_a_humano`, el bot se calla en ese chat por `WHATSAPP_HANDOFF_MINUTES`.
- **Imágenes** (17/12/2026): la IA ve las fotos que manda el cliente desde su última
  respuesta (se descargan de Meta, hasta 3 MB y 3 por respuesta) y las nombra por su
  referencia (`foto_1a2b3c4d`, se guarda con el mensaje). Así reconoce una prenda de una
  captura de TikTok o Instagram, o revisa una captura de pago. Si pone la referencia en la
  entrada de una herramienta, la tienda recibe `{ mime_type, base64 }` (la captura del pago).
- **Fotos al cliente**: `enviar_fotos` manda por URL (Meta la descarga) solo fotos que
  devolvió una herramienta de la tienda en esa misma respuesta, hasta 4, y antes comprueba
  que sean JPEG o PNG (WhatsApp no acepta otra cosa y falla sin avisar). `ver_fotos` le
  muestra a la IA fotos del catálogo (descargadas aquí) para compararlas con la del cliente.
  Cada foto es un mensaje que Meta cobra.
- Números y secretos (token de Meta, llave del conector y de la IA) cifrados con
  `SecretBox`; se dan de alta por `internal/portal/whatsapp/accounts`.

## Cuándo partir un módulo a su propio servicio

Sólo cuando se cumpla algo concreto, no por estética:

1. Ese upstream mueve un volumen que compite por recursos con los demás.
2. Necesita un ciclo de release independiente (p. ej. SUNAT cambia por normativa).
3. Tiene requisitos distintos de seguridad/cumplimiento (el certificado digital
   de SUNAT conviene aislarlo).

## SUNAT: nota de stack

La emisión de comprobantes (UBL 2.1 + firma XMLDSig + SOAP) es más madura en PHP
(**Greenter**). Dos caminos: (a) todo Node asumiendo la firma UBL a mano, o (b)
un microservicio PHP/Greenter sólo para SUNAT. Es la única excepción donde un
servicio aparte se justifica desde el inicio, por madurez de ecosistema.

## Roadmap sugerido

1. **Olva** (hecho): tracking, agencias, cotización. Sin captcha.
2. **Shalom** (hecho): agencias, estados por ose_id y rastreo por guía (con captcha).
3. **Servicio de captcha** (hecho): `PlaywrightCaptchaProvider` con pool de páginas
   sobre shalom.com.pe. Pendiente: IP peruana para mejor score; evaluar extraerlo
   a proceso aparte si la RAM lo pide.
4. **Persistencia y cuota atómica** (hecho): Postgres (Neon) con Prisma 6. Keys
   guardadas como SHA-256; cuota con `UPDATE ... WHERE used + n <= limit RETURNING`
   (atómica entre instancias); reserva antes del handler y reembolso si falla.
   Prisma 6 y no 7: la v7 exige driver adapters + `prisma.config.ts` y aún se está
   asentando; migrar cuando madure. Migraciones como SQL versionado aplicadas con
   `migrate deploy` (sin shadow DB, que en Neon da fricción).
5. **Despliegue** (hecho): Cloud Run en `southamerica-east1` con CI/CD de GitHub
   Actions (ver README → Despliegue). Verificado en producción, incluido el
   captcha de Shalom con Chromium dentro de Cloud Run desde IPs de São Paulo.
6. **Caché + tareas periódicas, sin Redis** (capa gratis): ← siguiente
   - Caché de agencias/ubigeos en memoria por instancia con TTL (Shalom expone
     `agencias/version` para invalidar).
   - Suscripciones de tracking y entregas de webhooks como tablas en Postgres.
   - Cloud Scheduler (3 jobs gratis por cuenta de facturación) → endpoint interno
     autenticado con OIDC que refresca guías activas y dispara webhooks. Cada
     ejecución despierta Neon, que en el plan gratis sigue encendido 5 min después:
     con el job cada 10 min la base pasaba encendida ~60% del tiempo (~100 CU-h al mes,
     todo el plan gratis; alerta del 80% el 2026-11-25). Desde entonces corre cada
     30 min, a la :00 y :30 (coincide con el job de un cliente que consulta a esa hora:
     la base despierta una vez para los dos), y el compute de Neon va fijo en 0,25 CU.
7. **SUNAT**: padrón RUC primero, luego emisión en beta.
8. **Registro de envíos** (hecho; Olva probado en vivo con pago en destino, Shalom Pro en
   uso por clientes desde el 2026-11-20): Shalom Pro, con la cuenta de
   pro.shalom.pe de cada cliente cifrada (`POST /v1/shalom/shipments`; con los planes
   Plataforma y Empresarial, varias cuentas por cliente, una por negocio), y Olva, con el
   registro web de invitado y reCAPTCHA Enterprise (`POST /v1/olva/shipments`). Ver
   README → Guías de Shalom y Envíos de Olva. Pendiente en Olva: pago con tarjeta (Niubiz).
