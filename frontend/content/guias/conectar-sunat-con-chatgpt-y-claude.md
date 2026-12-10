---
title: "SUNAT MCP: conecta ChatGPT, Claude y Codex a SUNAT"
description: "Conecta SUNAT MCP con ChatGPT, Claude o Codex para consultar RUC, DNI, tipo de cambio y SIRE, y probar boletas antes de emitir en producción."
site: "sunat"
date: "2026-12-10"
updated: "2026-12-10"
keywords: ["sunat mcp","conectar SUNAT con ChatGPT","MCP SUNAT para Claude","consultar RUC con inteligencia artificial","emitir boleta electrónica con IA"]
draft: false
---

SUNAT MCP te permite conectar ChatGPT, Claude o Codex con SUNAT y pedirle a la IA consultas como RUC, DNI, tipo de cambio y SIRE. También puedes solicitar la emisión de comprobantes electrónicos; prueba primero con tu empresa en beta y confirma los datos antes de operar en producción.

El servidor MCP de SUNAT API es remoto: no tienes que instalar un programa para conectarlo. La conexión usa las herramientas de la API con tu propia key, así que las consultas consumen la misma cuota y las acciones de emisión o anulación pueden tener efectos reales. SUNAT API es un servicio de Mathyu's Solutions; no pertenece a SUNAT ni al Estado peruano.

## Qué puedes hacer con SUNAT MCP

Una vez conectado, puedes pedirle a la IA que use funciones disponibles en la API, en vez de copiar manualmente cada dato entre una conversación y tu sistema. Por ejemplo, puedes solicitar una consulta de RUC, revisar el tipo de cambio para una fecha o consultar los registros de compras y ventas de un periodo en SIRE.

También puedes pedir una factura, boleta, nota de crédito o débito. La API puede devolver el estado del comprobante y enlaces al XML firmado, la constancia de SUNAT (CDR) y el PDF. Que la IA pueda iniciar una operación no significa que debas confiarle datos sin revisarlos: verifica los campos y el resultado antes de continuar con procesos de tu tienda.

El servidor MCP de SUNAT usa esta dirección:

`https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/sunat/mcp`

La conexión es por Streamable HTTP. No hace falta una key para conectarse y listar las herramientas; sí se necesita una key para ejecutar consultas y operaciones. La API procesa solicitudes MCP mediante POST con JSON-RPC; una petición GET responde 405.

## Antes de conectar

1. Crea una cuenta y una API key desde el panel de Mathyu's Solutions. La key autentica las llamadas; no la pegues en conversaciones, repositorios públicos ni documentación compartida.
2. Registra tu empresa emisora desde el panel. Puedes empezar en beta y emitir comprobantes de prueba contra SUNAT beta sin certificado ni cobro por esos comprobantes de prueba.
3. Elige el cliente de IA y configura el servidor. Los menús pueden variar según el producto, su versión y tu plan.
4. Conecta el servidor y prueba primero una consulta de solo lectura, como una consulta de RUC o el tipo de cambio.

Para ver las instrucciones vigentes por cliente, revisa la [guía del servidor MCP](/mcp) y la [documentación](/docs).

## Conectar ChatGPT, Claude o Codex

### ChatGPT en la web

En ChatGPT, abre Configuración, luego Aplicaciones y conectores y Configuración avanzada; activa el modo desarrollador si está disponible en tu plan. Crea un conector con la dirección del servidor MCP de SUNAT y añade tu key al final como parámetro `?key=TU_API_KEY`. En esta configuración, el método de autenticación indicado es «Sin autenticación»: la key se envía en la URL.

Reemplaza `TU_API_KEY` por tu key real al configurar el conector. Como esa URL contiene un secreto, guárdala solo en la configuración privada del conector y evita compartir capturas o enlaces que la muestren.

### Claude

En claude.ai, Claude Desktop o móvil, entra a Configuración, abre Conectores y elige Agregar conector personalizado. Pega la dirección MCP de SUNAT con el parámetro `?key=TU_API_KEY`, sustituyendo el texto por tu key. Igual que en ChatGPT, protege la URL: quien obtenga la key podría usar tu cuota.

### Codex

En Codex CLI o la extensión, configura un servidor llamado `sunat` en `~/.codex/config.toml`. La URL es `https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/sunat/mcp` y la opción `bearer_token_env_var` debe apuntar a `MATHYU_API_KEY`. Guarda la key en esa variable de entorno antes de iniciar Codex; no escribas el secreto directamente en el archivo de configuración.

También se puede conectar Claude Code, Cursor o VS Code usando la URL del servidor y una cabecera `x-api-key`, según la configuración de cada cliente. En la guía de [MCP](/mcp) están los pasos específicos. Para conectar otras APIs de Mathyu's Solutions existe un servidor MCP general, pero para esta guía usa el de SUNAT.

## Consultar RUC, DNI, tipo de cambio y SIRE

Después de conectar, formula una solicitud concreta e indica el dato y periodo que quieres consultar. Por ejemplo: «Consulta el RUC 20100066603 y dime la razón social, estado y condición» o «Dame el tipo de cambio SBS para el 2026-12-10».

La consulta de RUC devuelve datos del padrón reducido que SUNAT publica, como razón social, estado, condición y domicilio fiscal cuando está disponible. Antes de usar el resultado para aprobar una compra, valida que el RUC corresponda al negocio o persona con la que estás tratando. La consulta de DNI solo está disponible para personas que tienen RUC; no asumas que encontrará a cualquier titular de DNI.

Para SIRE, especifica el periodo en formato `AAAAMM`. Puedes pedir las compras del periodo o las ventas del periodo: la API relaciona compras con RCE y ventas con RVIE. Por ejemplo, formula «Consulta las compras de SIRE del periodo 202611» o «Consulta las ventas de SIRE del periodo 202611». Revisa el periodo antes de analizar el resultado; la IA no sustituye la verificación de tus registros.

El tipo de cambio disponible es el de SBS y puedes indicar la fecha que necesitas. La API también ofrece la ruta [tipo de cambio SBS](/tipo-de-cambio). Para RUC, DNI y SIRE, consulta la [documentación](/docs) para conocer los datos de respuesta y las cuotas de tu plan. Las consultas incluidas dependen del plan; en el plan gratis cuentan como una consulta.

## Probar la emisión de una boleta en beta

Antes de pedirle una emisión a la IA, comprueba que la empresa emisora esté registrada en beta y que estás trabajando con datos de prueba. En beta no se cobra la emisión de comprobantes; aun así, verifica que el cliente, la serie, los productos, las cantidades y los importes sean los que quieres probar.

Si prefieres comprobar la API directamente antes de usar MCP, este ejemplo completo emite una boleta de prueba. La variable `MATHYU_API_KEY` debe contener tu key, y tu empresa debe estar en beta:

```bash
curl -X POST 'https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/sunat/documents' \
  -H "x-api-key: $MATHYU_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"documento":"boleta","serie":"B001","cliente_tipo_de_documento":"1","cliente_numero_de_documento":"75413811","cliente_denominacion":"NOMBRE DEL CLIENTE","items":[{"descripcion":"Polo","cantidad":"2","valor_unitario":"42.372881"}],"total":"100.00"}'
```

El ejemplo usa los campos de emisión aceptados por la API. Cambia los datos de prueba por datos correctos para tu entorno; no uses la identidad de ejemplo para una venta real. Una factura, a diferencia de una boleta, normalmente se emite a un cliente con RUC, salvo operaciones de exportación.

La respuesta incluye `success`, `message` y `payload`. Al emitir, revisa `payload.estado`: puede ser `PENDIENTE`, `ACEPTADO`, `RECHAZADO` o `ANULADO`. Si queda `PENDIENTE`, todavía no hay respuesta de SUNAT; la API vuelve a consultar. No interpretes una solicitud enviada como comprobante aceptado. Revisa el estado y, cuando corresponda, descarga y conserva el XML, CDR y PDF.

## Pasar de beta a producción

La beta sirve para familiarizarte con el flujo y comprobar los datos sin certificado ni cuota por comprobante de prueba. Para producción, registra las credenciales SOL y sube el certificado de tu empresa desde la configuración correspondiente. La empresa debe quedar lista para producción antes de enviar comprobantes reales.

Antes de habilitar una operación real, confirma el ambiente y revisa los datos que la IA vaya a enviar: tipo de documento, serie, cliente, moneda, descripción, cantidad, precio y total. Para una factura verifica especialmente el RUC del cliente. El campo `total`, cuando se envía, se compara con el importe calculado por la API.

Las herramientas MCP llaman a los mismos endpoints de la API y usan la misma cuota. Consultar RUC, DNI o SIRE puede consumir consultas del plan; emitir, comunicar bajas y crear guías son operaciones que debes tratar como acciones de producción si la empresa está configurada en ese ambiente. Consulta los [precios y planes](/pricing) antes de integrar un flujo frecuente. No compartas tu key con usuarios que no deban usar la cuota de tu cuenta.

## Preguntas frecuentes

### ¿SUNAT MCP funciona sin instalar un servidor en mi computadora?

Sí. El servidor MCP de SUNAT API es remoto y se conecta por HTTP. Configura la URL en un cliente compatible; el cliente debe tener disponible la función de conectar servidores MCP.

### ¿Conectar MCP consume cuota?

Conectarse y listar herramientas no requiere key. Al ejecutar una herramienta, se llama a la API con tu key y se aplica la cuota y los límites de tu plan. En el plan gratis, las consultas cuentan como una.

### ¿Puedo emitir comprobantes con ChatGPT, Claude o Codex?

Puedes pedir emisiones mediante las herramientas MCP. Primero prueba con tu empresa en beta; en producción, revisa cuidadosamente cada dato y el estado que devuelve SUNAT API antes de considerar terminado el trámite.

### ¿La consulta de DNI encuentra a cualquier persona?

No. El endpoint de DNI devuelve datos de personas que tienen RUC. Para detalles de campos y respuestas, revisa la [documentación](/docs).
