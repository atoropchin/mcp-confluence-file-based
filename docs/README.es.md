# mcp-confluence-file-based

Otros idiomas: [English](../README.md), [Русский](README.ru.md), [中文](README.zh.md).

Este servidor MCP permite que un asistente de IA (en Cursor, Claude Desktop o cualquier herramienta compatible con MCP) lea y edite páginas de Confluence de forma segura — incluidas las páginas grandes y llenas de macros que normalmente se rompen.

Los equipos guardan requisitos, especificaciones y documentación de proyectos en Confluence. Cuando un asistente de IA trabaja con esas páginas directamente, suelen ocurrir dos problemas: las páginas grandes con tablas y macros se corrompen o se truncan, y la edición concurrente de un compañero puede sobrescribirse silenciosamente. Este servidor evita ambos. En lugar de pasar toda la página por el chat, guarda el cuerpo de la página — el formato interno de Confluence, storage XHTML — en un archivo local. El asistente edita ese archivo y lo publica de vuelta solo tras una comprobación de versión, de modo que el trabajo de nadie se pierde sin aviso.

Qué aporta en la práctica:

- **Páginas de cualquier tamaño.** El cuerpo de la página nunca inunda el contexto del chat, así que las tablas enormes y los documentos largos siguen siendo manejables.
- **El formato sobrevive.** Las tablas y las macros de Confluence (`ac:structured-macro`) se editan como archivos locales en lugar de ser reescritas por el modelo inline.
- **Sin sobrescrituras silenciosas.** Si alguien cambió la página mientras la editabas, la actualización se rechaza (`VersionMismatch`) — vuelve a leer la página y reaplica tus cambios.
- **Listo para entornos corporativos.** Creado para Confluence Data Center / On-Premise: autenticación con PAT, soporte de TLS autofirmado.

Si necesitas búsqueda amplia de solo lectura en Confluence Cloud, comentarios o integración con capacidades cloud de Atlassian, puede convenirte un servidor MCP más amplio.

## Flujo de ejemplo

En resumen: el asistente trae la página a un archivo XHTML local, edita y verifica ese archivo localmente, y lo publica de vuelta a través del servidor con una comprobación estricta de versión — el cuerpo de la página nunca viaja por el chat.

![Cómo fluye la edición de una página: el usuario pide al asistente de IA, el servidor MCP trae la página de Confluence a un archivo local, el asistente edita el archivo y el servidor la publica de vuelta con comprobación de versión](assets/workflow.es.svg)

1. El usuario se lo pide al asistente de IA en lenguaje natural, por ejemplo: «Actualiza la página de notas de la versión».
2. El asistente llama a la herramienta `get_confluence_page` con `pageId` o `pageUrl`.
3. El servidor MCP solicita la página a la API REST de Confluence.
4. Confluence devuelve los datos de la página: metadatos, la versión actual (digamos, 17) y el cuerpo en [storage XHTML](https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html) — el formato interno de páginas de Confluence.
5. El servidor guarda el cuerpo de la página en un archivo de caché local (`CONFLUENCE_CACHE_DIR` o el temporal del sistema).
6. Se confirma que el archivo de caché se guardó.
7. El asistente recibe `structuredContent` solo con metadatos y la ruta del archivo — por ejemplo `{ "pageId": "123", "version": 17, "bodyFile": "/.../mcpcfb-get-123-v17-....xhtml", "bodySha256": "..." }` — así el contexto del chat se mantiene pequeño sin importar el tamaño de la página.
8. El asistente edita solo el fragmento necesario en el archivo — una fila de `table`, un `ac:structured-macro`, un párrafo — sin reescribir toda la página inline.
9. El asistente relee el archivo y verifica el resultado por sí mismo (XML válido, macros intactas); los pasos 8–9 se repiten hasta completar la edición.
10. El asistente llama a `update_confluence_page` con la ruta `bodyFile` y `expectedVersion` (17); `create_confluence_page` funciona igual para páginas nuevas.
11. El servidor lee el archivo del cuerpo desde el disco.
12. El contenido del archivo queda cargado — los cuerpos de página se aceptan solo desde archivos locales, nunca desde parámetros inline de herramientas.
13. El servidor comprueba la versión de la página y publica el nuevo cuerpo en Confluence.
14. Confluence confirma la publicación: nueva versión 18.
15. El servidor devuelve la confirmación al asistente, por ejemplo `{ "pageId": "123", "currentVersion": 17, "version": 18, ... }`.
16. El asistente informa al usuario: listo, la nueva versión está publicada.

Si alguien cambió la página entre los pasos 7 y 13, la comprobación de versión falla y la actualización se rechaza con un error `VersionMismatch` — el asistente vuelve a leer la página y reaplica los cambios, así el trabajo de nadie se sobrescribe silenciosamente.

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

## Inicio rápido

1. **Consigue un token de Confluence.** Pide un Personal Access Token (PAT) a tu administrador de Confluence, o créalo tú mismo: en Confluence, abre tu perfil → **Personal Access Tokens** → crear token.
2. **Conecta el servidor a tu asistente de IA.** Copia el fragmento JSON de abajo en la configuración MCP de tu asistente (Cursor, Claude Desktop u otro cliente compatible con MCP) y rellena la URL de tu Confluence y el token. Se requiere Node.js 20+ instalado; si tienes dudas, pregunta a tu equipo de TI.
3. **Comprueba que funciona.** Pide al asistente: «Muéstrame esta página de Confluence: `<pega el enlace de una página>`». Debería obtener la página y describirla.

### Configuración en tiempo de ejecución (ENV)

- `CONFLUENCE_BASE_URL` (obligatoria) — URL raíz de tu instancia de Confluence, por ejemplo `https://confluence.example.com`.
- `CONFLUENCE_PAT` (obligatoria) — Personal Access Token con el que se autentica el servidor.
- `CONFLUENCE_INSECURE_TLS` — ponla en `true` solo para entornos confiables con TLS autofirmado.
- `CONFLUENCE_CACHE_DIR` — dónde se cachean localmente los cuerpos de página; trátala como sensible (por defecto, el temporal del sistema).
- `CONFLUENCE_TEXT_CONTENT_COMPAT` — ponla en `true` solo si tu asistente de IA ve resultados vacíos en llamadas exitosas (clientes MCP antiguos que no leen `structuredContent`).
- Todas las variables, valores por defecto y ejemplos prácticos: consulta la [referencia de configuración](configuration.md).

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

## Consideraciones de seguridad

El PAT permanece en variables de entorno y el servidor nunca lo escribe en disco. Los cuerpos de página en caché pueden contener contenido privado de Confluence — trata el directorio de caché como sensible. Las escrituras ocurren solo desde archivos locales y solo tras una comprobación de `expectedVersion`. Guía completa para operadores y modelo de amenazas: [SECURITY.md](../SECURITY.md).

## Documentación

- [README.md](../README.md)
- [README.ru.md](README.ru.md)
- [README.zh.md](README.zh.md)
- [Referencia de configuración](configuration.md)
- [Contratos de resultados de herramientas](contracts.md)
- [Solución de problemas](troubleshooting.md)
- [SECURITY.md](../SECURITY.md)
- [CONTRIBUTING.md](../CONTRIBUTING.md)
- [CHANGELOG.md](../CHANGELOG.md)
