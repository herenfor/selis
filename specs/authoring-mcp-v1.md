# SeLis Authoring & QA MCP Specification (v1)

> **定位（承上）**：面向**上游译书工作流、自动 EPUB 生成器、自动修书 Agent、轻小说/精排制作工具**的开放 MCP（Model Context Protocol）服务端规范。
>
> 它将 SeLis 真实的 EPUB 解析内核、结构校验器与 Chromium 分页排版引擎包装成标准 MCP 工具，让上游工具与 AI Agent 拥有「结构体检 → 暗夜/溢出/空白页布局验收 → 真实阅读器视觉截图」的完整闭环，彻底告别“盲打打包”。

---

## 1. 启动与接入方式

在仓库根目录安装依赖并构建一次前端静态产物（供视觉预览工具加载真实 SeLis 界面）：

```bash
pnpm install
pnpm build:core
```

在任何标准 MCP 客户端（Claude Desktop / Cursor / Antigravity / Codex / 自建 Agent）中配置 `stdio` 服务：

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

- **纯本地离线**：不上传任何书籍文件到外部服务器；所有分析与渲染均在本地完成。
- **只读不污染**：分析与渲染均为无副作用只读操作，不会修改用户的正式书架、进度、笔记或云同步状态。

---

## 2. 工具清单（Tools）

### 2.1 `inspect_epub` — 书籍结构画像
解析 EPUB 文件并返回完整元数据、spine 章节清单、目录树、封面状态、排版方向（横排 / 竖排 / RTL / 固定版式）、嵌入字体列表与资源统计。

- **输入**：`{ "epubPath": "/abs/path/to/book.epub" }`
- **典型用途**：自动化译书或修书流程的第一步，先摸清全书章节数、字数分布、是否有 Ruby 注音/脚注和嵌入字体。

---

### 2.2 `validate_epub` — 结构体检与精排隐患诊断（面向自动修书 Agent）
复用 SeLis 真实解析与校验内核（`src/core/book.ts` + `epubValidation.ts`），并叠加针对真实阅读体验的精排检查规则，输出机器可读的诊断列表（每条均含 `severity`、`code`、`file`、`detail`、`fixHint`）。

- **输入**：`{ "epubPath": "/abs/path/to/book.epub" }`
- **核心诊断项**：
  - **包结构与资源完整性**：缺失 `mimetype` / `container.xml` / OPF、spine 缺失文件、未登记在 manifest 的野资源、章节内断链图片 `<img src>` 与断链字体 `@font-face src`。
  - **目录与交互锚点**：TOC 无法定位到 spine 或缺失 `#anchor`、脚注引用 `<a epub:type="noteref" href="#fn">` 找不到目标元素（会导致阅读器脚注弹窗失效）。
  - **排版与暗夜模式陷阱**：
    - `css.dark-mode-hardcoded-color`：CSS 在 `body`/`p`/`div` 上写死深色字（如 `#000`）或纯白底（如 `#fff`），导致暗夜模式下出现“黑底黑字”无法阅读；
    - `css.fixed-width-overflow`：CSS 写死超过 `420px` 的固定像素宽度，导致手机端或双页分栏溢出裁切；
    - `chapter.oversized`：单章 XHTML 体积过大（> 512 KB），拖慢移动端分页响应。

---

### 2.3 `extract_chapter_structure` — 章节语义结构提取（面向译书与定向修书）
将指定章节提取为干净的段落块、标题、Ruby 注音清单、脚注映射、插图清单与引用样式表，方便上游翻译 Agent 按段落保结构翻译、检查译注对齐或定位断链元素，避免直接暴力正则改坏 XHTML。

- **输入**：
  ```json
  {
    "epubPath": "/abs/path/to/book.epub",
    "chapter": 0,
    "maxBlocks": 200
  }
  ```
  - `chapter` 支持 `spine` 索引（整数，从 `0` 开始）或 ZIP 内相对路径（如 `"OEBPS/ch1.xhtml"`）。

---

### 2.4 `audit_layout` — 真实 Chromium + SeLis 排版引擎布局验收
在真实的无头 Chromium 中用 SeLis 阅读器打开该 EPUB，切换到指定章节、视口（手机 / 平板双页 / 桌面双页）与纸张主题（白底 / 羊皮纸 / 深灰 / 暗夜），运行真实几何与计算样式探针：

- **输入**：
  ```json
  {
    "epubPath": "/abs/path/to/book.epub",
    "chapter": 0,
    "viewport": "desktop-spread",
    "theme": "night",
    "mode": "spread"
  }
  ```
- **检测项**：
  - 真实分页页数（`pageCount`）
  - 水平溢出元素数量与样例（宽表格 / 写死像素块撑破页栏）
  - 破损 / 零宽高图片列表
  - 暗夜/浅色主题真实 WCAG 对比度检测（精准抓出黑底黑字/白底白字）
  - 嵌入字体加载状态

---

### 2.5 `render_page_preview` — 真实阅读器视觉渲染截图（供多模态 Agent 亲眼验收）
用真实 SeLis 阅读器渲染指定章节与页码，保存高清 PNG 并直接通过标准 MCP `image` 内容块返回给上游多模态 Agent（同时返回 `savedPath` 与页码信息），实现 **「改 CSS / 修书 → 渲染看图 → 确认无误」** 的闭环。

- **输入**：
  ```json
  {
    "epubPath": "/abs/path/to/book.epub",
    "chapter": 0,
    "page": 1,
    "viewport": "desktop-spread",
    "theme": "sepia",
    "mode": "spread",
    "outputPath": "/optional/path/preview.png"
  }
  ```

---

### 2.6 `get_reader_capabilities` — SeLis 排版特性与最佳制作规范声明
返回结构化的 JSON 能力声明（支持的 EPUB 2/3 语义、脚注弹窗推荐标记、竖排分页与 RTL 声明方式、暗夜自适应 CSS 守则、全页彩插建议），上游 AI 生成器在打包前调用一次即可生成「天生适配 SeLis 精排」的 EPUB。
