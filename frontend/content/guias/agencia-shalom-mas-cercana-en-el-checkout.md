---
title: "Agencia Shalom más cercana: selección en el checkout"
description: "Permite que tus clientes elijan una agencia Shalom en el checkout: muestra opciones por departamento o búscalas por cercanía con la API."
site: "shalom"
date: "2026-12-21"
updated: "2026-12-21"
keywords: ["agencia Shalom más cercana","agencias Shalom por departamento","buscar agencia Shalom por ubicación","agencia Shalom para recojo de pedidos"]
draft: false
---

Para que tu cliente recoja su pedido en una agencia de Shalom, puedes mostrarle las agencias de su departamento o buscarlas por cercanía a una ubicación. La Shalom API ofrece el catálogo de agencias y el endpoint `/agencies/search` para consultar opciones próximas a unas coordenadas. Así puedes integrar la elección en el checkout sin pedirle al cliente que busque la agencia por su cuenta.

## Elige cómo mostrar las agencias

Hay dos formas útiles de presentar la selección:

| Opción | Cuándo conviene | Endpoint |
|---|---|---|
| Lista por departamento | Si el cliente prefiere elegir una ubicación conocida o no comparte su ubicación | `GET /v1/shalom/agencies` con el filtro `department` |
| Búsqueda por cercanía | Si tienes las coordenadas de una dirección o el cliente acepta compartir su ubicación | `GET /v1/shalom/agencies/search` con `near=lat,lng` y `radiusKm` |

La búsqueda por cercanía necesita coordenadas. No es lo mismo que buscar por nombre de distrito: el catálogo general permite filtrar por departamento, provincia, distrito o texto con `q`, mientras que `/agencies/search` busca por proximidad cuando recibe `near`. Si el cliente no quiere compartir su ubicación, ofrece la selección por departamento como alternativa.

La API incluye más de 550 agencias, con horarios y coordenadas. También informa límites de recepción y despacho cuando Shalom los proporciona. El catálogo no reemplaza la confirmación del cliente: muestra las opciones y deja que él elija el punto donde desea recoger el pedido.

## Cómo funciona en el checkout

1. **Define la ubicación de referencia.** Puedes usar las coordenadas de una dirección que el cliente ya ingresó, si tu tienda las obtiene, o pedirle permiso para usar la ubicación del dispositivo. Si no tienes coordenadas, presenta primero la selección por departamento.
2. **Consulta las agencias.** Para la lista general, filtra por departamento. Para proximidad, envía las coordenadas y el radio de búsqueda a `/agencies/search`.
3. **Muestra opciones entendibles.** Presenta los datos de agencia que devuelve la respuesta y que sean relevantes para elegir. No inventes información si un campo no viene informado; por ejemplo, los límites pueden ser `null` cuando Shalom no los reporta.
4. **Guarda la elección.** Asocia en el pedido la agencia seleccionada y los datos que la API devuelve para identificarla. La estructura exacta de la respuesta se consulta en la [documentación](/docs); no asumas nombres de campos que no estén documentados.
5. **Confirma el método de entrega.** Indica claramente que el pedido se recogerá en la agencia elegida. No presentes la búsqueda como una reserva de espacio ni como confirmación de que la agencia aceptará cualquier paquete.

## Preparar el acceso a la API

La API usa la cabecera `x-api-key`. Crea tu API key desde el panel y guárdala en una variable de entorno; no la incluyas en el código que se ejecuta en el navegador ni la publiques en el frontend. Estas consultas de agencias son gratuitas según los datos del producto.

En una terminal, carga tu key en la variable que usarás en los ejemplos:

```bash
read -r -s MATHYU_API_KEY
export MATHYU_API_KEY
```

Escribe la key cuando la terminal la solicite. La base de la API es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom`.

## Mostrar agencias por departamento

Puedes obtener los departamentos disponibles y luego consultar las agencias del departamento elegido. Por ejemplo, esta petición lista las agencias de Arequipa:

```bash
curl "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/agencies?department=AREQUIPA" -H "x-api-key: $MATHYU_API_KEY"
```

El valor `AREQUIPA` ilustra el filtro del endpoint. En tu checkout, reemplázalo por el departamento que el cliente seleccionó, usando los valores que devuelve el catálogo de ubicaciones. Para cargar las opciones de forma progresiva, puedes consultar primero los departamentos con `GET /v1/shalom/locations/departments`; después, si tu interfaz lo necesita, consultar provincias con `/locations/departments/{dep}/provinces` y distritos con `/locations/departments/{dep}/provinces/{prov}/districts`.

No hay necesidad de incluir todos los departamentos en una lista enorme en el checkout. Una secuencia departamento → provincia → distrito ayuda a acotar la búsqueda. También puedes dejar que el cliente escriba un término y usar el parámetro `q` de `GET /v1/shalom/agencies`, que admite búsqueda junto con los filtros de departamento, provincia y distrito.

## Buscar agencias cercanas a un punto

Si tienes coordenadas, consulta `/agencies/search` con `near` en el formato latitud,longitud y un `radiusKm`. Este ejemplo usa un punto de referencia en Lima y un radio de 10 km:

```bash
curl "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/agencies/search?near=-12.0464,-77.0428&radiusKm=10" -H "x-api-key: $MATHYU_API_KEY"
```

Las coordenadas del ejemplo son solo un punto de referencia para probar la consulta; no representan la ubicación de cada cliente. En producción, pasa las coordenadas pertinentes para la búsqueda. Si usas la geolocalización del dispositivo, solicita permiso antes de acceder a ella y explica para qué la necesitas. También puedes usar las coordenadas de una dirección si tu tienda ya las tiene disponibles.

El radio es un parámetro de la consulta, no una promesa de que siempre habrá agencias dentro de esa distancia. Si no obtienes opciones útiles, puedes permitir que el cliente amplíe el radio o vuelva a elegir por departamento. Revisa la respuesta documentada para saber cómo leer las agencias encontradas y los datos que puedes mostrar; los datos del producto no especifican aquí un formato de respuesta ni un orden de resultados, así que no presupongas que la primera agencia siempre es la correcta.

## Consideraciones para que la elección sea clara

**No obligues a compartir ubicación.** La opción por departamento permite continuar sin coordenadas. Si pides ubicación del dispositivo, hazlo en el contexto de la búsqueda y deja claro que el cliente puede elegir otra forma.

**Distingue cercanía de disponibilidad para el paquete.** Las agencias incluyen `receiveLimit` y `sendLimit`, con información de tamaño, peso y volumen cuando está disponible. Si muestras esos límites, considera el tamaño del envío y explica que `null` significa que Shalom no informó ese límite. La cercanía por sí sola no confirma que la agencia reciba un paquete de cualquier medida.

**Conserva la selección junto al pedido.** Guarda una referencia estable de la agencia y la información necesaria para identificarla, siguiendo los campos reales de la respuesta de la API. Evita guardar solo el nombre que se muestra, porque podría no bastar para distinguir agencias con nombres parecidos. Verifica los campos documentados antes de definir tu modelo de pedido.

**Prueba el flujo con distintos casos.** Comprueba la lista por departamento, una búsqueda con coordenadas, una búsqueda sin resultados y la alternativa para quien no comparte ubicación. Revisa además cómo se ve la selección en el resumen del pedido y en la comunicación que recibe tu equipo.

La Shalom API es un servicio de Mathyu's Solutions y no está afiliada a Shalom Empresarial. La API facilita consultar agencias; no implica que Mathyu's Solutions opere las agencias ni que una búsqueda reserve o confirme el recojo. Revisa la [documentación](/docs), el [directorio de agencias](/agencias) y los [precios](/pricing) antes de integrar.

## Preguntas frecuentes

### ¿Cómo encuentro la agencia Shalom más cercana?
Usa `GET /v1/shalom/agencies/search` con `near=lat,lng` y `radiusKm`. Necesitas coordenadas para hacer la búsqueda por cercanía.

### ¿Puedo dejar que el cliente elija por departamento?
Sí. Consulta `GET /v1/shalom/agencies` con el filtro `department`. Puedes cargar departamentos, provincias y distritos desde los endpoints de ubicaciones.

### ¿La búsqueda por cercanía cuesta una consulta?
La consulta de agencias aparece como gratuita en los datos del producto. No confundas ese endpoint con una cotización de envío, que sí consume una consulta.

### ¿La agencia elegida queda reservada para el pedido?
Los datos del producto describen la consulta del catálogo y la búsqueda por cercanía, no una reserva de agencia. Presenta la selección como el lugar de recojo elegido por el cliente y verifica los detalles operativos con Shalom cuando sea necesario.
