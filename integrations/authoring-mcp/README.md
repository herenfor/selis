# SeLis Authoring & QA MCP Server

面向**上游译书、EPUB 自动生成、精排美化与自动修书工作流 / Agent** 的标准 MCP (`stdio`) 服务。

完整工具规范与诊断码见 [`specs/authoring-mcp-v1.md`](../../specs/authoring-mcp-v1.md)。

## 快速启动

```bash
pnpm install
pnpm build:core      # 供 audit_layout / render_page_preview 加载真实 SeLis 阅读器
pnpm mcp:authoring   # 以标准 MCP stdio 模式启动
```

## MCP 客户端接入配置示例

```json
{
  "mcpServers": {
    "selis-authoring": {
      "command": "pnpm",
      "args": ["--dir", "/absolute/path/to/selis", "mcp:authoring"]
    }
  }
}
```
