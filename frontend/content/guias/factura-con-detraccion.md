---
title: "Factura electrónica con detracción: datos y ejemplo JSON"
description: "Factura electrónica con detracción: conoce los datos que debes incluir, calcula el monto y revisa un ejemplo JSON antes de emitir por API."
site: "sunat"
date: "2026-12-01"
updated: "2026-12-01"
keywords: ["factura electrónica con detracción","cómo emitir factura con detracción","tipo de operación 1001 SUNAT","catálogo 54 detracciones","JSON factura electrónica SUNAT"]
draft: false
---

Una factura electrónica con detracción debe incluir el tipo de operación `1001`, el código del bien o servicio sujeto al sistema, el porcentaje, el monto detraído y el número de cuenta del Banco de la Nación. Estos datos se envían junto con la información normal de la factura; el código y el porcentaje dependen de la operación concreta, así que verifícalos antes de emitir.

Con SUNAT API puedes enviar esos campos en `POST /v1/sunat/documents`. La API genera el XML UBL 2.1, lo envía a SUNAT y devuelve el estado y los enlaces disponibles al comprobante. Mathyu's Solutions es un servicio independiente: no es la SUNAT ni afirma estar afiliado a ella.

## Qué significa emitir una factura con detracción

La detracción forma parte del Sistema de Pago de Obligaciones Tributarias (SPOT). En las operaciones comprendidas, el comprador separa una parte del importe y la deposita en la cuenta de detracciones del proveedor en el Banco de la Nación, según las reglas aplicables a esa operación. No es un descuento comercial que el vendedor pueda decidir aplicar o quitar libremente.

La factura documenta la operación y la detracción correspondiente. La obligación de depositar, el momento y las condiciones dependen de las normas vigentes y del tipo de bien o servicio. Si no tienes claro si tu operación está sujeta al SPOT, confirma el caso en la información oficial de [SUNAT](https://www.sunat.gob.pe) antes de emitir o cobrar.

## Datos que debes preparar

| Dato | Qué representa | Cómo tratarlo |
|---|---|---|
| `tipo_operacion` | El tipo de operación SUNAT | Para la factura con detracción descrita aquí, usa `1001`, siempre que corresponda a tu caso. |
| `detraccion_tipo` | El código asociado al bien o servicio | Debe corresponder a la operación real. Consulta el [catálogo 54](/catalogos/54-bienes-y-servicios-sujetos-a-detraccion); no elijas un código solo porque coincida con un porcentaje. |
| `detraccion_porcentaje` | La tasa que corresponde al código y operación | Verifica la tasa vigente en una fuente oficial. No la deduzcas del ejemplo ni la fijes para todas tus ventas. |
| `detraccion_total` | El importe a depositar por detracción | Calcula este monto con la base y las reglas aplicables a tu operación. Comprueba el resultado antes de emitir. |
| `medio_de_pago` | El medio de pago del catálogo 59 | La API usa `001` por defecto si no envías el campo. Puedes revisar el [catálogo de medios de pago](/catalogos/59-medios-de-pago). |
| `numero_cuenta_banco_nacion` | La cuenta de detracciones del proveedor | Usa el número de la cuenta que corresponde al emisor. No uses un número de ejemplo en una factura real. |

Además, una factura requiere los datos del emisor configurado y del cliente con RUC, los datos de emisión y al menos un ítem. En cada ítem indica la descripción, cantidad y un valor unitario sin IGV o un precio unitario con IGV. La API calcula los importes según los campos enviados; si incluyes `total`, lo compara con el total calculado, con una tolerancia de un céntimo.

El código de `detraccion_tipo` es un valor del catálogo 54; `54` no es el código que debes poner en ese campo. Confirma la descripción asociada al código y que la operación esté comprendida. Puedes consultar los [catálogos SUNAT](/catalogos) y contrastar la regla aplicable con SUNAT.

## Ejemplo JSON de factura con detracción

Este ejemplo muestra la estructura de la solicitud para una operación de prueba. Los datos del cliente y el número de cuenta son ficticios: reemplázalos por los datos reales antes de emitir una factura válida. El código y porcentaje son ilustrativos; úsalos únicamente si la clasificación y la tasa corresponden a tu operación y están vigentes. El ejemplo calcula una detracción de S/ 12 sobre un total de S/ 100, suponiendo una tasa de 12 % aplicada al total; confirma la base legal que corresponde a tu caso.

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/sunat/documents" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"documento":"factura","serie":"F001","fecha_de_emision":"2026-12-01","tipo_operacion":"1001","moneda":"PEN","cliente_tipo_de_documento":"6","cliente_numero_de_documento":"20100066603","cliente_denominacion":"CLIENTE DE PRUEBA S.A.C.","items":[{"descripcion":"Servicio gravado sujeto a detracción (ejemplo)","cantidad":"1","unidad_de_medida":"NIU","valor_unitario":"84.745763","porcentaje_igv":"18","codigo_tipo_afectacion_igv":"10"}],"detraccion_tipo":"037","detraccion_porcentaje":"12","detraccion_total":"12.00","medio_de_pago":"001","numero_cuenta_banco_nacion":"00000000000","total":"100.00"}'
```

La serie `F001` tiene cuatro caracteres y empieza con F, como corresponde a una factura. El valor unitario del ítem está expresado sin IGV; el total del ejemplo es S/ 100. El código `037`, la tasa del 12 % y el monto son ilustrativos, no una recomendación para cualquier servicio: identifica primero la categoría aplicable en el catálogo oficial y revisa si la tasa y base siguen vigentes. El número de cuenta de ceros es ficticio, no pertenece a una cuenta real ni sirve para cobrar.

La cabecera `x-api-key` autentica la solicitud con la clave creada en tu panel. Si tienes más de una empresa emisora, envía también `x-ruc` para seleccionar cuál usar. Para evitar emitir dos comprobantes si reintentas una solicitud por un problema de conexión, la API admite la cabecera `Idempotency-Key`; usa un valor único por operación.

## Cómo verificar el resultado

La respuesta usa la estructura `success`, `message` y `payload`. Al emitir, el `payload` incluye el estado y, según el resultado, enlaces al XML, CDR y PDF. El estado puede ser `PENDIENTE` mientras llega la respuesta de SUNAT; la API vuelve a consultar automáticamente. También puede ser `ACEPTADO`, `RECHAZADO` o `ANULADO`.

No des por concluida la emisión solo porque recibiste una respuesta HTTP. Revisa `success` y `payload.estado`. Si queda pendiente, consulta el estado y espera a que se resuelva; si es rechazada, revisa el mensaje y los datos enviados antes de corregir. La operación `POST /v1/sunat/status` permite consultar estado, XML, CDR y PDF de un comprobante ya emitido.

La documentación de [SUNAT API](/docs) explica el formato de la solicitud y las respuestas. La API es una capa REST sobre los servicios oficiales de SUNAT y usa el mismo JSON de entrada y salida que apisunat.pe, según la información del producto. Para empezar, puedes registrar tu empresa en beta y emitir pruebas; las condiciones de producción dependen de que completes los requisitos de tu empresa. Revisa los [planes y precios](/pricing) para conocer las condiciones comerciales vigentes.

## Errores que conviene evitar

- Enviar `54` como `detraccion_tipo`: es el catálogo, no necesariamente el código concreto de tu bien o servicio.
- Copiar el porcentaje del ejemplo sin comprobar la clasificación y la tasa vigente.
- Informar como cuenta de detracciones un número de cuenta bancaria distinto o incompleto.
- Omitir `tipo_operacion` o usar un valor que no corresponda. Para detracción, la API indica `1001` o los tipos `1002` a `1004`; confirma cuál aplica a tu operación.
- Usar los importes de la factura como si el monto de detracción fuera siempre un porcentaje del total. Verifica la base de cálculo para tu supuesto.
- Reintentar una emisión sin controlar duplicados. Si automatizas reintentos, usa `Idempotency-Key` y consulta el estado del comprobante.

Antes de pasar de pruebas a producción, valida que la empresa emisora, el RUC del cliente, la cuenta de detracciones, la clasificación y los importes sean los correctos. La aceptación del comprobante por SUNAT no reemplaza la revisión tributaria de la operación.

## Preguntas frecuentes

### ¿Qué tipo de operación se usa para una factura con detracción?

La API indica `1001` para detracción, o los tipos `1002` a `1004` según corresponda. Confirma el tipo aplicable a tu operación en el catálogo y la información oficial de SUNAT.

### ¿El código de detracción es 54?

No necesariamente. `54` identifica el catálogo; `detraccion_tipo` debe llevar el código concreto que corresponda al bien o servicio sujeto a detracción.

### ¿Cómo calculo el monto de la detracción?

Depende del porcentaje y de la base de cálculo que correspondan a tu operación. Verifica ambos antes de enviar `detraccion_total`; el ejemplo de esta guía no fija una regla general.

### ¿Qué cuenta debo enviar?

El número de la cuenta de detracciones del proveedor en el Banco de la Nación que corresponda a la operación. Confírmalo con el titular y no uses el número ficticio del ejemplo.

### ¿Puedo probar la integración antes de emitir en producción?

Según la información del producto, puedes registrar tu empresa en beta y hacer pruebas contra SUNAT beta. La emisión en producción requiere completar los datos y requisitos de producción indicados por el servicio.
