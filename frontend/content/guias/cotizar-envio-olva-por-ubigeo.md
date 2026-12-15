---
title: "Cotizar envío Olva: calcula el precio por ubigeo y peso"
description: "Cotizar envío Olva por API es directo: usa los ubigeos de origen y destino, indica el peso y conecta selectores en cascada para tus clientes."
site: "olva"
date: "2026-12-15"
updated: "2026-12-15"
keywords: ["cotizar envío Olva","cotizador Olva por API","precio de envío Olva por ubigeo","ubigeos Olva Perú","API de cotización Olva"]
draft: false
---

Para cotizar un envío de Olva por API, envía los ubigeos de origen y destino, el tipo de envío y el peso al endpoint `POST /v1/olva/quote`. Para que tus clientes elijan una ubicación sin escribir códigos, carga los departamentos, luego las provincias del departamento seleccionado y finalmente sus distritos.

La cotización se hace con la [Olva API](https://olva.mathyusolutions.com), un servicio de Mathyu's Solutions independiente de Olva Courier. En esta guía verás cómo construir la solicitud y cómo organizar los selectores de ubicación en tu ecommerce.

## Qué datos necesitas para cotizar

El endpoint de cotización recibe un cuerpo JSON con estos campos:

| Campo | Qué enviar | Ejemplo |
| --- | --- | --- |
| `origin` | Ubigeo de origen | `150101` |
| `destination` | Ubigeo de destino | `040101` |
| `shipmentType` | Tipo de envío | `1` |
| `weight` | Peso del paquete | `0.5` |

Los valores de ejemplo corresponden a una cotización Lima → Arequipa documentada por la API. El peso se envía como número y los ubigeos como cadenas de seis dígitos. No reemplaces el ubigeo por el nombre del distrito: el endpoint espera los códigos.

Si tu tienda no conoce los códigos, permite que el usuario seleccione su ubicación y guarda el ubigeo correspondiente como valor de cada opción. El texto visible puede ser el nombre del departamento, provincia o distrito; el código es el dato que enviarás en `origin` o `destination`.

## Hacer una cotización con curl

La autenticación usa el header `x-api-key`. Crea una API key desde el panel de tu cuenta y configúrala en la variable de entorno `MATHYU_API_KEY` antes de ejecutar el comando. No incluyas la clave en el código que entregas al navegador ni la publiques en tu repositorio.

Este ejemplo solicita una cotización desde Lima hacia Arequipa para un paquete de 0.5 kg:

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/quote" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"origin":"150101","destination":"040101","shipmentType":1,"weight":0.5}'
```

La URL corresponde a `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva` más la ruta `/quote`. La cotización consume una consulta de la cuota. Los endpoints de ubicaciones, en cambio, son gratuitos según la información del producto.

La respuesta de la solicitud contiene el resultado de la cotización. Revisa la [documentación](/docs) para consultar el formato de respuesta vigente y mostrar el importe en tu tienda. No supongas nombres de propiedades ni formatos que no estén documentados.

## Crear selectores de departamento, provincia y distrito

La API ofrece un catálogo plano de ubigeos y endpoints separados para consultar cada nivel. Para una interfaz en cascada, usa estos tres niveles:

1. Al cargar el formulario, consulta los departamentos con `GET /v1/olva/locations/departments`.
2. Cuando el cliente elija un departamento, consulta `GET /v1/olva/locations/departments/{dep}/provinces`, reemplazando `{dep}` por el código elegido.
3. Cuando elija una provincia, consulta `GET /v1/olva/locations/departments/{dep}/provinces/{prov}/districts`, reemplazando ambos parámetros por los códigos seleccionados.
4. Guarda el código del distrito elegido junto al valor visible. Repite el flujo para el origen y el destino si el cliente debe elegir ambos.
5. Al solicitar la cotización, envía los ubigeos seleccionados en `origin` y `destination`, junto con `shipmentType` y `weight`.

Por ejemplo, puedes consultar los tres niveles del área de Lima así:

```bash
curl "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/locations/departments" \
  -H "x-api-key: $MATHYU_API_KEY"
```

```bash
curl "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/locations/departments/15/provinces" \
  -H "x-api-key: $MATHYU_API_KEY"
```

```bash
curl "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/locations/departments/15/provinces/01/districts" \
  -H "x-api-key: $MATHYU_API_KEY"
```

Los comandos usan la misma autenticación que la cotización. El catálogo también está disponible como lista plana en `GET /v1/olva/locations/ubigeos`; consulta la documentación para identificar la estructura de respuesta y mapear correctamente los campos a las opciones de tu interfaz.

En la interfaz, desactiva provincias hasta que se seleccione un departamento y distritos hasta que se seleccione una provincia. Si el usuario cambia el departamento, limpia la provincia y el distrito anteriores; si cambia la provincia, limpia el distrito. Así evitas enviar un código que ya no corresponde a la selección actual.

## Cómo conectar la selección con la cotización

Mantén separados el texto que ve el comprador y el valor que envías. Por ejemplo, la opción puede mostrar “Lima” y conservar el código correspondiente. Cuando el cliente completa los selectores, tu aplicación toma el ubigeo de origen y el de destino, recoge el peso del paquete y realiza el `POST /v1/olva/quote` desde tu servidor.

Es recomendable que la llamada a la API ocurra en el backend de tu ecommerce: ahí puedes leer la variable de entorno `MATHYU_API_KEY` sin exponerla en el HTML o en las herramientas del navegador. El backend recibe los datos del formulario, construye el JSON documentado y devuelve a la página el resultado que corresponda. No registres la key en mensajes de error visibles para el comprador.

Valida los datos antes de enviar la solicitud. Comprueba que haya un ubigeo para cada ubicación, que el peso sea un número y que el valor de `shipmentType` esté admitido por la documentación. Los datos de producto proporcionados incluyen el valor `1` en el ejemplo oficial, pero no detallan otros valores ni las reglas que los diferencian.

Si el usuario cambia el peso o uno de los ubigeos después de recibir una cotización, vuelve a solicitarla con los datos actualizados. Presenta el resultado asociado a esa solicitud, no a una selección anterior. Para manejar respuestas y errores con precisión, adapta el procesamiento al esquema publicado en la [documentación de la API](/docs).

## Qué cubre esta cotización

El endpoint `/v1/olva/quote` calcula el costo usando ubigeo de origen, ubigeo de destino, tipo de envío y peso. No confundas esta operación con registrar un envío: la API tiene un endpoint distinto para crear envíos, y esta guía se limita a cotizar.

La disponibilidad de una cotización no sustituye la verificación de condiciones vigentes del servicio de transporte. Si necesitas confirmar condiciones aplicables a un envío o detalles que no estén en la respuesta de la API, revisa los canales oficiales de [Olva Courier](https://www.olvacourier.com) antes de presentar la información como definitiva.

Para ver qué funciones de Olva puedes integrar además de la cotización, revisa la [documentación](/docs). La API también ofrece agencias, rastreo, ubicaciones y registro de envíos; cada función tiene su propio endpoint y condiciones de uso.

## Preguntas frecuentes

### ¿Qué ubigeo envío en `origin` y `destination`?

Envía el código del distrito de origen y el código del distrito de destino, como cadenas de seis dígitos. El ejemplo documentado usa `150101` y `040101`.

### ¿La API permite llenar los selectores de ubicación?

Sí. Tiene endpoints gratuitos para departamentos, provincias por departamento y distritos por provincia, además de un catálogo plano de ubigeos.

### ¿Cuánto cuesta usar el endpoint de cotización?

Cada solicitud a `POST /v1/olva/quote` consume una consulta de la cuota. Revisa la página de [precios](/pricing) para ver los planes disponibles.

### ¿El endpoint de cotización registra el envío?

No. `/quote` cotiza; el registro de un envío se realiza mediante un endpoint diferente.

### ¿Puedo llamar a la API directamente desde el navegador?

La API usa `x-api-key` para autenticarse. Para no exponer tu clave al comprador, configura la llamada en el backend y guarda la key como variable de entorno.
