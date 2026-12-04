---
title: "Olva Courier Tracking API: rastrea guías y eventos"
description: "Consulta una guía de Olva Courier desde tu sistema, muestra el historial de eventos en el pedido y reduce consultas manuales con una API REST."
site: "olva"
date: "2026-12-04"
updated: "2026-12-04"
keywords: ["olva courier tracking api","API para rastrear envíos Olva","consultar estado de guía Olva","tracking de Olva Courier para ecommerce"]
draft: false
---

Para consultar el estado de una guía de Olva Courier desde tu sistema, envía su número y código de emisión al endpoint de rastreo de Olva API. La respuesta incluye el estado y un historial de eventos normalizado; puedes usar esa información para mostrar el avance del envío en la página del pedido.

La integración consiste en enviar una solicitud autenticada, asociar el resultado con el pedido correcto y presentar los eventos con etiquetas claras. La API es un servicio de Mathyu's Solutions y no está afiliada a Olva Courier.

## Qué necesitas antes de integrar

Ten a la mano el número de la guía y el código de emisión. Para rastrear una guía, el endpoint recibe los campos `orderNumber` y `orderCode`; el ejemplo de la documentación usa `1234567890` y `26`. En tu tienda, guarda estos datos relacionados con el pedido al momento de registrar o asociar el envío. No los confundas con el identificador interno de tu pedido: son los datos que la API necesita para consultar la guía.

También necesitas una API key creada desde tu panel. La solicitud se autentica con el encabezado `x-api-key`. Mantén esa clave en el servidor o en un gestor de secretos: no la incluyas en JavaScript que se descarga al navegador ni en el HTML de la página del pedido. Si el navegador pudiera leerla, alguien podría reutilizarla fuera de tu tienda.

La URL base de Olva API es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva`. Para rastrear, la ruta completa es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/track`. El endpoint acepta una solicitud `POST` y cada consulta individual descuenta una consulta de la cuota.

## Consultar una guía con curl

Configura `MATHYU_API_KEY` en el entorno de tu terminal con la key de tu panel y ejecuta la solicitud:

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/track" -H "x-api-key: $MATHYU_API_KEY" -H "content-type: application/json" -d '{"orderNumber":"1234567890","orderCode":"26"}'
```

El cuerpo contiene los dos datos de identificación de la guía. Reemplaza los valores del ejemplo por los que correspondan a tu envío; conserva los nombres de campo. La solicitud no lleva el número de pedido de tu tienda, así que tu aplicación debe saber qué pedido corresponde a esa guía antes de mostrar el resultado.

La API devuelve el estado consultado y un historial de eventos normalizado. La información disponible del producto no especifica los nombres exactos de las propiedades de respuesta ni el formato completo de cada evento. Antes de escribir código que acceda a propiedades concretas, revisa el esquema vigente en la [documentación](/docs). Así evitas depender de nombres supuestos o de una estructura que no hayas confirmado.

## Qué mostrar del historial

Un historial de tracking sirve para que el cliente entienda el recorrido del envío, no solo para reemplazar un estado por otro. Presenta el estado actual de forma destacada y, debajo, los eventos disponibles en una lista ordenada. Para cada evento, muestra únicamente los datos que efectivamente entregue la respuesta y que hayas confirmado en la documentación. Por ejemplo, si la respuesta incluye una fecha, puedes mostrarla junto al evento; no inventes una hora, una ubicación o una descripción si no vienen en los datos.

Usa etiquetas comprensibles para tus compradores. Si los eventos contienen términos técnicos o abreviaturas, explícalos sin cambiar el significado del dato original. No conviertas una descripción incompleta en una promesa de entrega ni infieras que el paquete está en una sede determinada si el evento no lo indica. Cuando no haya información de un evento que quieras mostrar, es mejor omitir ese detalle que presentar un valor inventado.

En la página del pedido, ubica el seguimiento cerca del resumen de despacho. Una estructura sencilla puede incluir el estado actual, el número de guía y una línea de tiempo de eventos. Si todavía no hay una guía asociada, informa que el seguimiento aparecerá cuando esté disponible; no hagas una consulta sin los datos que requiere el endpoint. Si la consulta no se completa, conserva visible el pedido y muestra un mensaje para intentar de nuevo. Evita reemplazar un resultado anterior válido por una pantalla vacía solo porque una consulta posterior falló.

## Cómo conectar la consulta con tu tienda

1. **Guarda la relación entre pedido y guía.** Almacena el número de guía y el código de emisión junto al identificador de tu pedido. La API de tracking usa esos dos valores, mientras que tu tienda usa su propio identificador para ubicar la página que debe actualizarse.
2. **Haz la consulta desde tu servidor.** Tu backend agrega `x-api-key` y envía el cuerpo JSON al endpoint. De ese modo, la key no queda expuesta al cliente. Valida que ambos datos de la guía estén disponibles antes de llamar a la API.
3. **Interpreta la respuesta según la documentación.** Confirma los nombres de los campos, el tipo de dato y la estructura de los eventos en [docs](/docs). Después, transforma la respuesta en los elementos de interfaz que tu tienda necesita, sin asumir campos que no estén documentados.
4. **Muestra el estado y el historial en el pedido correcto.** Usa la relación que guardaste en el primer paso. Ordena los eventos de acuerdo con las marcas de tiempo que entregue la respuesta, si están disponibles y su significado está claro. Si no puedes determinar el orden con seguridad, conserva el orden definido por la respuesta hasta confirmar el criterio en la documentación.
5. **Controla las consultas desde el backend.** No llames al endpoint cada vez que el cliente refresca la página sin considerar la carga y la cuota. Puedes consultar desde una acción del servidor y mostrar el último resultado que hayas guardado, siempre que tu implementación identifique claramente cuándo se hizo la consulta. La frecuencia adecuada depende de tu tienda y no está especificada como un intervalo obligatorio por los datos del producto.

## Consultar varias guías

Si tu proceso necesita actualizar varios pedidos, `POST /v1/olva/track/batch` permite rastrear hasta 50 guías en una llamada y cuenta como una consulta. Esto puede servir para una tarea de actualización de pedidos o una vista interna de operaciones. El cuerpo exacto de la solicitud por lote no está detallado en los datos de producto disponibles, así que no conviene copiar una estructura inventada: consulta la [documentación](/docs) antes de implementarlo.

Para una sola página de pedido, usa el endpoint individual. Para una integración que revisa varias guías, evalúa el endpoint por lote y relaciona cada resultado con el pedido correspondiente. Comprueba en la documentación cómo se identifican las guías y los resultados de la solicitud por lote; no asumas que la posición de un resultado coincide siempre con la de una lista enviada si no está expresamente definido.

También puedes configurar webhooks para recibir avisos cuando cambie el estado de una guía vigilada. El producto indica que los avisos se firman con `x-mathyu-signature` y que puedes consultar entregas y reintentos. Si eliges ese enfoque, revisa en la [documentación](/docs) cómo registrar la URL, validar la firma y procesar cada aviso. Un webhook puede complementar la consulta de tracking; no inventes un formato de evento ni des por recibido un cambio hasta verificarlo en tu aplicación.

## Costos de uso

El endpoint individual de rastreo consume una consulta y el endpoint de lote consume una consulta por llamada, incluso cuando incluyes varias guías, hasta el máximo indicado de 50. El plan de prueba ofrece 20 consultas al mes. El plan Básico cuesta S/ 25 al mes e indica consultas ilimitadas con uso razonable; para esos planes, el límite de uso razonable es hasta 1.000 consultas por minuto por key. Revisa la página de [precios](/pricing) para confirmar los planes antes de elegir uno.

Las consultas gratuitas de agencias no son necesarias para mostrar el tracking de una guía. Si tu tienda también necesita ubicar oficinas, Olva API incluye endpoints de agencias y ubicaciones, pero son funciones separadas del rastreo. No las mezcles con el flujo de estado del pedido.

## Preguntas frecuentes

### ¿Qué datos necesito para rastrear una guía?

El endpoint individual recibe `orderNumber` y `orderCode`, además de tu API key en el encabezado `x-api-key`.

### ¿La API devuelve eventos anteriores o solo el estado actual?

El producto indica que la respuesta incluye un historial de eventos normalizado. Confirma los campos exactos de la respuesta en la documentación antes de integrarlos.

### ¿Puedo rastrear varias guías en una llamada?

Sí. El endpoint de lote acepta hasta 50 guías por llamada y consume una consulta. Revisa la documentación para conocer el cuerpo exacto.

### ¿Puedo poner la API key en el JavaScript de mi tienda?

No. Envíala desde tu servidor en el encabezado `x-api-key` para no exponerla en el navegador.

### ¿Mathyu's Solutions es Olva Courier?

No. Olva API es un servicio de Mathyu's Solutions y no está afiliado a Olva Courier.
