# mcp-confluence-file-based

其他语言：[English](../README.md)、[Русский](README.ru.md)、[Español](README.es.md)。

此 MCP 服务器用于安全地读取和编辑采用 storage XHTML 格式的大型 Confluence 页面。服务器不会把完整的 `body.storage.value` 直接发送到 LLM 上下文，而是将 XHTML 正文保存到本地文件，并只向模型返回元数据和文件路径。

这种基于文件的流程可以降低上下文溢出的风险，便于处理大型表格和 `ac:structured-macro`，并减少更新页面时意外破坏 XML/宏的可能性。写入操作只从本地 XHTML 文件执行，并通过 `expectedVersion` 检查防止并发编辑时发生静默覆盖。

该方式特别适合 Confluence Data Center / On-Premise 以及企业环境，这些环境中常见 PAT、自签名 TLS 和包含复杂宏的页面。如果你需要面向 Confluence Cloud 的广泛只读搜索、评论或 Atlassian 云能力集成，更通用的 MCP 服务器可能更合适。

## 主要工作流

1. MCP 客户端调用工具，例如使用 `pageId` 或 `pageUrl` 调用 `get_confluence_page`。
2. 服务器从 Confluence REST API 获取页面数据。
3. 对于读取操作，storage XHTML 会保存到本地缓存（`CONFLUENCE_CACHE_DIR` 或系统临时目录），响应的 `structuredContent` 只返回元数据和 `bodyFile` 路径。
4. LLM 读取并编辑本地文件中的 XHTML，而不是处理内联正文。
5. 对于写入操作，客户端使用本地 `bodyFile` 路径调用 `update_confluence_page` 或 `create_confluence_page`（`update_confluence_page` 还需要 `expectedVersion`）。

每次工具调用只返回 JSON。成功时，`structuredContent` 是匹配该工具 `outputSchema` 的扁平对象，`content` 数组始终为空。失败时，工具结果的 `isError` 为 `true`，`structuredContent` 形如 `{ "error": { "code", "message" } }`，其中 `code` 取值为 `InvalidParams`、`VersionMismatch`、`FileError`、`UpstreamError` 或 `InternalError` 之一。

### 端到端示例

```text
1) get_confluence_page(pageId="123")
   -> structuredContent: {
        "pageId": "123",
        "version": 17,
        "bodyFile": "/.../mcpcfb-get-123-v17-....xhtml",
        "bodySha256": "..."
      }

2) 在本地编辑该 XHTML 文件（保持 storage XHTML/宏有效）

3) update_confluence_page(
     pageId="123",
     bodyFile="/.../mcpcfb-get-123-v17-....xhtml",
     expectedVersion=17
   )
   -> structuredContent: { "pageId": "123", "currentVersion": 17, "version": 18, ... }
```

如果 Confluence 的版本在此期间发生变化，更新会被拒绝并返回 `VersionMismatch` 错误；请重新读取页面并重新应用修改。

## 为什么将 storage XHTML 放在文件中

- Confluence storage 格式参考：[Confluence Storage Format (Atlassian)](https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html)
- 此 MCP 将大型 XHTML 正文保存在本地文件中，使模型可以检查和编辑 `table`、`tr`、`ac:structured-macro` 等聚焦片段，而无需把整个页面正文放入聊天上下文。

## 工具

| 工具 | 描述 |
| --- | --- |
| `add_confluence_page_labels` | 以幂等方式为页面添加标签。 |
| `create_confluence_page` | 从本地 storage XHTML 文件 `bodyFile` 创建页面。 |
| `get_confluence_page` | 获取页面并将其正文保存到本地文件 `bodyFile`。 |
| `list_confluence_child_pages` | 列出直接子页面。 |
| `list_confluence_page_attachments` | 列出页面附件的元数据（最多 100 条，不含二进制数据或下载链接）。 |
| `list_confluence_page_labels` | 列出页面标签。 |
| `list_confluence_pages` | 通过结构化的允许列表过滤条件（space、日期、标题、标签、parent/ancestor）列出页面，CQL 由服务器生成。 |
| `move_confluence_page` | 将页面移动到新的父页面下，并进行严格版本检查。 |
| `remove_confluence_page_labels` | 以幂等方式移除页面标签。 |
| `update_confluence_page` | 从本地文件 `bodyFile` 更新页面，并进行严格版本检查。 |
| `upload_confluence_page_attachment` | 上传本地文件作为页面附件，创建新附件或为已存在的文件名生成新版本。 |

## 运行时配置 (ENV)

| 变量 | 必填 | 描述 |
| --- | --- | --- |
| `CONFLUENCE_BASE_URL` | 是 | 基础 URL，例如 `https://confluence.example.com`。 |
| `CONFLUENCE_PAT` | 是 | Confluence Personal Access Token。 |
| `CONFLUENCE_INSECURE_TLS` | 否 | 仅在受信任的自签名 TLS 环境中设置为 `yes`、`true` 或 `1`。其他任何值（或未设置）都会按 `false` 处理（启动时会记录一次警告）。 |
| `CONFLUENCE_CACHE_DIR` | 否 | 缓存 storage XHTML 文件的绝对路径。 |
| `CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS` | 否 | 缓存清理间隔，单位为毫秒。默认值为 `60000`。 |
| `CONFLUENCE_BODY_FILE_MAX_BYTES` | 否 | 读写对称的 body 文件大小限制（字节）。默认值 `0` 表示无 hard cap（operator opt-in）。 |
| `CONFLUENCE_MAX_TOTAL_PAGES` | 否 | 分页列表工具（`list_confluence_child_pages`、`list_confluence_pages`）返回结果总量的硬上限。默认值 `5000`。 |
| `CONFLUENCE_MAX_TOTAL_CHILD_PAGES` | 否 | `CONFLUENCE_MAX_TOTAL_PAGES` 的弃用别名。若两者同时设置，以 `CONFLUENCE_MAX_TOTAL_PAGES` 为准。 |
| `CONFLUENCE_ATTACHMENT_MAX_BYTES` | 否 | `upload_confluence_page_attachment` 接受的最大文件大小（字节）。默认值 `5242880`（5 MiB）。 |

## 客户端配置

### npx（推荐）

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

### 从源码本地运行

```bash
npm ci
npm start
```

需要 Node.js `>=20`。

如需显式客户端配置，请使用 `node` 运行 `dist/server.js`，并传入相同的 ENV 值。

## 架构

- `dist/server.js` - runtime entrypoint（由 TypeScript 编译生成）。
- `src/*.ts` - TypeScript 主实现。
- `dist/` - TS 编译后的 runtime 产物。

## 安全注意事项

- 仅在环境变量中保存 `CONFLUENCE_PAT`。
- 只在受信任的私有环境中使用 `CONFLUENCE_INSECURE_TLS=yes/true/1`；其他任何值都会按 `false` 处理。
- 将缓存文件视为敏感文件，因为它们可能包含私有 Confluence 数据。
- `create/update` 只从本地文件读取页面正文，不从工具参数的内联内容读取。
- 默认 body 文件策略不设置 hard cap（`CONFLUENCE_BODY_FILE_MAX_BYTES=0`）；如有需要可由运维显式设置上限。
- `update_confluence_page` 和 `move_confluence_page` 要求提供 `expectedVersion`，并会阻止版本不匹配的写入。
- 详细运维说明见 [SECURITY.md](../SECURITY.md)。

## 文档

- [README.md](../README.md)
- [README.ru.md](README.ru.md)
- [README.es.md](README.es.md)
- [SECURITY.md](../SECURITY.md)

