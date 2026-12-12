---
title: "Rastrear envío Shalom API: guía para tu tienda online"
description: "Rastrear envío Shalom API: consulta una guía por número y clave, muestra su estado en tu tienda y procesa hasta 20 guías por lote."
site: "shalom"
date: "2026-12-07"
updated: "2026-12-12"
keywords: ["rastrear envío Shalom API","consultar guía Shalom por número y clave","integrar rastreo Shalom en ecommerce","rastrear varias guías Shalom","estados de envío Shalom"]
draft: false
---

Para rastrear un envío Shalom desde tu tienda, consulta la API con el número de guía y la clave que corresponda. Puedes mostrar el estado normalizado al comprador y consultar hasta 20 guías por lote, una consulta por cada guía. Si creaste la guía con la API, también puedes consultar su estado por el identificador interno.

## Qué necesitas para consultar una guía

La tienda debe guardar los datos que permiten volver a consultar el envío. Para el rastreo por guía, son el número de orden y el código o clave. En la llamada a la API, esos datos se envían como `orderNumber` y `orderCode`. Si creaste la guía con el endpoint de envíos, guarda también su `ose_id`: ese identificador sirve para consultar el estado por una ruta distinta.

La API usa esta URL base: `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom`. Cada solicitud debe llevar tu API key en el encabezado `x-api-key`. Crea la key desde tu panel y guárdala en el servidor, no en el JavaScript que se descarga al navegador. Si la expones en el frontend, un visitante podría copiarla y usar tu cuenta.

### Una consulta por número y clave

Este comando usa el endpoint de rastreo individual y un ejemplo completo de número y clave. En producción, reemplaza esos datos por los que guardaste al crear o registrar la compra. Define `MATHYU_API_KEY` en el entorno de tu terminal antes de ejecutarlo.

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/track" -H "x-api-key: $MATHYU_API_KEY" -H "content-type: application/json" -d '{"orderNumber":"12345678","orderCode":"AB12"}'
```

La ruta `POST /v1/shalom/track` consume una consulta. La respuesta contiene el resultado del rastreo, pero los datos disponibles para esta guía no especifican todos los campos del JSON de respuesta. Antes de programar la vista, revisa los ejemplos y el esquema vigentes en la [documentación](/docs); así evitas acoplar tu tienda a nombres de campos supuestos.

## Cómo mostrar el estado en la tienda

Una experiencia útil no obliga al comprador a interpretar la respuesta técnica de la API. En la página de pedido, presenta el estado como una etapa clara del envío, junto con el número de guía. Conserva el identificador de compra en tu sistema para mostrar el resultado correcto incluso cuando el cliente tiene más de un pedido.

Un flujo sencillo es:

1. Al crear o registrar el pedido, guarda el número de guía y el código asociado. Si la guía la creó tu integración, guarda también el `ose_id` devuelto por esa operación, de acuerdo con la respuesta documentada.
2. Cuando el comprador abre el seguimiento, consulta la API desde tu servidor. Envía el número y la clave a `POST /v1/shalom/track`, autenticando la solicitud con `x-api-key`.
3. Lee el estado de la respuesta según el esquema de la documentación y conviértelo en el texto que verá el cliente. No inventes una fecha de movimiento si la respuesta no la incluye.
4. Si el rastreo no está disponible temporalmente, informa que no pudiste actualizar el estado y permite volver a intentar. No muestres una respuesta de error como si el envío estuviera entregado o detenido.

### Estados normalizados y lo que significan

La API ofrece estados normalizados para que tu aplicación no tenga que presentar directamente respuestas difíciles de comparar. En las consultas de guías creadas con Shalom Pro, los datos del producto especifican estas etapas: registrada, en origen, en tránsito, en destino, en reparto y entregada. “Registrada” significa que todavía no se ha dejado en la agencia. Úsalas como etapas para orientar al comprador, no como una promesa de hora de entrega.

Hay una diferencia importante entre consultar una etapa y consultar el historial. Para las guías que se rastrean mediante la cuenta de Shalom Pro que las creó, la respuesta incluye la etapa actual, pero no la hora de cada movimiento. Los avisos de webhook para esas guías también llegan cuando cambia la etapa. Por eso, no construyas una línea de tiempo con horas de escaneo si esos datos no aparecen en la respuesta disponible.

Para otros tipos de rastreo, revisa la respuesta real y el esquema de la [documentación](/docs) antes de definir etiquetas o reglas. No asumimos que todas las fuentes entregan los mismos detalles. Si tu tienda necesita conservar cambios, guarda cada actualización que recibas y su hora de recepción en tu sistema; distingue esa hora de la hora en que Shalom registró un movimiento, que puede no estar disponible.

## Consultar varias guías a la vez

`POST /v1/shalom/track/batch` permite rastrear hasta 20 guías en una llamada. La cuota se descuenta por guía, no por llamada: consultar 12 guías consume 12 consultas. Esta ruta conviene para una vista interna de pedidos pendientes o para actualizar varios seguimientos, en vez de enviar una solicitud individual por cada pedido.

Los datos del producto no incluyen el cuerpo JSON exacto de la solicitud por lote. Por eso, no uses un ejemplo de payload inventado: consulta el formato actualizado en la [documentación](/docs). Al implementarlo, agrupa como máximo 20 guías por solicitud, comprueba el resultado de cada una y conserva una relación entre cada guía y el pedido de tu tienda. Si tienes más de 20, divide el trabajo en lotes adicionales y respeta los límites de uso.

Los planes con consultas ilimitadas están sujetos a uso razonable. La información del producto indica un máximo de 1.000 consultas por minuto por key y, para Shalom, 60 rastreos o cotizaciones por minuto. No repitas la misma guía dentro del minuto: el rastreo resuelve un captcha y repetir esa consulta en ese intervalo no vuelve a ejecutarse. Revisa los [precios](/pricing) para confirmar qué plan se ajusta al volumen de tu tienda.

## Si la guía se creó con la API

Para un envío registrado por tu integración, la API ofrece `POST /v1/shalom/track/status`, que consulta el estado usando el `ose_id` y es gratis. El producto no proporciona aquí el cuerpo exacto de esa solicitud ni el formato completo de su respuesta, así que verifica esos detalles en la documentación antes de implementarla. No confundas el `ose_id` con el número de guía: son identificadores usados en consultas distintas.

En este caso, el rastreo usa la cuenta de Shalom Pro que creó la guía. Esa cuenta tiene que seguir conectada. Si vas cambiando la cuenta conectada antes de crear cada envío, las guías asociadas a cuentas anteriores dejan de poder rastrearse de esa manera. El plan Plataforma permite conectar cuentas por negocio y elegir la correspondiente al crear la guía. Para una guía que no creó tu integración no uses el `ose_id`: rastréala por número y clave con `POST /v1/shalom/track`.

## Errores y disponibilidad

Desde el 30 de noviembre de 2026, Shalom pide iniciar sesión para rastrear. La API inicia sesión por su lado, así que puedes rastrear cualquier guía con su número y clave, aunque no la haya creado tu integración. Si Shalom frena por un momento las consultas automáticas, la respuesta es `503` con `Retry-After` y `detail.reason`, y esa consulta no se descuenta de tu cuota. Si recibes esa respuesta, respeta el tiempo indicado antes de intentar de nuevo y muestra un mensaje de actualización temporalmente no disponible.

Las guías creadas por la API se consultan primero con la cuenta de Shalom Pro que las creó. En esos resultados aparece `source: "shalom-pro"` y solo se informa la etapa actual, sin hora de cada movimiento. Las demás guías traen cada movimiento con su fecha y hora.

Shalom API es un servicio de Mathyu's Solutions y no está afiliado a Shalom Empresarial. Para información sobre un envío o el servicio de transporte, consulta los canales oficiales de Shalom. La API facilita la integración técnica; no convierte a tu tienda ni a Mathyu's Solutions en Shalom.

## Alternativa: recibir cambios por webhook

Si no quieres consultar el estado repetidamente, puedes registrar una suscripción de rastreo con `POST /v1/shalom/tracking/subscriptions`. El servicio vigila la guía hasta que se entrega y envía un webhook cuando cambia de estado. Para guías rastreadas por Shalom Pro, el aviso comunica el cambio de etapa; no incluye la hora de cada movimiento.

Configura la URL receptora de tu cuenta con `PUT /v1/webhooks`. Los avisos incluyen la cabecera `x-mathyu-signature`, firmada como `t=<unix>,v1=HMAC-SHA256(secreto, "<t>.<cuerpo>")`. Verifica la firma en tu servidor antes de procesar el evento y evita actualizar el pedido si la firma no coincide. El producto también ofrece un evento de prueba y un historial de entregas y reintentos; consulta la [documentación](/docs) para integrar sus formatos exactos.

## Preguntas frecuentes

### ¿Puedo rastrear una guía solo con el número?

El rastreo individual requiere número de guía y clave. Para ese endpoint, envía `orderNumber` y `orderCode`.

### ¿Cuántas guías puedo consultar por lote?

Hasta 20 en `POST /v1/shalom/track/batch`. Cada guía consume una consulta de la cuota, aunque varias se envíen juntas.

### ¿La API muestra la hora de cada movimiento?

Sí, en las guías que se rastrean por número y clave. En las que creaste con la API, que se consultan con la cuenta de Shalom Pro que las creó, no: se informa la etapa actual, sin la hora de cada movimiento.

### ¿Qué hago si recibo un 503?

Indica que Shalom está frenando por un momento las consultas automáticas. Respeta `Retry-After` y vuelve a intentar después; esa consulta no gasta cuota.

### ¿Puedo evitar consultar la API cada vez que el cliente abre su pedido?

Sí. Puedes vigilar la guía con una suscripción y recibir un webhook cuando cambie de estado. La configuración requiere una URL receptora y validar la firma del aviso.
