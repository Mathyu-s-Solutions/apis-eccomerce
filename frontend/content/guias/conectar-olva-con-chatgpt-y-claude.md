---
title: "Olva MCP: conecta Olva Courier con ChatGPT, Claude y Codex"
description: "Olva MCP conecta Olva Courier con ChatGPT, Claude y Codex para rastrear hasta 50 guías por llamada, cotizar por ubigeo y registrar envíos."
site: "olva"
date: "2026-12-12"
updated: "2026-12-12"
keywords: ["olva mcp","conectar Olva Courier con ChatGPT","MCP de Olva para Claude","rastrear guías Olva en lote","API de Olva Courier"]
draft: false
---

Olva MCP conecta herramientas de IA como ChatGPT, Claude y Codex con funciones de Olva Courier, para que puedas pedir consultas en lenguaje natural. Puedes rastrear hasta 50 guías en una sola llamada, cotizar un envío por ubigeo, buscar agencias y registrar envíos desde la conversación. La conexión usa el servidor remoto de Mathyu's Solutions; no necesitas instalar un servidor MCP.

## ¿Qué es Olva MCP?

MCP, o Model Context Protocol, permite que una aplicación de IA se conecte con herramientas externas. En este caso, el servidor MCP de Olva expone funciones de rastreo, agencias, ubicaciones, cotización y registro de envíos. En vez de escribir una petición directa a la API, le pides a la IA que use la herramienta adecuada.

El servidor está en `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/mcp` y utiliza la API de Olva de Mathyu's Solutions. El servicio es independiente y no está afiliado a Olva Courier. Para conectarlo, necesitas una API key creada desde tu cuenta. La key autentica las operaciones: cada herramienta llama a un endpoint y consume la misma cuota que una llamada a la API. Conectarse y listar las herramientas no requiere key.

El MCP de Olva trabaja con la API de Olva. Hay también un servidor MCP general para todas las APIs en `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/mcp`; ese servidor usa una key de todas las APIs. En esta guía usamos el servidor específico de Olva.

## Qué puedes pedirle a la IA

Con la conexión activa, puedes solicitar tareas como rastrear una guía o varias, consultar agencias, revisar ubigeos, cotizar un envío o registrar uno. Por ejemplo: “Rastrea estas guías y resume el último estado de cada una” o “Cotiza un envío desde Lima a Arequipa con estos datos”. La IA debe contar con la información que le pidas usar, como los números de guía, los ubigeos o las características del paquete.

El rastreo por lote acepta hasta 50 guías en una llamada y cuenta como una consulta. Para una sola guía también puedes pedir su estado e historial de eventos. Las consultas de agencias y ubicaciones son gratuitas según los endpoints del producto; el rastreo y la cotización cuestan una consulta. Revisa los [precios](/pricing) para ver los planes disponibles y sus condiciones.

Ten presente la diferencia entre pedir información y realizar una operación. Rastrear o cotizar consulta datos; registrar un envío crea una operación real. Revisa los datos que la IA prepara antes de confirmar el registro.

## Conectar ChatGPT

La configuración descrita es para ChatGPT en la web. La opción de conectores requiere habilitar el modo desarrollador y depende del plan de ChatGPT. Los nombres de los menús pueden variar si cambia la interfaz.

1. Crea una API key en tu cuenta de Mathyu's Solutions. Trátala como una credencial privada; no la compartas en una conversación ni la publiques.
2. En ChatGPT, abre **Configuración → Aplicaciones y conectores → Configuración avanzada** y activa el **modo desarrollador**, si está disponible en tu plan.
3. Crea un conector nuevo. Usa como URL `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/mcp?key=TU_API_KEY`, reemplazando `TU_API_KEY` por tu key real.
4. Selecciona **Sin autenticación** para el conector. En este método, la key viaja como parte de la URL; protege esa URL igual que protegerías la propia key.
5. Guarda la configuración y prueba con una solicitud de consulta, por ejemplo, pedir que busque una agencia por distrito. Luego puedes pedir un rastreo o una cotización con los datos necesarios.

La conexión no hace que ChatGPT conozca tus guías o datos de envío automáticamente: debes incluirlos en la solicitud. Para registrar un envío, revisa remitente, destinatario, destino y paquete antes de autorizar la acción.

## Conectar Claude

El conector personalizado está disponible en claude.ai, Claude Desktop y móvil. La conexión se configura con la URL del MCP y la API key en la query.

1. Crea o copia tu API key desde tu cuenta de Mathyu's Solutions.
2. En Claude, entra a **Configuración → Conectores → Agregar conector personalizado**.
3. Pega la dirección `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/mcp?key=TU_API_KEY`, sustituyendo `TU_API_KEY` por tu credencial.
4. Guarda el conector y comprueba que Claude pueda mostrar o usar las herramientas disponibles.
5. Pide una tarea concreta, como rastrear una guía o consultar agencias. Para cotizar, proporciona los ubigeos de origen y destino, además de los datos que solicite la herramienta.

La key dentro de una URL puede quedar visible en la configuración del conector. No pegues la URL en espacios públicos. Si crees que la key se expuso, gestiona una nueva desde tu cuenta.

## Conectar Codex

Codex CLI y la extensión pueden usar un servidor MCP remoto configurado en `~/.codex/config.toml`. A diferencia de los conectores que reciben la key en la URL, esta configuración permite tomarla de una variable de entorno.

1. Crea una API key y configúrala en tu entorno con el nombre `MATHYU_API_KEY`.
2. En `~/.codex/config.toml`, agrega el servidor `mcp_servers.olva`.
3. Configura la URL como `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/mcp` y el campo `bearer_token_env_var` como `MATHYU_API_KEY`.
4. Guarda el archivo y reinicia o vuelve a abrir Codex para que cargue el servidor.
5. Pídele que rastree, cotice o busque una agencia. Para una operación que registra un envío, confirma los datos y la acción antes de ejecutarla.

Codex utiliza la variable de entorno indicada como token de autorización. No escribas la key directamente en un archivo de configuración que puedas compartir o subir a un repositorio.

## Claude Code, Cursor y VS Code

También puedes conectar otros clientes MCP. En Claude Code, el transporte indicado es HTTP; el comando de alta usa el nombre `olva`, la URL del servidor y una cabecera `x-api-key` con tu credencial. En Cursor, la configuración va en `~/.cursor/mcp.json`; en VS Code, en `.vscode/mcp.json`. Para estos dos clientes, agrega la URL del MCP de Olva y la cabecera `x-api-key` con tu API key.

Los pasos exactos de edición dependen de la versión del cliente. Consulta la guía de [configuración MCP](/mcp) para los detalles de cada aplicación. En todos los casos, mantén tu key fuera de archivos públicos y verifica que el cliente haya cargado las herramientas antes de pedir operaciones.

## Ejemplos de uso por API

El MCP evita construir a mano las solicitudes HTTP. Si prefieres llamar a la API directamente, estos ejemplos muestran el formato documentado. Antes de ejecutarlos, configura tu API key en la variable de entorno `MATHYU_API_KEY`.

### Rastrear una guía

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/track" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"orderNumber":"1234567890","orderCode":"26"}'
```

### Cotizar por ubigeo

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/quote" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"origin":"150101","destination":"040101","shipmentType":1,"weight":0.5}'
```

Para conocer los ubigeos disponibles, puedes pedirlos mediante MCP o consultar el catálogo de ubicaciones de la [documentación](/docs). No deduzcas un ubigeo a partir del nombre de una ciudad sin comprobarlo.

### Registrar un envío

El registro necesita datos completos del remitente, destinatario, destino y paquete. Este ejemplo de Lima a una tienda de Arequipa crea un envío real y usa el pago por PagoEfectivo. No lo ejecutes como prueba si no quieres registrar el envío.

```bash
curl -X POST "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/olva/shipments" \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H "content-type: application/json" \
  -d '{"origin":"43","payment":"pagoefectivo","sender":{"documentType":"ruc","document":"20123456789","firstNames":"MI TIENDA SAC","phone":"987654321","email":"ventas@mitienda.pe"},"recipient":{"documentType":"dni","document":"12345678","firstNames":"MARIA","lastName":"PEREZ GOMEZ","phone":"912345678"},"destination":{"type":"store","officeId":"500"},"package":{"weightKg":1.5,"lengthCm":30,"widthCm":20,"heightCm":10,"categoryId":227,"declaredValue":120}}'
```

El servicio devuelve el pedido de preventa y el rótulo se obtiene con el endpoint de descarga documentado. Antes de usar este tipo de integración en una tienda, valida el flujo completo y los datos del paquete. Los endpoints y sus campos están descritos en la [documentación](/docs).

## Límites, costos y seguridad

Las operaciones MCP tienen el mismo costo en consultas y los mismos límites que las llamadas a los endpoints correspondientes. Por ejemplo, rastrear una guía y cotizar cuestan una consulta cada uno; una llamada de rastreo por lote, con hasta 50 guías, cuesta una consulta. Agencias, catálogo de ubigeos y descarga del rótulo figuran como gratuitos en los datos del producto.

El plan de Prueba es gratuito e incluye 20 consultas al mes. Básico cuesta S/ 25 al mes y ofrece consultas ilimitadas con uso razonable; el límite indicado para esos planes es hasta 1.000 consultas por minuto por key. Empresarial cuesta S/ 399 al mes e incluye lo del Básico, integración a medida, soporte dedicado y SLA. Confirma los detalles vigentes en [precios](/pricing).

La autenticación de la API usa el header `x-api-key`; también se admite `Authorization: Bearer`. En los conectores de ChatGPT y Claude descritos aquí, la key se pasa en la URL. El servidor MCP usa Streamable HTTP sin sesiones: acepta solicitudes JSON-RPC por POST; una petición GET responde 405. No intentes comprobarlo abriendo la URL en el navegador.

## Preguntas frecuentes

### ¿Olva MCP es una herramienta oficial de Olva Courier?

No. Es una conexión de Mathyu's Solutions con su API de Olva y no implica afiliación con Olva Courier.

### ¿Puedo rastrear decenas de guías de una vez?

Sí. El endpoint de lote admite hasta 50 guías en una llamada y consume una consulta. Puedes pedirle a la IA que rastree ese conjunto y resuma los resultados.

### ¿Conectarse al MCP consume consultas?

Conectarse y listar herramientas no necesita key. Las consultas se consumen cuando una herramienta llama a un endpoint, de acuerdo con el costo de ese endpoint.

### ¿Registrar un envío es solo una simulación?

No. Registrar un envío crea una operación real. Revisa cuidadosamente los datos y el método de pago antes de pedirle a la IA que lo registre.
