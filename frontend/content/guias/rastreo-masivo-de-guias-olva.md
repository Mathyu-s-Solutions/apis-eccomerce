---
title: "Rastreo masivo Olva: actualiza hasta 50 guías por llamada"
description: "Haz rastreo masivo Olva con grupos de hasta 50 guías por llamada y un job diario para sincronizar pedidos sin consultar cada envío por separado."
site: "olva"
date: "2026-12-18"
updated: "2026-12-18"
keywords: ["rastreo masivo Olva","rastreo Olva por lote","consultar varias guías Olva","actualizar pedidos Olva automáticamente","Olva API tracking"]
draft: false
---

El rastreo masivo Olva permite consultar hasta 50 guías en una llamada. Si tienes más pedidos, puedes dividirlos en grupos y procesar varios en el job diario que programes en la infraestructura de tu tienda. Así actualizas tus registros en una ejecución sin hacer una llamada individual por cada guía.

La API de Olva de Mathyu's Solutions ofrece `POST /v1/olva/track/batch`; cada llamada consume una consulta de la cuota. Para usarla, envía tu API key en el header `x-api-key`. El job no es una función de programación de la API: tú lo configuras en tu servidor, plataforma o servicio de tareas programadas.

## Qué necesitas antes de automatizar el rastreo

Guarda en tu sistema una relación entre cada pedido y los datos de su guía. El ejemplo documentado para rastreo individual usa `orderNumber` y `orderCode`; no asumas que el endpoint de lote usa exactamente esa estructura sin comprobarlo. Antes de implementar, revisa el contrato vigente de `POST /v1/olva/track/batch` en la [documentación](/docs): el esquema del cuerpo y los campos de respuesta no están especificados en los datos del producto disponibles para esta guía.

También define qué pedidos entrarán en cada ejecución. Por ejemplo, tu tienda puede seleccionar pedidos que tengan guía y que todavía necesiten seguimiento. Esa es una regla de tu operación, no un filtro que se atribuya al endpoint. Si tu base de datos contiene la misma guía más de una vez, decide cómo evitar consultarla dos veces en la misma ejecución.

## Cómo funciona el rastreo por lote

El endpoint `POST /v1/olva/track/batch` admite hasta 50 guías por llamada. Si tienes más, forma varios grupos y envíalos por separado. Por ejemplo, para 120 guías necesitas tres llamadas: dos con 50 y una con 20. Según la cuota indicada para el endpoint, esas tres llamadas consumen tres consultas; no 120.

La API ofrece rastreo de envíos con historial de eventos normalizado. Antes de guardar resultados o mostrar mensajes a tus compradores, consulta en la [documentación](/docs) los campos y valores exactos que devuelve el lote. No bases reglas de negocio en nombres de propiedades, estados o estructuras que no hayas confirmado.

La documentación disponible para esta guía no especifica el JSON de solicitud ni la estructura de respuesta del lote. Por eso no se incluye un cuerpo de ejemplo para `POST /v1/olva/track/batch`: inventar una propiedad como `guides`, `orders` o cualquier otro campo podría producir una solicitud inválida. Copia el esquema publicado para el endpoint y úsalo sin modificar los nombres de sus campos.

## Job diario: flujo de implementación

1. **Programa la tarea en tu infraestructura.** Configura el horario en el servidor de tu tienda, en una tarea recurrente de tu plataforma o en el servicio de programación que uses. La API ofrece el endpoint de rastreo; el horario y la ejecución del job son responsabilidad de tu sistema.
2. **Selecciona los pedidos que revisarás.** Obtén de tu base de datos los pedidos con una guía que deban consultarse. Aplica tus propias reglas para excluir pedidos que ya no necesiten seguimiento, si corresponde a tu proceso.
3. **Prepara la relación pedido-guía.** Conserva el identificador interno del pedido junto con los datos que identifican la guía. No uses como vínculo únicamente la posición de una guía en una lista si después podrías reordenar, filtrar o reintentar grupos.
4. **Deduplica y divide la selección.** Evita incluir dos veces la misma guía en una ejecución, de acuerdo con los identificadores definidos por el contrato de rastreo. Luego separa las guías en grupos de hasta 50.
5. **Envía cada grupo.** Usa `POST /v1/olva/track/batch`, la URL base de la API y el cuerpo exacto de la [documentación](/docs). Incluye `x-api-key` y configura la variable de entorno `MATHYU_API_KEY` en el entorno del job.
6. **Relaciona cada resultado con su pedido.** Lee los campos identificadores que especifique la respuesta documentada y compáralos con los datos de las guías guardados en tu sistema. Actualiza el pedido correspondiente; no supongas que el orden de los resultados coincide con el de la solicitud salvo que el contrato lo garantice.
7. **Registra la ejecución.** Guarda cuándo corrió el job, qué grupos procesó y cuáles tuvieron errores. Si una llamada falla, identifica el grupo pendiente y reintenta solo lo necesario, evitando duplicar actualizaciones ya confirmadas.

El punto clave para relacionar resultados con pedidos es mantener tu propio vínculo entre el identificador interno del pedido y los identificadores de guía, y usar los campos de correlación definidos por la respuesta oficial del lote. El nombre y la forma exacta de esos campos deben salir del contrato documentado; no se pueden deducir del endpoint ni del ejemplo de rastreo individual. Si la respuesta no devuelve el identificador que necesitas para una asociación inequívoca, confirma con la documentación cómo interpretar los resultados antes de actualizar pedidos automáticamente.

## Prueba de autenticación con una guía

Puedes comprobar la autenticación usando el ejemplo documentado de rastreo individual. Este comando consulta una guía de ejemplo; para una prueba operativa, utiliza datos de una guía válida de tu tienda. La key debe estar disponible en la variable de entorno `MATHYU_API_KEY`.

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/track" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"orderNumber":"1234567890","orderCode":"26"}'
```

Esta prueba usa `POST /v1/olva/track`; no envía varias guías ni sustituye la llamada al lote. Te sirve para verificar que el entorno del job puede leer la key y comunicarse con la API. Para implementar el lote, reemplaza la ruta por `/v1/olva/track/batch` y utiliza el JSON exacto de su documentación, no el cuerpo de rastreo individual.

## Qué guardar y cómo manejar errores

Guarda la fecha de consulta y los datos de tracking que tu sistema necesite, siguiendo los campos confirmados en la documentación. Mantén el estado de cada grupo de manera que puedas distinguir los que se procesaron correctamente de los que fallaron. Así una ejecución parcial no se confunde con una actualización completa de todos los pedidos.

Protege la API key: guárdala como variable de entorno o en el mecanismo de secretos de tu infraestructura, no en código público ni en registros visibles para compradores. Si el job registra errores, evita incluir el valor de la key. Para reintentos, conserva el grupo afectado y el resultado del intento anterior; no vuelvas a procesar todo el conjunto automáticamente si algunos grupos ya terminaron bien.

El lote devuelve información de tracking según la función del producto, pero los datos disponibles aquí no enumeran los estados posibles ni los campos de respuesta. Verifícalos antes de decidir qué texto verá el comprador o qué cambio hará tu tienda. No marques un pedido como entregado por una interpretación propia de un evento: aplica las reglas que hayas confirmado para los datos recibidos.

## Rastreo por lote o webhooks

| Necesidad | Opción | Consideración |
|---|---|---|
| Revisar varias guías en un horario fijo | Rastreo en lote | Hasta 50 guías por llamada; cada llamada consume una consulta. |
| Consultar una guía puntual | Rastreo individual | Usa `POST /v1/olva/track`. |
| Recibir avisos cuando cambie el estado | Webhooks de tracking | Requiere configurar una URL y validar la firma del aviso. |

La API también ofrece webhooks para avisar cuando cambian estados. Puedes evaluar esa opción junto con el job diario: el lote consulta las guías cuando corre tu tarea; los webhooks sirven para recibir avisos de cambios. Revisa en la [documentación](/docs) cómo crear suscripciones y validar la firma. No asumas que los webhooks reemplazan las comprobaciones que necesita tu proceso.

## Consultas y planes

Cada llamada a `POST /v1/olva/track/batch` consume una consulta, aunque incluya varias guías. El plan de Prueba ofrece 20 consultas al mes. El Básico cuesta S/ 25 al mes y ofrece consultas ilimitadas con uso razonable; el límite de uso razonable indicado es hasta 1.000 consultas por minuto por key. El Empresarial cuesta S/ 399 al mes e incluye lo del Básico, integración a medida, soporte dedicado y SLA. Revisa [precios](/pricing) para confirmar las condiciones antes de elegir un plan.

Olva API es un servicio de Mathyu's Solutions y no es Olva Courier ni está afiliado a Olva Courier. Para información del courier sobre un envío, consulta sus canales oficiales en [olvacourier.com](https://olvacourier.com). Para integrar la API, revisa la [documentación](/docs) y la guía de [rastreo de envíos Olva](/guias/rastrear-envios-olva-por-api).

## Preguntas frecuentes

### ¿Cuántas guías puedo consultar al día?
El límite indicado es de hasta 50 guías por llamada, no por día. Puedes ejecutar más llamadas y procesar varios grupos, según tu cuota y la configuración de tu job.

### ¿Cuántas consultas consume un grupo de 50 guías?
Una llamada al endpoint de lote consume una consulta. Si divides 120 guías en tres llamadas, consumes tres consultas.

### ¿La API programa el job diario?
No se indica esa función en los datos del producto. Programa la tarea en la infraestructura de tu tienda o en el servicio que uses para ejecutar procesos recurrentes.

### ¿Cuál es el JSON exacto para rastrear varias guías?
Consulta el esquema vigente de `POST /v1/olva/track/batch` en la [documentación](/docs). Los datos disponibles para esta guía no especifican el cuerpo ni los campos exactos de respuesta, así que no sería fiable inventar un ejemplo.

### ¿Cómo vinculo cada resultado al pedido correcto?
Guarda la relación entre el identificador interno del pedido y los identificadores de su guía. Al procesar la respuesta, usa los campos de correlación definidos en la documentación oficial del lote.
