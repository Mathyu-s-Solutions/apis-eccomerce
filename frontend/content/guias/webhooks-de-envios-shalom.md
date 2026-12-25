---
title: "Notificar estado de envío Shalom al cliente con webhooks"
description: "Notifica al cliente cuando cambie el estado de su envío Shalom: configura webhooks firmados, verifica cada aviso y evita consultar la guía a cada rato."
site: "shalom"
date: "2026-12-25"
updated: "2026-12-25"
keywords: ["notificar estado de envío Shalom al cliente","webhook Shalom","rastrear envío Shalom por API","avisar cambios de estado de una guía Shalom","verificar firma de webhook"]
draft: false
---

Para notificar al cliente cuando cambie el estado de un envío Shalom, configura un webhook en tu cuenta y registra cada guía que quieres vigilar. Mathyu's Shalom API enviará un aviso firmado cuando cambie su estado; tu servidor verifica la firma y luego actualiza tu pedido y avisa al comprador.

Así evitas consultar la guía repetidamente desde tu tienda. La API es un servicio de Mathyu's Solutions y no está afiliada a Shalom Empresarial.

## Cómo funciona la notificación

El flujo tiene cuatro partes: tu ecommerce conoce la guía y el pedido asociado; Mathyu's vigila la guía; cuando detecta un cambio, envía un webhook a la URL que configuraste; tu servidor comprueba la firma antes de procesar el aviso.

La suscripción a una guía se hace una vez y se mantiene hasta que se entrega. No necesitas hacer polling desde tu sistema para enterarte de cada cambio. La guía puede tener estados normalizados. Si la creaste con la API usando una cuenta de Shalom Pro, el rastreo y los avisos reflejan su etapa actual —registrada, en origen, en tránsito, en destino, en reparto o entregada— y el aviso llega cuando cambia esa etapa. En ese caso no se incluyen las horas de cada movimiento.

## Configura el webhook

Necesitas una URL de tu aplicación que pueda recibir solicitudes HTTP POST desde internet. Publica esa ruta mediante HTTPS y prepara el servidor para leer el cuerpo original de la solicitud: no lo conviertas a JSON ni lo reformatees antes de verificar la firma.

Configura la URL para tu cuenta mediante `PUT /v1/webhooks`. La operación devuelve el secreto que usarás para validar los avisos. El formato exacto del cuerpo para configurar la URL no está especificado aquí; consulta la [documentación de la API](/docs) antes de enviar esa solicitud. Guarda el secreto en un gestor seguro o como variable de entorno del servidor, no en el código del frontend ni en un repositorio.

La URL base de la API es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom`. Las solicitudes autenticadas llevan la cabecera `x-api-key` con tu API key. Por ejemplo, para revisar las guías que ya estás vigilando:

```bash
curl "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/tracking/subscriptions" \
  -H "x-api-key: $MATHYU_API_KEY"
```

Para registrar una guía, usa `POST /v1/shalom/tracking/subscriptions`. Esa operación cuesta una consulta de la cuota. Como los datos disponibles no especifican el cuerpo JSON exacto que requiere esta ruta, no copies un ejemplo inventado: revisa el esquema vigente en la [documentación](/docs) y envía los campos que indica. Una vez registrada, puedes consultar las suscripciones con `GET /v1/shalom/tracking/subscriptions`, que es gratis.

Si ya no necesitas avisos para una guía, puedes dejar de vigilarla mediante `DELETE /v1/shalom/tracking/subscriptions`, usando el parámetro `orderNumber` indicado para esa operación. Consultar o borrar suscripciones no tiene costo de cuota según los datos del producto.

También puedes enviar un evento de prueba con `POST /v1/webhooks/test` para comprobar la recepción. La forma exacta de su solicitud tampoco está especificada aquí, así que consulta la documentación en vez de asumir un cuerpo. El historial de entregas y reintentos está disponible en `GET /v1/webhooks/deliveries`.

## Verifica la firma antes de procesar el aviso

Cada aviso incluye la cabecera `x-mathyu-signature` con el formato `t=<unix>,v1=<HMAC>`. La firma se calcula como HMAC-SHA256 con el secreto devuelto al configurar el webhook y el texto `t.cuerpo`: el valor de `t`, un punto y el cuerpo original de la solicitud.

Este ejemplo crea un receptor HTTP básico en Node.js, sin dependencias externas. Guarda el código como `webhook.js` y configura `MATHYU_WEBHOOK_SECRET` con el secreto real devuelto por `PUT /v1/webhooks` antes de iniciar el proceso. La ruta debe coincidir con la URL que registres para tu webhook. El ejemplo verifica la firma y solo entonces responde; conecta el punto indicado con tu lógica de pedidos.

```javascript
const http = require("node:http");
const { createHmac, timingSafeEqual } = require("node:crypto");

const secret = process.env.MATHYU_WEBHOOK_SECRET;
if (!secret) {
  console.error("Falta configurar MATHYU_WEBHOOK_SECRET");
  process.exit(1);
}

const server = http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/webhooks/shalom") {
    res.writeHead(404).end();
    return;
  }

  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const rawBody = Buffer.concat(chunks);
    const header = req.headers["x-mathyu-signature"];
    const match = typeof header === "string"
      ? /^t=(\d+),v1=([a-f0-9]{64})$/i.exec(header)
      : null;

    if (!match) {
      res.writeHead(401).end();
      return;
    }

    const expected = createHmac("sha256", secret)
      .update(`${match[1]}.`)
      .update(rawBody)
      .digest();
    const received = Buffer.from(match[2], "hex");

    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      res.writeHead(401).end();
      return;
    }

    // Procesa el aviso verificado y actualiza aquí el pedido correspondiente.
    res.writeHead(200).end();
  });
});

server.listen(3000, () => {
  console.log("Receptor de webhooks en el puerto 3000");
});
```

En producción, sirve esta ruta detrás de HTTPS y conserva el cuerpo sin modificar hasta terminar la verificación. No aceptes el aviso basándote solo en que llegó a una URL conocida: cualquier cliente puede intentar enviar una solicitud a una ruta pública. La comparación de firmas del ejemplo usa `timingSafeEqual` para evitar una comparación simple carácter por carácter.

La marca de tiempo forma parte de la firma. El producto no especifica una ventana de tiempo aceptada ni un identificador de evento para deduplicar; no inventes esos valores. Antes de añadir controles de antigüedad o deduplicación, confirma esos detalles en la documentación. Si implementas reintentos o protección contra avisos repetidos en tu aplicación, hazlo con los datos y garantías que el evento realmente proporcione.

## Relaciona el aviso con el pedido y notifica

La firma demuestra que el cuerpo recibido corresponde al secreto de tu cuenta y que no fue alterado después de firmarse. No reemplaza la lógica de tu ecommerce: primero debes identificar el pedido asociado a la guía y decidir qué mensaje enviar según el cambio de estado.

Guarda en tu base de datos la relación entre la guía y el pedido cuando creas o registras el envío. Al recibir un aviso verificado, interpreta el contenido según el esquema de eventos documentado, actualiza el estado interno y activa el canal que ya usa tu tienda para comunicarte con el cliente, por ejemplo correo o una notificación de tu sistema. No asumas nombres de campos, estados adicionales ni contenido del mensaje sin revisar el formato real del evento.

Para las guías que creaste mediante la API con Shalom Pro, considera que los avisos corresponden a cambios de etapa. No tendrás una hora por cada movimiento en esos avisos. Si necesitas consultar el estado actual de una guía propia, existe `POST /v1/shalom/track/status`, que recibe el identificador interno `ose_id` y es gratis; las guías que no creaste con la API se rastrean con número y clave mediante `POST /v1/shalom/track`. Puedes ver más sobre esa alternativa en la guía para [rastrear envíos Shalom por API](/guias/rastrear-envios-shalom-por-api).

## Comprueba la integración

1. Configura la URL y guarda el secreto devuelto de forma segura.
2. Registra una guía usando el esquema vigente de `POST /v1/shalom/tracking/subscriptions`.
3. Envía un evento de prueba y confirma que tu servidor recibe la solicitud y valida la firma sobre el cuerpo original.
4. Revisa `GET /v1/webhooks/deliveries` si necesitas comprobar el historial de entregas o reintentos.
5. Confirma en tu ecommerce que el aviso válido actualiza el pedido correcto y activa la notificación prevista.

La suscripción a una guía cuesta una consulta; configurar el webhook, probarlo y consultar el historial son operaciones gratuitas según los datos del producto. El plan Básico incluye webhooks de estado y consultas ilimitadas con uso razonable. Revisa los [precios](/pricing) para conocer los planes vigentes.

## Preguntas frecuentes

### ¿Tengo que consultar la guía a cada rato?

No desde tu ecommerce. Registra la guía para vigilarla y recibe un webhook cuando cambie de estado. La suscripción se mantiene hasta que se entrega.

### ¿Cómo compruebo que el aviso es auténtico?

Calcula HMAC-SHA256 con el secreto de tu cuenta sobre `t.cuerpo`, usando el valor `t` de `x-mathyu-signature` y los bytes originales del cuerpo. Compara el resultado con el valor `v1` antes de procesar el aviso.

### ¿Qué pasa con una guía creada con Shalom Pro?

Se vigila por etapas y recibes un aviso cuando cambia la etapa actual. Esos avisos no incluyen la hora de cada movimiento.

### ¿Puedo dejar de recibir avisos de una guía?

Sí. Usa `DELETE /v1/shalom/tracking/subscriptions` con el parámetro `orderNumber` que indica la operación. Consultar y borrar suscripciones son operaciones gratuitas.
