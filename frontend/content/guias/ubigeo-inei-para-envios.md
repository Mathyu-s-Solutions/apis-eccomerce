---
title: "Ubigeo INEI: lista para ecommerce y consulta por API"
description: "Consulta la lista de ubigeos del INEI por API y guarda el código en tu checkout para validar distritos y preparar envíos con menos errores."
site: "olva"
date: "2026-12-23"
updated: "2026-12-23"
keywords: ["ubigeo INEI lista para ecommerce","lista de departamentos provincias y distritos del Perú","API de ubigeos Perú","guardar ubigeo en checkout","código ubigeo distrito"]
draft: false
---

Si necesitas una lista de ubigeos del INEI para tu ecommerce, puedes consultar departamentos, provincias y distritos mediante la API de Olva. Guarda el código del ubigeo junto con el nombre que ve el cliente: así puedes identificar la ubicación sin depender solo de cómo alguien escribió el nombre del distrito.

## Qué es un ubigeo

El ubigeo es un código que identifica una ubicación geográfica del Perú: departamento, provincia y distrito. El código suele expresarse en seis dígitos, organizados en tres pares: departamento, provincia y distrito. Por ejemplo, `150101` se usa como ubigeo de Lima en los datos de ejemplo de cotización de esta API. Si necesitas confirmar la codificación o vigencia de un registro para un trámite, verifica la información en la fuente oficial correspondiente.

En una tienda, el ubigeo es más útil que guardar únicamente un texto como “Miraflores”. El código permite asociar la selección del cliente con una ubicación de catálogo; el nombre sirve para mostrarla y para que una persona pueda revisar el pedido. No reemplaza la dirección detallada: guarda también la dirección que ingresa el cliente, como avenida, número, interior o referencia, según lo que tu operación necesite.

## Por qué guardar el código en el checkout

Un nombre de distrito no siempre es suficiente para identificar de forma inequívoca una ubicación. Puede haber nombres iguales en distintas provincias, variaciones de escritura o diferencias de tildes y mayúsculas. Si tu sistema guarda solo texto, luego tendrá que intentar deducir qué ubicación quiso elegir el cliente.

Guardar el código elegido evita esa deducción en los pasos posteriores. Por ejemplo, puedes asociar el destino seleccionado con una cotización que requiere un ubigeo, o conservar la ubicación estructurada para revisar y procesar el pedido. La API de Olva permite cotizar por ubigeo de origen y destino; la guía [Cotizar envío Olva por ubigeo](/guias/cotizar-envio-olva-por-ubigeo) explica ese uso.

En tu modelo de pedido, conserva al menos el código que recibió tu aplicación y el nombre que mostraste al cliente. Guarda además los demás datos de dirección que necesites. Si mantienes solo el código, el pedido podría ser difícil de leer en un panel administrativo; si mantienes solo el nombre, pierdes una referencia precisa para integrar servicios que esperan códigos.

## Consultar departamentos, provincias y distritos por API

La API de Olva ofrece un catálogo plano de ubigeos y rutas separadas para navegar el árbol territorial: departamentos, provincias de un departamento y distritos de una provincia. Las consultas de catálogo son gratuitas. Para las rutas autenticadas, envía tu API key en el encabezado `x-api-key`. La URL base indicada para la API es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva`.

Antes de ejecutar los ejemplos, configura la variable de entorno `MATHYU_API_KEY` con la API key de tu cuenta. Los ejemplos consultan rutas documentadas; no asumen una estructura específica del JSON de respuesta, porque debes mapear los campos según el esquema publicado en la [documentación](/docs).

```bash
curl -sS "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/locations/departments" \
  -H "x-api-key: $MATHYU_API_KEY"
```

Para obtener las provincias, usa el código del departamento que seleccionó la persona. El siguiente ejemplo consulta las provincias de Lima usando `15` como código de departamento:

```bash
curl -sS "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/locations/departments/15/provinces" \
  -H "x-api-key: $MATHYU_API_KEY"
```

Después consulta los distritos con el código del departamento y el de la provincia. En este ejemplo, `15` y `01` corresponden a los segmentos usados para Lima:

```bash
curl -sS "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/locations/departments/15/provinces/01/districts" \
  -H "x-api-key: $MATHYU_API_KEY"
```

Si prefieres descargar el catálogo plano para cargarlo o procesarlo en tu sistema, consulta esta ruta:

```bash
curl -sS "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/locations/ubigeos" \
  -H "x-api-key: $MATHYU_API_KEY"
```

La API también dispone de `/locations/departments/{dep}/provinces/{prov}/districts` para recorrer el catálogo por niveles. Usa los códigos que correspondan a las opciones que devuelve tu consulta; no construyas códigos a partir del nombre visible ni supongas que un distrito pertenece a una provincia por su etiqueta.

## Cómo llevar el catálogo a tu formulario

1. Al cargar el formulario, consulta departamentos y muestra las opciones al cliente. Conserva el código asociado a cada opción, aunque la etiqueta visible sea el nombre del departamento.
2. Cuando la persona elija un departamento, consulta las provincias de ese departamento. Evita mostrar provincias que no correspondan a la selección actual.
3. Cuando elija una provincia, consulta sus distritos. Al cambiar el departamento, limpia las selecciones anteriores de provincia y distrito; al cambiar la provincia, limpia el distrito.
4. Al confirmar la dirección, guarda el código del ubigeo seleccionado y los datos legibles de ubicación junto al resto de la dirección del pedido.
5. Al usar el pedido en una integración, envía el código esperado por ese endpoint. Verifica en su documentación qué formato y campos requiere: no todos los servicios necesariamente usan la misma estructura de petición.

Este flujo evita que el cliente tenga que escribir cada nivel y reduce combinaciones inválidas, pero no valida por sí solo que la dirección postal esté completa ni garantiza que un servicio cubra una zona. Mantén la dirección como un dato separado y revisa las condiciones del servicio que uses.

## Lista plana o consultas por niveles

| Opción | Cuándo te sirve | Qué considerar |
| --- | --- | --- |
| Catálogo plano `/locations/ubigeos` | Cuando necesitas cargar o procesar la lista completa. | Tu aplicación debe organizar los registros para mostrar las opciones relacionadas. |
| Consultas jerárquicas | Cuando el formulario debe cargar departamentos, luego provincias y finalmente distritos. | Cada selección define qué consulta corresponde al siguiente nivel. |

Para un formulario de checkout, la navegación por niveles suele ser práctica porque evita presentar una lista de distritos sin contexto. Si tu sistema necesita sincronizar o indexar el catálogo, consulta la ruta plana y organiza los datos según el esquema de respuesta documentado. En ambos casos, trata el código como identificador y el nombre como etiqueta; no uses la etiqueta como clave primaria de tus relaciones.

## Uso del ubigeo al cotizar un envío

La API de Olva incluye un endpoint para cotizar por ubigeo. La documentación del producto ofrece como ejemplo una cotización de Lima a Arequipa con origen `150101`, destino `040101`, `shipmentType` `1` y peso `0.5`. Si esos datos coinciden con tu caso, puedes ejecutar el ejemplo oficial así:

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/quote" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"origin":"150101","destination":"040101","shipmentType":1,"weight":0.5}'
```

No tomes esos valores como una tarifa ni como una configuración aplicable a todos tus pedidos: son los datos del ejemplo de la API. Para cotizar un pedido real, usa los ubigeos de origen y destino que correspondan y los demás valores que indique la [documentación](/docs). Si tu tienda muestra un precio al comprador, define cómo presentar el resultado y valida los datos antes de enviar la solicitud.

La API de Olva es un servicio de Mathyu's Solutions y no está afiliada a Olva Courier. Consulta [la documentación](/docs) para revisar las rutas y la autenticación; para información sobre el servicio del courier, consulta sus canales oficiales.

## Preguntas frecuentes

### ¿El ubigeo reemplaza la dirección del cliente?

No. El código identifica una ubicación territorial; guarda también la dirección detallada y los datos que necesites para procesar el pedido.

### ¿Debo almacenar el nombre del distrito o el código?

Guarda el código y conserva también el nombre para mostrarlo y facilitar la revisión del pedido. No dependas solo del texto ingresado o mostrado.

### ¿La API permite obtener solo los distritos de una provincia?

Sí. Usa la ruta `/locations/departments/{dep}/provinces/{prov}/districts`, reemplazando los segmentos por los códigos correspondientes.

### ¿El catálogo de ubigeos tiene costo por consulta?

En los datos del producto, las rutas de departamentos, provincias, distritos y el catálogo plano figuran como gratuitas. Revisa la [documentación](/docs) para los requisitos de autenticación y detalles vigentes.
