---
title: "Factura al crédito con cuotas SUNAT: campos y límites"
description: "Conoce qué campos de cuotas documenta SUNAT API, qué revisar antes de emitir y por qué el tipo 13 no confirma por sí solo un cambio de fechas."
site: "sunat"
date: "2026-12-03"
updated: "2026-12-03"
keywords: ["factura al crédito con cuotas SUNAT","cuotas factura electrónica","campo cuotas SUNAT API","nota de crédito tipo 13","corregir fechas de vencimiento factura"]
draft: false
---

SUNAT API documenta `cuotas[]` para una venta al crédito; cada cuota lleva `importe` y `fecha_de_pago`. Sin embargo, la información disponible no contiene un cuerpo JSON completo para emitir esa factura ni confirma el payload para corregir sus fechas con una nota de crédito tipo 13: no conviene inventarlos ni asumir que la nota actualiza el cronograma.

Esta guía separa lo que sí está documentado de lo que debes confirmar antes de integrar. Así puedes preparar los datos, consultar comprobantes emitidos y evitar enviar una nota con campos supuestos. Para el formato exacto de las solicitudes, revisa la [documentación de SUNAT API](/docs) y el [Catálogo 09 de tipos de nota de crédito](/catalogos/09-tipo-de-nota-de-credito).

## Qué está documentado para una factura al crédito

El endpoint de emisión es `POST /v1/sunat/documents`. Admite facturas, boletas y notas de crédito o débito. Para una venta al crédito, la ficha del producto documenta el campo `cuotas[]`, compuesto por elementos con `importe` y `fecha_de_pago`. Esos son los nombres de campo que puedes tomar como referencia; no se especifica un campo independiente llamado `forma_de_pago`.

La ficha no proporciona una solicitud completa de factura con cuotas, ni especifica cómo deben relacionarse las fechas e importes del cronograma con otros campos de la operación. Por eso, no basta con copiar un fragmento de `cuotas[]` en una solicitud y asumir que el resto del JSON o las reglas de validación son conocidas. La guía no incluye un ejemplo de emisión: hacerlo requeriría completar datos del cuerpo que no están confirmados en la documentación recibida.

En una factura, la ficha indica que el cliente debe tener RUC (`cliente_tipo_de_documento`: `"6"`), salvo exportación. La serie tiene cuatro caracteres y empieza con F. Si no envías `numero`, la API toma el siguiente correlativo. El tipo de operación usa el catálogo 51 y por defecto es `0101`; la moneda puede ser `PEN`, `USD` o `EUR`, con `PEN` por defecto. Estos datos no sustituyen la confirmación del formato completo de la solicitud.

## Qué preparar antes de emitir

Antes de conectar tu tienda con el endpoint, reúne y revisa la información de la operación:

1. **Identifica la empresa emisora.** Debe estar registrada en SUNAT API. La ficha documenta `GET /v1/sunat/companies` para consultar las empresas y lo que les falta para producción. Si tu cuenta tiene más de una, la solicitud de emisión puede indicar cuál usar mediante la cabecera `x-ruc`.
2. **Confirma el comprobante y los datos del cliente.** Para la factura, revisa el RUC del cliente, su denominación y los demás datos que correspondan a tu operación. Los nombres de campos disponibles incluyen `cliente_tipo_de_documento`, `cliente_numero_de_documento` y `cliente_denominacion`.
3. **Prepara los ítems.** La API documenta `items[]` con descripción, cantidad y unidad de medida, además de `valor_unitario` sin IGV o `precio_unitario` con IGV. Si envías ambos, prevalece `valor_unitario`. El porcentaje de IGV y el tipo de afectación tienen valores por defecto documentados, pero confirma que correspondan a la venta antes de emitir.
4. **Registra el cronograma acordado.** Para cada cuota, ten a mano el importe y la fecha de pago acordados. Contrasta los datos con tu registro comercial; la información disponible no especifica una validación automática de la suma de las cuotas frente al total.
5. **Confirma el JSON completo.** Consulta la [documentación](/docs) para saber cómo se combinan estos campos con los demás datos requeridos por el endpoint. No completes de memoria propiedades que no aparecen en la especificación.

La API se autentica con la cabecera `x-api-key`, usando la key creada en tu panel. La URL base documentada es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/sunat`. La ficha indica que puedes hacer pruebas en SUNAT beta sin certificado; para producción debes completar los requisitos de la empresa. Antes de pasar a producción, verifica el estado de configuración de tu empresa en la API.

## Qué revisar después de emitir

La respuesta de emisión usa la estructura `success`, `message` y `payload`. La ficha indica que el payload del comprobante trae el estado y enlaces a XML, CDR y PDF. Los estados documentados son `PENDIENTE`, `ACEPTADO`, `RECHAZADO` y `ANULADO`. Si aparece `PENDIENTE`, todavía no hay respuesta de SUNAT; no lo trates como aceptación.

Para consultar el estado de una factura ya emitida, está documentado `POST /v1/sunat/status`, con `documento`, `serie` y `numero`. Este ejemplo usa el cuerpo publicado para ese endpoint; la factura `F001-123` debe existir en la empresa asociada a tu key para que la consulta encuentre un comprobante:

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/sunat/status" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"documento":"factura","serie":"F001","numero":123}'
```

La consulta de estado permite revisar un comprobante; no modifica la factura ni sus cuotas. Conserva los datos de respuesta y confirma el estado antes de decidir los siguientes pasos. La API devuelve errores con códigos HTTP; entre los documentados están 400 para datos inválidos, 401 para una key inválida y 429 cuando se agota la cuota.

## Nota de crédito tipo 13: qué falta confirmar

El tipo 13 se asocia a la corrección del monto neto pendiente de pago o de las fechas de vencimiento del pago único o de las cuotas. Antes de usarlo, verifica su descripción y alcance vigentes en el [Catálogo 09](/catalogos/09-tipo-de-nota-de-credito) y en la fuente oficial de [SUNAT](https://www.sunat.gob.pe/).

La API documenta campos generales para notas de crédito: `nota_credito_codigo_tipo`, `nota_credito_motivo` y `documento_afectado`, que identifica el comprobante original con `documento`, `serie` y `numero`. Pero los datos disponibles no incluyen un ejemplo completo de una nota tipo 13, no especifican cómo expresar las fechas corregidas y tampoco confirman que emitirla actualice las cuotas individuales de la factura.

Por ese motivo, no uses un cuerpo supuesto ni copies `cuotas[]` en la nota como si ese procedimiento estuviera confirmado. Antes de enviar una en producción, confirma en la [documentación de la API](/docs) el JSON aceptado para el tipo 13, qué resultado produce y cómo se relaciona con la factura original. Si la documentación no lo aclara, verifica el procedimiento en una fuente oficial antes de implementarlo.

Tampoco confundas una nota de crédito con una comunicación de baja. La API documenta un endpoint de baja para facturas aceptadas, pero la información disponible no indica que dar de baja una factura sea el mecanismo para actualizar su cronograma. La guía sobre [anulación de factura](/guias/anular-factura-electronica) explica esa diferencia a nivel de API; la decisión para tu caso debe basarse en el motivo y en las reglas aplicables.

## Errores que debes evitar

- **Inventar un campo:** para las cuotas, los campos documentados son `importe` y `fecha_de_pago`. No agregues `forma_de_pago` u otro nombre sin confirmarlo.
- **Suponer el cuerpo completo:** conocer los campos de `cuotas[]` no confirma por sí solo el JSON completo de emisión.
- **Dar por hecho que el tipo 13 actualiza el cronograma:** la descripción del tipo no confirma el comportamiento del endpoint ni el formato de las fechas corregidas.
- **Usar la consulta de estado para modificar datos:** el endpoint de estado sirve para consultar un comprobante existente.
- **Interpretar `PENDIENTE` como aceptación:** espera a que el estado refleje la respuesta correspondiente antes de tratarlo como aceptado.

Mathyu's SUNAT API es un servicio de Mathyu's Solutions y no está afiliado a SUNAT ni al Estado peruano. Para requisitos tributarios y el procedimiento vigente, consulta la fuente oficial.

## Preguntas frecuentes

### ¿Qué campos documenta la API para cada cuota?

`importe` y `fecha_de_pago`, dentro de `cuotas[]`.

### ¿Puedo copiar aquí un ejemplo completo para emitir la factura?

No con la información disponible: no se incluye un cuerpo JSON completo de factura con cuotas. Confirma la estructura en la [documentación](/docs) antes de integrarla.

### ¿El tipo 13 cambia automáticamente las fechas de las cuotas?

La información disponible no confirma ese comportamiento ni el payload para hacerlo. Verifica el alcance del tipo en el Catálogo 09 y el formato aceptado en la documentación de la API.

### ¿Qué hago si la factura figura como PENDIENTE?

Ese estado significa que todavía no hay respuesta de SUNAT. Consulta el estado posteriormente; no lo interpretes como aceptación.
