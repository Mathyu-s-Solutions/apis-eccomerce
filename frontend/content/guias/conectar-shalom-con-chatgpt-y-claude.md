---
title: "Shalom MCP: conecta Shalom con ChatGPT, Claude y Codex"
description: "Shalom MCP conecta Shalom con ChatGPT, Claude o Codex para rastrear guías, buscar agencias y cotizar desde una conversación, sin instalar un servidor."
site: "shalom"
date: "2026-12-08"
updated: "2026-12-12"
keywords: ["Shalom MCP","conectar Shalom con ChatGPT","Shalom API Claude","MCP Shalom Codex","rastrear guías Shalom con IA"]
draft: false
---

Shalom MCP te permite conectar Shalom con ChatGPT, Claude o Codex y pedirle a la IA que rastree guías, busque agencias o cotice envíos. Solo necesitas una API key de Mathyu's APIs y la URL del servidor MCP; no tienes que instalar un servidor en tu computadora.

## Qué es Shalom MCP

MCP, o Model Context Protocol, es una forma de conectar un asistente de IA con herramientas externas. En este caso, el servidor MCP de Shalom permite que ChatGPT, Claude o Codex use funciones de Shalom API desde una conversación. La URL del servidor es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/mcp`.

Shalom API es un servicio de Mathyu's Solutions; no es Shalom Empresarial ni está afiliado a Shalom. La API ofrece herramientas para rastrear envíos, encontrar agencias, cotizar y crear guías con una cuenta de Shalom Pro conectada. La IA no reemplaza tu criterio: revisa los datos que devuelve y confirma cualquier operación que pueda registrar un envío real.

Conectarse y mostrar la lista de herramientas no consume consultas ni requiere una key. Cuando la IA ejecuta una herramienta, esta llama a un endpoint de la API con tu key. Por eso, las consultas descuentan de la misma cuota que si usaras la API directamente y aplican los mismos límites.

## Qué puedes pedirle a la IA

Puedes escribir tus solicitudes en lenguaje natural. Por ejemplo, puedes pedirle que consulte el estado de una guía si le proporcionas el número y la clave, o que busque agencias en un departamento o cerca de una ubicación. También puedes pedir una cotización entre dos agencias e indicar si quieres transporte aéreo o entrega a domicilio.

Si conectaste una cuenta de Shalom Pro, puedes pedirle que cotice una guía antes de crearla y que registre el envío cuando ya hayas revisado la información. La creación de una guía es una operación real. También puedes solicitar el rótulo y el ticket en PDF de una guía creada mediante la API.

Prueba con instrucciones concretas, por ejemplo:

- “Busca agencias de Shalom en Arequipa”.
- “Cotiza un envío aéreo entre las agencias 220 y 7”.
- “Rastrea la guía 12345678 con la clave AB12”.
- “Cotiza este paquete antes de crear la guía”.

Para rastrear, debes tener el número de guía y la clave, salvo que se consulte una guía mediante su identificador interno. Para cotizar o crear un envío, especifica los datos de ruta y paquete que te pida el asistente. Si la IA no tiene suficiente información, pídele que te indique qué dato falta; no asumas que completará correctamente los datos del destinatario.

## Conectar Shalom MCP

Antes de empezar, crea una API key desde tu panel de Mathyu's APIs. Usa una key exclusiva para el asistente de IA: así puedes identificar el uso de esa conexión sin mezclarlo con otras integraciones. No la compartas en conversaciones, capturas ni repositorios. En ChatGPT y en el conector personalizado de Claude, la key forma parte de la URL; trata esa URL como una credencial y no la publiques.

### ChatGPT en la web

La disponibilidad del modo desarrollador depende del plan de ChatGPT. Para configurar el conector:

1. Abre **Configuración → Aplicaciones y conectores → Configuración avanzada** y activa el modo desarrollador.
2. Crea un conector y pega esta URL; reemplaza `TU_API_KEY` por la key que generaste:

   `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/mcp?key=TU_API_KEY`

3. Selecciona **Sin autenticación** y guarda el conector.
4. Abre una conversación y prueba con una consulta que no cree una guía, como buscar agencias o cotizar.

La key se envía en la URL porque este flujo de ChatGPT pide una URL, no una cabecera de autenticación. No pegues la URL completa en un lugar público.

### Claude en claude.ai, Desktop o móvil

En Claude, entra a **Configuración → Conectores → Agregar conector personalizado**. Pega esta URL y cambia `TU_API_KEY` por tu key:

`https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/mcp?key=TU_API_KEY`

Guarda el conector y prueba una consulta de lectura, como una búsqueda de agencias. La conexión usa el servidor remoto de Mathyu's APIs; no necesitas instalar un programa MCP local para este conector.

### Codex CLI y extensión

Codex recibe la dirección del servidor y el nombre de una variable de entorno que contiene la key. Primero, configura esa variable en tu terminal con la key que creaste:

```sh
export MATHYU_API_KEY='TU_API_KEY'
```

Luego, agrega este bloque a `~/.codex/config.toml`:

```toml
[mcp_servers.shalom]
url = "https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom/mcp"
bearer_token_env_var = "MATHYU_API_KEY"
```

Reemplaza `TU_API_KEY` en el comando por el valor real. La variable debe estar disponible en el entorno desde el que ejecutas Codex. La configuración no pone la key directamente en la URL.

La guía oficial de conexión también está en [MCP](/mcp). Si usas Cursor, VS Code o Claude Code, revisa allí los pasos específicos de cada cliente.

## Cómo usarlo con cuidado

Empieza con acciones de consulta. Pide una búsqueda de agencias, una cotización o el rastreo de una guía conocida y revisa que la respuesta corresponda con el envío o la ruta que querías consultar. La herramienta llama a la API usando tu key y consume la cuota aplicable a esa función.

Antes de pedir que cree una guía, confirma con la IA los datos de origen y destino, el tamaño del paquete y la información del destinatario. Pídele que te muestre lo que va a registrar y verifica esos datos antes de dar la instrucción final. Crear la guía no es una simulación: el endpoint registra un envío con la cuenta de Shalom Pro conectada. La cotización de una guía, en cambio, permite consultar el flete sin crearla.

Ten en cuenta cómo funciona el rastreo. Desde el 30 de noviembre de 2026, Shalom pide iniciar sesión para rastrear, y la API lo hace por su lado: puedes rastrear cualquier guía con su número y clave, aunque no la hayas creado con la API. Las guías creadas con `POST /v1/shalom/shipments` se consultan primero con la cuenta de Shalom Pro que las creó, que debe seguir conectada; en ese caso, la respuesta muestra la etapa actual, no la hora de cada movimiento. Si Shalom frena por un momento las consultas automáticas, la consulta puede responder con un error 503 que indica cuándo reintentar.

La API tiene un plan de prueba gratuito de 20 consultas al mes. El plan Básico cuesta S/ 25 al mes e incluye consultas ilimitadas con uso razonable; para Shalom, el límite indicado es 60 rastreos o cotizaciones por minuto. Revisa los [precios](/pricing) antes de elegir un plan, porque las funciones disponibles para crear guías dependen del plan y de la cuenta de Shalom Pro conectada.

## Preguntas frecuentes

### ¿Shalom MCP funciona sin instalar un servidor?

Sí. El servidor MCP es remoto y se conecta mediante una URL. Configuras esa URL en el cliente compatible; no tienes que instalar el servidor en tu equipo.

### ¿Conectarse a MCP consume consultas?

No. Conectarse y listar las herramientas no requiere key ni consume consultas. Usar una herramienta sí utiliza tu API key y cuenta para la cuota correspondiente.

### ¿La IA puede crear una guía de Shalom?

Sí, si tienes conectada una cuenta de Shalom Pro y solicitas la creación. Es un registro real: verifica la ruta y los datos del destinatario y confirma antes de ejecutarlo.

### ¿Por qué una guía puede no aparecer en el rastreo?

Lo más común es que el número de guía o la clave no coincidan: revisa los dos. Si la guía se creó con la API, la cuenta de Shalom Pro que la creó debe seguir conectada. Si Shalom está frenando las consultas automáticas, la respuesta es un 503 temporal; revisa el estado del servicio y vuelve a intentar más tarde.
