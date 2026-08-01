# mcp-confluence-file-based

其他语言：[English](../README.md)、[Русский](README.ru.md)、[Español](README.es.md)。

这个 MCP 服务器让 AI 助手（在 Cursor、Claude Desktop 或任何支持 MCP 的工具中）安全地读取和编辑 Confluence 页面——包括通常会出问题的大型、充满宏的页面。

团队把需求、规格说明和项目文档保存在 Confluence 中。当 AI 助手直接处理这些页面时，通常会出现两个问题：带有表格和宏的大页面会被破坏或截断；同事的并发编辑可能被悄悄覆盖。这个服务器同时避免了这两点。它不把整个页面塞进聊天，而是把页面正文——Confluence 的内部格式 storage XHTML——保存到本地文件。助手编辑该文件，并且只有在版本校验通过后才发布回去，因此任何人的工作都不会被悄悄丢失。

它在实践中带来什么：

- **任意大小的页面。** 页面正文永远不会淹没聊天上下文，巨大的表格和长文档依然可以处理。
- **格式不被破坏。** 表格和 Confluence 宏（`ac:structured-macro`）作为本地文件编辑，而不是由模型内联重写。
- **不会悄悄覆盖。** 如果有人在你编辑期间修改了页面，更新会被拒绝（`VersionMismatch`）——重新读取页面并重新应用你的修改即可。
- **企业环境就绪。** 为 Confluence Data Center / On-Premise 打造：PAT 认证、支持自签名 TLS。

如果你需要对 Confluence Cloud 的广泛只读搜索、评论功能或与 Atlassian 云能力的集成，更全面的 MCP 服务器可能更适合。

## 示例工作流

简而言之：助手把页面取到本地 XHTML 文件中，在本地编辑并复查该文件，然后通过服务器以严格的版本校验发布回去——页面正文本身从不经过聊天。

![页面编辑的流程：用户向 AI 助手提出请求，MCP 服务器把页面从 Confluence 取到本地文件，助手编辑该文件，服务器在版本校验后将其发布回去](assets/workflow.zh.svg)

1. 用户用自然语言向 AI 助手提出请求，例如：「更新发布说明页面」。
2. 助手调用 `get_confluence_page` 工具，传入 `pageId` 或 `pageUrl`。
3. MCP 服务器向 Confluence REST API 请求该页面。
4. Confluence 返回页面数据：元数据、当前版本（比如 17）以及 [storage XHTML](https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html) 格式的正文——Confluence 页面的内部格式。
5. 服务器把页面正文保存到本地缓存文件（`CONFLUENCE_CACHE_DIR` 或系统临时目录）。
6. 缓存文件确认已保存。
7. 助手收到只包含元数据和文件路径的 `structuredContent`——例如 `{ "pageId": "123", "version": 17, "bodyFile": "/.../mcpcfb-get-123-v17-....xhtml", "bodySha256": "..." }`——因此无论页面多大，聊天上下文都保持精简。
8. 助手只编辑文件中需要修改的片段——某一行 `table`、某个 `ac:structured-macro`、某个段落——而不是内联重写整个页面。
9. 助手重新读取文件并自行校验结果（XML 有效、宏完好）；步骤 8–9 会重复，直到编辑完成。
10. 助手调用 `update_confluence_page`，传入 `bodyFile` 路径和 `expectedVersion`（17）；创建新页面时 `create_confluence_page` 的工作方式相同。
11. 服务器从磁盘读取正文文件。
12. 文件内容加载完成——页面正文只接受来自本地文件，从不接受工具的内联参数。
13. 服务器校验页面版本，并把新正文发布到 Confluence。
14. Confluence 确认发布：新版本 18。
15. 服务器把确认信息返回给助手，例如 `{ "pageId": "123", "currentVersion": 17, "version": 18, ... }`。
16. 助手向用户汇报：完成，新版本已发布。

如果在步骤 7 和 13 之间有人修改了页面，版本校验会失败，更新会以 `VersionMismatch` 错误被拒绝——助手重新读取页面并重新应用修改，因此任何人的工作都不会被悄悄覆盖。

## Tools

| 工具 | 描述 |
| --- | --- |
| `add_confluence_page_labels` | 幂等地为页面添加标签。 |
| `create_confluence_page` | 从本地 storage XHTML 文件 `bodyFile` 创建页面。 |
| `get_confluence_page` | 获取页面并将其正文保存到本地文件 `bodyFile`。 |
| `list_confluence_child_pages` | 列出直接子页面。 |
| `list_confluence_page_attachments` | 列出页面附件的元数据（最多 100 个，不含二进制内容和下载 URL）。 |
| `list_confluence_page_labels` | 列出页面标签。 |
| `list_confluence_pages` | 通过服务器构建的 CQL，使用结构化 allowlist 过滤器（space、日期、标题、标签、parent/ancestor）列出页面。 |
| `move_confluence_page` | 在严格版本校验下将页面移动到新的父页面下。 |
| `remove_confluence_page_labels` | 幂等地从页面移除标签。 |
| `update_confluence_page` | 在严格版本校验下，从本地文件 `bodyFile` 更新页面。 |
| `upload_confluence_page_attachment` | 将本地文件作为页面附件上传：创建新附件或为已有 filename 生成新版本。 |

## 快速开始

1. **获取 Confluence 令牌。** 向你的 Confluence 管理员申请 Personal Access Token（PAT），或自己创建：在 Confluence 中打开个人资料 → **Personal Access Tokens** → 创建令牌。
2. **将服务器连接到你的 AI 助手。** 把下面的 JSON 片段复制到助手的 MCP 配置中（Cursor、Claude Desktop 或其他支持 MCP 的客户端），并填入你的 Confluence URL 和令牌。需要安装 Node.js 20+；不确定的话请咨询你的 IT 团队。
3. **验证是否正常。** 问助手：「给我看看这个 Confluence 页面：`<粘贴页面链接>`」。它应当获取该页面并进行描述。

### Runtime Configuration (ENV)

- `CONFLUENCE_BASE_URL`（必填）— 你的 Confluence 实例的根 URL，例如 `https://confluence.example.com`。
- `CONFLUENCE_PAT`（必填）— 服务器用于认证的 Personal Access Token。
- `CONFLUENCE_INSECURE_TLS` — 仅在可信的自签名 TLS 环境中设置为 `true`。
- `CONFLUENCE_CACHE_DIR` — 页面正文的本地缓存位置；请视为敏感数据（默认系统临时目录）。
- `CONFLUENCE_TEXT_CONTENT_COMPAT` — 仅当你的 AI 助手在调用成功时看到空结果时（老旧 MCP 客户端不读取 `structuredContent`），才设置为 `true`。
- 所有变量、默认值和实用示例：参见[运行时配置参考](configuration.md)。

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

如需显式的客户端配置，请用 `node` 运行 `dist/server.js` 并传入相同的 ENV 值。

## 安全注意事项

PAT 只保存在环境变量中，服务器绝不会将其写入磁盘。缓存的页面正文可能包含 Confluence 的私有内容——请将缓存目录视为敏感数据。写入只从本地文件进行，且只在 `expectedVersion` 校验通过后执行。完整的运维指南和威胁模型：[SECURITY.md](../SECURITY.md)。

## 文档

- [README.md](../README.md)
- [README.ru.md](README.ru.md)
- [README.es.md](README.es.md)
- [运行时配置参考](configuration.md)
- [工具结果契约](contracts.md)
- [故障排查](troubleshooting.md)
- [SECURITY.md](../SECURITY.md)
- [CONTRIBUTING.md](../CONTRIBUTING.md)
- [CHANGELOG.md](../CHANGELOG.md)
