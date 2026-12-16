---
title: "Cotizar envío Shalom: calcula el costo en tu checkout"
description: "Cotiza un envío Shalom entre agencias desde el checkout: compara terrestre y aéreo, agrega entrega a domicilio y muestra el costo antes del pago."
site: "shalom"
date: "2026-12-16"
updated: "2026-12-16"
keywords: ["cotizar envío Shalom","costo de envío Shalom por agencia","API para cotizar envío Shalom","cotizar envío terrestre o aéreo Shalom"]
draft: false
---

Para cotizar un envío Shalom entre dos agencias desde tu checkout, envía sus identificadores al endpoint `POST /v1/shalom/quote`. Puedes indicar si el traslado es terrestre o aéreo y si quieres incluir entrega a domicilio; la respuesta contiene información de tarifa y tiempo de llegada para mostrar al comprador antes del pago.

## Qué necesitas para calcular el envío

La cotización se hace entre una agencia de origen y una de destino. Necesitas obtener el identificador de cada una y decidir qué modalidad ofrecer: terrestre o aérea. Si el envío se entregará en el domicilio del destinatario, activa también esa opción en la solicitud.

El endpoint de cotización de agencias es distinto al que cotiza una guía de Shalom Pro. Para calcular el costo en el checkout entre dos agencias, usa `POST /v1/shalom/quote`; para cotizar una guía con campos de bulto de Shalom Pro, existe `POST /v1/shalom/shipments/quote`. Esta guía se centra en el primero.

La API base es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom`. Cada llamada requiere tu API key en la cabecera `x-api-key`. Configura la variable de entorno `MATHYU_API_KEY` con la key que generaste en tu panel antes de ejecutar los ejemplos. No la pongas en el código que se envía al navegador: realiza la solicitud desde tu servidor.

## Probar la cotización con curl

El ejemplo usa las agencias `220` y `7`, presentes en el ejemplo de cotización de la documentación. La solicitud indica modalidad aérea y no activa entrega a domicilio:

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/quote" -H "x-api-key: $MATHYU_API_KEY" -H "content-type: application/json" -d '{"origin":"220","destination":"7","air":true,"homeDelivery":false}'
```

Para pedir una tarifa terrestre con entrega en domicilio, cambia las opciones de la solicitud:

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/quote" -H "x-api-key: $MATHYU_API_KEY" -H "content-type: application/json" -d '{"origin":"220","destination":"7","air":false,"homeDelivery":true}'
```

También puedes solicitar terrestre sin entrega a domicilio (`air: false`, `homeDelivery: false`) o aéreo con entrega a domicilio (`air: true`, `homeDelivery: true`). Mantén los valores como booleanos JSON, no como textos entre comillas. Sustituye `220` y `7` por los identificadores de las agencias que el comprador haya elegido.

## Integrar la cotización en el checkout

1. **Define las agencias.** Decide si el comprador escogerá agencia de origen y destino, o si tu tienda usará una agencia de despacho fija y le permitirá seleccionar solo la de recojo. Guarda los identificadores correspondientes para enviarlos en la cotización.
2. **Recoge la modalidad.** Presenta únicamente las opciones que quieras ofrecer en tu tienda, por ejemplo terrestre o aéreo, y recojo en agencia o entrega a domicilio. Envía la selección como `air` y `homeDelivery` en el cuerpo JSON.
3. **Solicita la tarifa desde tu servidor.** Cuando cambie una agencia o modalidad, tu backend puede llamar a `POST /v1/shalom/quote` y enviar la API key en `x-api-key`. Así evitas exponer la credencial en el navegador.
4. **Muestra el resultado antes del pago.** La cotización informa el mínimo, el precio por tamaño de caja, el tiempo de llegada y el recargo a domicilio. Usa la respuesta recibida para explicar el costo y la opción seleccionada; no calcules una tarifa propia a partir de datos incompletos.
5. **Actualiza el checkout si cambia la selección.** Si el comprador elige otra agencia, modalidad o entrega a domicilio, vuelve a cotizar con las opciones nuevas. No reutilices una cotización hecha para una ruta o modalidad distinta.

Cada llamada a `/quote` cuenta como una consulta. Por eso, conviene solicitar una nueva cotización cuando cambie la selección relevante, en vez de disparar solicitudes repetidas mientras el cliente todavía está escribiendo o explorando opciones. Puedes esperar a que el comprador confirme la selección o aplicar una pausa breve antes de consultar; esa decisión depende de cómo esté construido tu checkout.

## Encontrar agencias para el comprador

Si necesitas cargar opciones de agencias en tu tienda, la API ofrece `GET /v1/shalom/agencies` para listarlas y permite filtrar por departamento, provincia, distrito o texto de búsqueda. También puedes usar `GET /v1/shalom/agencies/search` para buscar por cercanía con coordenadas o consultar el servicio aéreo. Estas consultas son gratuitas dentro de la cuota según los datos del producto.

Otra opción es consultar el [directorio de agencias](/agencias) para revisar las agencias por departamento. Para la integración, confirma los identificadores y datos que devuelve la API: el ejemplo de cotización utiliza códigos de agencia, así que no envíes el nombre visible si el endpoint espera un identificador.

## Qué mostrar y qué no asumir

La cotización ayuda a presentar opciones antes de que el cliente confirme su compra, pero no inventes un monto si la respuesta no trae una cotización utilizable. Muestra los datos que la API devuelve para la modalidad solicitada y diferencia el importe del envío de cualquier otro concepto de tu tienda.

No des por sentado que el resultado es una tarifa universal para cualquier tamaño de paquete: la información del producto indica que la respuesta incluye precios por tamaño de caja. Si tu checkout necesita cotizar una medida especial con peso y dimensiones, revisa `POST /v1/shalom/shipments/quote`, que recibe campos de bulto y corresponde al flujo de cotización de guías Shalom Pro. No sustituyas esos campos en `/quote` sin que formen parte de su contrato.

Tampoco presentes el tiempo de llegada como una promesa de entrega garantizada. Muestra el dato que devuelve la cotización y, si el comprador requiere condiciones vigentes del servicio, indícale que las confirme con Shalom. Mathyu's Solutions ofrece una API independiente; no es Shalom Empresarial ni se debe presentar como tal.

## Costos de usar la API

La llamada `POST /v1/shalom/quote` consume una consulta. El plan de prueba incluye 20 consultas al mes y el plan Básico cuesta S/ 25 al mes con consultas ilimitadas bajo uso razonable, según la página de [precios](/pricing). El producto también indica un límite de uso razonable de hasta 1.000 consultas por minuto por key y, para Shalom, hasta 60 rastreos o cotizaciones por minuto. Revisa los términos y precios actuales antes de elegir un plan.

Puedes consultar la [documentación](/docs) para integrar otros recursos de Shalom, como rastreo y webhooks. Si solo buscas calcular el costo por ruta en el checkout, empieza con agencias válidas, decide las dos opciones del cliente y llama a `/quote` con `origin`, `destination`, `air` y `homeDelivery`.

## Preguntas frecuentes

### ¿La cotización crea una guía de envío?

No. `/v1/shalom/quote` cotiza entre agencias; no crea una guía. Para crear una guía hay un endpoint separado de Shalom Pro.

### ¿Cómo pido una cotización terrestre?

Envía `air: false` junto con las agencias de origen y destino. Indica `homeDelivery: true` si también quieres cotizar entrega a domicilio.

### ¿La entrega a domicilio se incluye automáticamente?

No la des por incluida. Indica la opción `homeDelivery` que corresponda a lo que eligió el comprador y revisa el recargo a domicilio que informa la cotización.

### ¿Puedo cotizar una caja de medida especial con `/quote`?

Para cotizar otra medida con peso y dimensiones, revisa `POST /v1/shalom/shipments/quote`. `/quote` está descrito para tarifas entre agencias.

### ¿Cuántas consultas consume cada cotización?

Cada llamada a `POST /v1/shalom/quote` consume una consulta, según los datos del producto.
