# mcp-confluence-file-based

Otros idiomas: [English](../README.md), [Русский](README.ru.md), [中文](README.zh.md).

Este servidor MCP está diseñado para leer y editar de forma segura páginas grandes de Confluence en storage XHTML. En lugar de enviar todo el `body.storage.value` directamente al contexto del LLM, el servidor guarda el cuerpo XHTML en un archivo local y devuelve al modelo solo los metadatos y la ruta del archivo.

Este flujo basado en archivos reduce el riesgo de desbordar el contexto, facilita el trabajo con tablas grandes y `ac:structured-macro`, y disminuye la probabilidad de romper accidentalmente XML o macros durante las actualizaciones de páginas. Las escrituras se realizan únicamente desde archivos XHTML locales y se protegen con una comprobación de `expectedVersion` para evitar sobrescrituras silenciosas durante ediciones concurrentes.

El enfoque es especialmente útil para Confluence Data Center / On-Premise y entornos corporativos donde son habituales PAT, TLS autofirmado y páginas complejas con muchas macros. Si necesitas búsqueda amplia de solo lectura en Confluence Cloud, comentarios o integración con capacidades cloud de Atlassian, puede convenirte un servidor MCP más amplio.

## Flujo principal

1. El cliente MCP llama a una herramienta, por ejemplo `get_confluence_page`, con `pageId` o `pageUrl`.
2. El servidor obtiene los datos de la página desde la API REST de Confluence.
3. Para operaciones de lectura, el storage XHTML se guarda en la caché local (`CONFLUENCE_CACHE_DIR` o el directorio temporal del sistema), y `structuredContent` de la respuesta devuelve metadatos más una ruta `bodyFile`.
4. El LLM lee y edita XHTML en archivos locales en lugar de trabajar con cargas inline.
5. Para escrituras, el cliente llama a `update_confluence_page` o `create_confluence_page` con una ruta local `bodyFile` (`update_confluence_page` también requiere `expectedVersion`).

Cada llamada a una herramienta devuelve solo JSON. En caso de éxito, `structuredContent` es un objeto plano que coincide con el `outputSchema` de la herramienta, y el arreglo `content` siempre está vacío. En caso de error, el resultado tiene `isError: true` y `structuredContent` es `{ "error": { "code", "message" } }`, donde `code` es uno de `InvalidParams`, `VersionMismatch`, `FileError`, `UpstreamError` o `InternalError`.

### Ejemplo de extremo a extremo

```text
1) get_confluence_page(pageId="123")
   -> structuredContent: {
        "pageId": "123",
        "version": 17,
        "bodyFile": "/.../mcpcfb-get-123-v17-....xhtml",
        "bodySha256": "..."
      }

2) Edita ese archivo XHTML localmente (preservando storage XHTML/macros válidos)

3) update_confluence_page(
     pageId="123",
     bodyFile="/.../mcpcfb-get-123-v17-....xhtml",
     expectedVersion=17
   )
   -> structuredContent: { "pageId": "123", "currentVersion": 17, "version": 18, ... }
```

Si la versión de Confluence cambió mientras tanto, la actualización se rechaza con un error `VersionMismatch`; vuelve a leer la página y reaplica los cambios.

## Por qué storage XHTML en un archivo

- Referencia del formato storage de Confluence: [Confluence Storage Format (Atlassian)](https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html)
- Este MCP guarda cuerpos XHTML grandes en archivos locales para que el modelo pueda inspeccionar y editar fragmentos específicos como `table`, `tr` y `ac:structured-macro` sin cargar todo el cuerpo de la página en el contexto del chat.

## Herramientas

| Herramienta | Descripción |
| --- | --- |
| `add_confluence_page_labels` | Agrega etiquetas a una página de forma idempotente. |
| `create_confluence_page` | Crea una página desde un archivo local storage XHTML `bodyFile`. |
| `get_confluence_page` | Obtiene una página y guarda su cuerpo en un archivo local `bodyFile`. |
| `list_confluence_child_pages` | Lista las páginas hijas directas. |
| `list_confluence_page_attachments` | Lista metadatos de adjuntos de una página (hasta 100, sin binarios ni URLs de descarga). |
| `list_confluence_page_labels` | Lista las etiquetas de una página. |
| `list_confluence_pages` | Lista páginas mediante filtros estructurados de allowlist (space, fechas, título, etiqueta, parent/ancestor) con CQL generado por el servidor. |
| `move_confluence_page` | Mueve una página bajo un nuevo padre con comprobación estricta de versión. |
| `remove_confluence_page_labels` | Elimina etiquetas de una página de forma idempotente. |
| `update_confluence_page` | Actualiza una página desde un archivo local `bodyFile` con comprobación estricta de versión. |
| `upload_confluence_page_attachment` | Sube un archivo local como adjunto de página, creándolo o generando una nueva versión de un filename existente. |

## Configuración en tiempo de ejecución (ENV)

| Variable | Obligatoria | Descripción |
| --- | --- | --- |
| `CONFLUENCE_BASE_URL` | Sí | URL base, por ejemplo `https://confluence.example.com`. |
| `CONFLUENCE_PAT` | Sí | Personal Access Token de Confluence. |
| `CONFLUENCE_INSECURE_TLS` | No | Usa `yes`, `true` o `1` solo en entornos confiables con TLS autofirmado. Cualquier otro valor (o ausencia de la variable) se interpreta como `false` (se registra una advertencia al iniciar). |
| `CONFLUENCE_CACHE_DIR` | No | Ruta absoluta para los archivos storage XHTML en caché. |
| `CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS` | No | Intervalo de limpieza de caché en milisegundos. Por defecto es `60000`. |
| `CONFLUENCE_BODY_FILE_MAX_BYTES` | No | Límite simétrico de archivos body (lectura/escritura), en bytes. El valor por defecto `0` no aplica hard cap (operator opt-in). |
| `CONFLUENCE_MAX_TOTAL_PAGES` | No | Límite duro del total de resultados devueltos por las herramientas de listado paginadas (`list_confluence_child_pages`, `list_confluence_pages`). Por defecto `5000`. |
| `CONFLUENCE_MAX_TOTAL_CHILD_PAGES` | No | Alias obsoleto de `CONFLUENCE_MAX_TOTAL_PAGES`. Si se definen ambas, tiene prioridad `CONFLUENCE_MAX_TOTAL_PAGES`. |
| `CONFLUENCE_ATTACHMENT_MAX_BYTES` | No | Tamaño máximo de archivo en bytes aceptado por `upload_confluence_page_attachment`. Por defecto `5242880` (5 MiB). |

## Configuración del cliente

### npx (recomendado)

```json
{
  "mcpServers": {
    "confluence": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "mcp-confluence-file-based"],
      "env": {
        "CONFLUENCE_BASE_URL": "https://confluence.example.com",
        "CONFLUENCE_PAT": "YOUR_PAT",
        "CONFLUENCE_INSECURE_TLS": "false",
        "CONFLUENCE_CACHE_DIR": "/tmp/mcp-confluence-cache",
        "CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS": "60000"
      }
    }
  }
}
```

### Ejecución local desde fuentes

```bash
npm ci
npm start
```

Requiere Node.js `>=20`.

Para una configuración explícita del cliente, ejecuta `dist/server.js` con `node` y pasa los mismos valores ENV.

## Arquitectura

- `dist/server.js` - entrypoint de runtime (compilado desde TypeScript).
- `src/*.ts` - implementación principal en TypeScript.
- `dist/` - artefactos runtime compilados desde TS.

## Consideraciones de seguridad

- Mantén `CONFLUENCE_PAT` solo en variables de entorno.
- Usa `CONFLUENCE_INSECURE_TLS=yes/true/1` únicamente en entornos privados confiables; cualquier otro valor se interpreta como `false`.
- Trata los archivos de caché como sensibles porque pueden contener datos privados de Confluence.
- `create/update` leen los cuerpos de página solo desde archivos locales, no desde parámetros inline de herramientas.
- La política por defecto no impone hard cap para body-files (`CONFLUENCE_BODY_FILE_MAX_BYTES=0`); el operador puede establecer un límite explícito.
- `update_confluence_page` y `move_confluence_page` requieren `expectedVersion` y bloquean escrituras con versiones no coincidentes.
- Consulta [SECURITY.md](../SECURITY.md) para notas detalladas de operación.

## Documentación

- [README.md](../README.md)
- [README.ru.md](README.ru.md)
- [README.zh.md](README.zh.md)
- [SECURITY.md](../SECURITY.md)

