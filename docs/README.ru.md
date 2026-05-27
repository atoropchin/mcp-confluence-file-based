# mcp-confluence-file-based

Другие языки: [English](../README.md), [Español](README.es.md), [中文](README.zh.md).

Этот MCP-сервер спроектирован для безопасного чтения и редактирования больших Confluence-страниц в storage XHTML. Вместо передачи полного `body.storage.value` напрямую в контекст LLM сервер сохраняет XHTML-тело в локальный файл и возвращает модели только метаданные и путь к нему.

Такой file-based flow снижает риск переполнения контекста, помогает работать с большими таблицами и `ac:structured-macro`, а также уменьшает вероятность случайно повредить XML/макросы при обновлении страницы. Запись выполняется только из локального XHTML-файла и защищается проверкой `expectedVersion`, чтобы избежать silent overwrite при конкурентных правках.

Подход особенно полезен для Confluence Data Center / On-Premise и корпоративных контуров, где часто используются PAT, self-signed TLS и сложные страницы с макросами. Если нужен широкий read-only поиск по Confluence Cloud, комментарии или интеграция с облачными возможностями Atlassian, может подойти более широкий MCP-сервер.

## Основной сценарий работы

1. LLM (через MCP-клиент) вызывает инструмент, например `get_confluence_page`, передавая `pageId` или `pageUrl`.
2. MCP получает запрос и обращается к Confluence REST API.
3. Если операция — чтение страницы, MCP сохраняет XHTML-тело в cache-директорию (из `CONFLUENCE_CACHE_DIR` или в системный temp-каталог по умолчанию) и формирует ответ с метаданными и `BodyFile` вместо инлайн-контента.
4. LLM читает файл по пути `BodyFile`, анализирует нужные блоки и при необходимости готовит новый XHTML в локальный файл.
5. Для записи LLM вызывает `update_confluence_page` (или `create_confluence_page`) с путем к файлу (`newContentFile` / `bodyStorageFile`), а MCP выполняет запись в Confluence с защитными проверками (включая `expectedVersion`).

## Почему storage XHTML хранится в файле

- Справка по формату Confluence: [Confluence Storage Format (Atlassian)](https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html)
- Подход этого MCP: не передавать большие XHTML-тела inline в чат-контекст, а сохранять их в локальный файл и работать с отдельными блоками (`table`, `tr`, `ac:structured-macro`), чтобы снизить риск повреждения XML/макросов и переполнения контекста.

## Инструменты

| Инструмент | Описание |
| --- | --- |
| `get_confluence_page` | Получение страницы Confluence с сохранением тела в cache-директорию (`CONFLUENCE_CACHE_DIR` или системный temp по умолчанию). |
| `list_confluence_child_pages` | Получение списка прямых дочерних страниц по родительской странице. |
| `create_confluence_page` | Создание новой страницы Confluence из переданного XHTML-файла. |
| `update_confluence_page` | Обновление существующей страницы Confluence с проверкой версии. |
| `move_confluence_page` | Перемещение страницы Confluence под нового родителя (со строгой проверкой `expectedVersion`, как в update). |
| `list_confluence_page_labels` | Получение списка текущих меток страницы Confluence. |
| `add_confluence_page_labels` | Добавление меток на страницу (идемпотентно). |
| `remove_confluence_page_labels` | Удаление меток со страницы (идемпотентно). |

## Runtime Configuration (ENV)

| Переменная | Обязательная | Описание |
| --- | --- | --- |
| `CONFLUENCE_BASE_URL` | Да | Базовый URL Confluence, например `https://confluence.example.com`. |
| `CONFLUENCE_PAT` | Да | Personal Access Token. |
| `CONFLUENCE_DEFAULT_PAGE_ID` | Нет | Fallback `pageId`, если в запросе не переданы `pageId` или `pageUrl`. |
| `CONFLUENCE_INSECURE_TLS` | Нет | `yes`, `true` или `1` для отключения проверки TLS-сертификата в доверенных self-signed окружениях. Любое другое значение (или отсутствие переменной) трактуется как `false` (при старте логируется предупреждение). |
| `CONFLUENCE_CACHE_DIR` | Нет | Абсолютный путь к директории для cache-файлов storage XHTML. |
| `CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS` | Нет | Интервал между cleanup-проходами cache в миллисекундах. По умолчанию `60000`. |
| `CONFLUENCE_BODY_FILE_MAX_BYTES` | Нет | Симметричный лимит body-файлов (read/write) в байтах. По умолчанию `0` — без hard cap (operator opt-in). |
| `CONFLUENCE_MAX_TOTAL_CHILD_PAGES` | Нет | Жесткий лимит общего числа страниц в результате `list_confluence_child_pages`. По умолчанию `5000`. |

## Client Setup

### npx (рекомендуется)

```json
{
  "mcpServers": {
    "confluence": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "mcp-confluence-file-based"
      ],
      "env": {
        "CONFLUENCE_BASE_URL": "https://confluence.example.com",
        "CONFLUENCE_PAT": "YOUR_PAT",
        "CONFLUENCE_DEFAULT_PAGE_ID": "123456789",
        "CONFLUENCE_INSECURE_TLS": "false",
        "CONFLUENCE_CACHE_DIR": "/tmp/mcp-confluence-cache",
        "CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS": "60000"
      }
    }
  }
}
```

### Локальный запуск из исходников

```bash
npm ci
npm start
```

Требуется Node.js `>=20`.

Для явной конфигурации клиента запускайте `dist/server.js` через `node` и передавайте те же ENV-переменные.

## Architecture

- `dist/server.js` — runtime-entrypoint (собирается из TypeScript).
- `src/*.ts` — основная реализация на TypeScript.
- `dist/` — собранные TS-артефакты runtime.

## Security Considerations

- Храните `CONFLUENCE_PAT` только в переменных окружения.
- Используйте `CONFLUENCE_INSECURE_TLS=yes/true/1` только в доверенных закрытых контурах; любое другое значение трактуется как `false`.
- Считайте cache-файлы чувствительными: они могут содержать приватный Confluence XHTML.
- `create/update` читают тело страницы только из локального файла, не из inline-параметров.
- По умолчанию для body-файлов нет hard cap (`CONFLUENCE_BODY_FILE_MAX_BYTES=0`); при необходимости оператор задает явный лимит.
- `update_confluence_page` и `move_confluence_page` требуют `expectedVersion` и блокируют запись при несовпадении версии.
- Подробные рекомендации для операторов: [SECURITY.md](../SECURITY.md).

## Documentation

- [README.md](../README.md)
- [README.es.md](README.es.md)
- [README.zh.md](README.zh.md)
- [SECURITY.md](../SECURITY.md)

