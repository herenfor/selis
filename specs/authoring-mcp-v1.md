# SeLis Authoring & QA MCP Specification (v1)

> **定位（承上）**：面向**上游译书工作流、自动 EPUB 生成器、自动修书 Agent、轻小说/精排制作工具**的开放 MCP（Model Context Protocol）服务端规范。
>
> 它将 SeLis 真实的 EPUB 解析内核、结构校验器与 Chromium 分页排版引擎包装成标准 MCP 工具，让上游工具与 AI Agent 拥有「环境自检 → 结构体检 → 暗夜/溢出/空白页布局验收 → 真实阅读器视觉截图」的完整闭环，彻底告别“盲打打包”。

---

## 1. 启动、协议帧格式与接入方式

在仓库根目录安装依赖并构建一次前端静态产物（供 `audit_layout` / `render_page_preview` 加载真实 SeLis 阅读器）：

```bash
pnpm install
pnpm build:core
```

在标准 MCP 客户端（Claude Desktop / Cursor / Antigravity / Codex / 自建 Agent）中配置 `stdio` 服务（推荐使用 `--silent` 避免包管理器输出横幅干扰，或直接运行 `./node_modules/.bin/tsx`）：

```json
{
  "mcpServers": {
    "selis-authoring": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/absolute/path/to/selis", "mcp:authoring"]
    }
  }
}
```

### 传输协议与行为约定
- **协议版本**：`2024-11-05`（JSON-RPC 2.0 over `stdio`）。
- **帧格式**：**同时兼容标准 MCP 换行分隔 JSON（NDJSON，每条消息一行以 `\n` 结尾，推荐）与 `Content-Length` 头分帧**；`stdout` 严格仅输出 JSON-RPC 响应，任何日志仅写 `stderr`。
- **纯本地离线 & 只读无副作用**：所有分析与无头 Chromium 渲染都在本机隔离上下文完成，绝不上传书籍，也不污染用户的正式书架、进度、笔记或云同步状态。

---

## 2. 工具清单（Tools）

### 2.1 `health_check` — 运行环境自检
批量跑书前调用一次，验证 `dist/core` 前端产物与 Playwright Chromium 是否就绪，避免中途报环境错误。

- **输入**：`{}`
- **返回结构**：
  ```json
  {
    "ok": true,
    "distCoreDir": "/abs/path/to/dist/core",
    "distCoreBuilt": true,
    "chromiumExecutable": "/abs/path/to/chrome",
    "chromiumAvailable": true,
    "hints": []
  }
  ```

---

### 2.2 `inspect_epub` — 书籍结构画像
解析 EPUB 文件并返回元数据、spine 章节清单、目录树、封面状态、排版方向（横排 / 竖排 / RTL / 固定版式）、嵌入字体与资源统计。

- **输入**：`{ "epubPath": "/abs/path/to/book.epub" }`
- **返回核心字段**：
  - `version`, `metadata` (`title`, `author`, `language`, `identifier`, `publisher`, `description`, `series`, `seriesIndex`)
  - `layout` (`fixedLayout`, `viewport`, `pageProgressionDirection`, `verticalChapters`)
  - `cover` (`path`, `byteSize`), `counts` (`spineItems`, `linearSpineItems`, `tocTopLevel`, `totalResources`, `embeddedFonts`)
  - `embeddedFonts[]`, `toc[]`, `chapters[]`（每章含 `index`（0-based spine 索引）、`path`、`tocLabel`、`byteSize`、`approxChars`、`imageCount`、`hasRuby`、`footnoteRefCount`）

---

### 2.3 `validate_epub` — 结构体检与精排隐患诊断（面向自动修书 Agent）
复用 SeLis 真实解析与校验内核（`src/core/book.ts` + `epubValidation.ts`），叠加面向精排/暗夜模式的静态诊断规则，输出机器可读的诊断列表（每条含 `severity`、`code`、`file`、`detail`、`fixHint`）。

- **输入**：
  ```json
  {
    "epubPath": "/abs/path/to/book.epub",
    "strict": false
  }
  ```
  - `strict`（可选，默认 `false`）：为 `false` 时仅 `fatal` / `error` 使 `ok = false`（同时通过 `hasWarnings: true` 提示告警）；为 `true` 时任何 `warn`（包括暗夜黑字、固定像素溢出、缺封面、断链脚注）都会使 `ok = false`，适合自动化 CI 严苛门禁。
- **核心诊断码**：
  - **包结构与资源**：`epub.load-failed`、`cover.missing`（精确指向 OPF 路径如 `OEBPS/content.opf`）、`cover.broken-path`、`spine.missing-file`、`image.broken-src`、`font.missing-src`
  - **目录与跨章脚注**：`toc.broken-href`、`toc.broken-fragment`、`footnote.broken-target`（支持同章 `#fn1` 与跨章尾注 `notes.xhtml#fn1` 双向校验）
  - **暗夜模式与溢出陷阱**（同时覆盖外链 `.css`、章节内嵌 `<style>` 与元素行内 `style="..."`）：
    - `css.dark-mode-hardcoded-color` / `css.dark-mode-hardcoded-bg`
    - `css.fixed-width-overflow`（块级元素固定宽度 `> 420px`，或表格单元格 `td`/`th` 固定宽度 `> 180px`）
    - `chapter.oversized`（单章 XHTML `> 512 KB`）
- **返回结构**：`{ epubPath, ok, strict, hasWarnings, summary: { fatal, error, warn, info }, diagnostics: [...] }`

---

### 2.4 `extract_chapter_structure` — 章节语义结构提取（面向译书与定向修书）
将指定章节提取为干净的段落块、标题、列表、引用、**表格单元格（`th`/`td`）**、Ruby 注音清单、脚注映射、插图清单与引用样式表。

- **输入**：
  ```json
  {
    "epubPath": "/abs/path/to/book.epub",
    "chapter": 0,
    "maxBlocks": 200
  }
  ```
  - `chapter`：支持 **0-based `spine` 索引（整数）** 或 ZIP 内章节相对路径（如 `"OEBPS/ch1.xhtml"`）。
- **译书友好保证**：
  - `blocks[].text` 会**自动剥离 `<rt>` / `<rp>` 假名或拼音**，提供纯净正文基文本，同时在同块 `blocks[].rubies` 中完整保留结构化的 `{ base, reading }`，避免机器翻译被注音粘连污染。
  - 表格中的 `<th>` / `<td>` 均会被完整提取，不会漏译表格正文。
- **返回结构**：`{ epubPath, chapterIndex, chapterPath, title, stylesheets, blocks, footnotes, images, truncatedBlocks }`

---

### 2.5 `audit_layout` — 真实 Chromium + SeLis 排版引擎布局验收
在真实无头 Chromium 中用 SeLis 阅读器打开该 EPUB，切换至指定视口、主题与分页模式，运行真实几何与计算样式探针：

- **输入（含全部合法英文枚举值）**：
  ```json
  {
    "epubPath": "/abs/path/to/book.epub",
    "chapter": 0,
    "page": 1,
    "viewport": "desktop-spread",
    "theme": "night",
    "mode": "spread"
  }
  ```
  - `chapter`（可选，默认 `0`）：`0` 表示打开书本后的起始章；`> 0` 时按 0-based TOC 目录条目索引跳转。
  - `page`（可选，默认 `1`）：1-based 章节内页码。
  - `viewport`（可选，默认 `"desktop-spread"`）：枚举值 `"phone"`（390×844） | `"tablet-spread"`（1180×820） | `"desktop-spread"`（1440×900）。
  - `theme`（可选，默认 `"light"`）：枚举值 `"light"`（白底） | `"sepia"`（羊皮纸） | `"gray"`（深灰） | `"night"`（暗夜）。
  - `mode`（可选，默认随视口预设）：枚举值 `"single"` | `"spread"`。
- **返回结构**：
  ```json
  {
    "epubPath": "...",
    "viewport": { "preset": "desktop-spread", "width": 1440, "height": 900 },
    "theme": "night",
    "mode": "spread",
    "chapterIndex": 0,
    "pageNumber": 1,
    "pageCount": 2,
    "footerLabel": "1 / 2",
    "ok": true,
    "metrics": {
      "overflowingElements": 0,
      "overflowSamples": [],
      "brokenImages": 0,
      "brokenImageSrcs": [],
      "lowContrastSamples": [],
      "isBlankPage": false,
      "loadedFonts": []
    }
  }
  ```
- **可调试报错**：若加载失败，错误消息会自动附带浏览器 URL、DOM 状态摘要、`console.error` / `pageerror` 与 HTTP 4xx/5xx 明细。

---

### 2.6 `render_page_preview` — 真实阅读器视觉渲染截图（供多模态 Agent 亲眼验收）
用真实 SeLis 阅读器渲染指定章节与页码，保存高清 PNG 并同时通过标准 MCP `image` 内容块返回给上游多模态 Agent（外加 `savedPath`、`pageCount`、`footerLabel` 等元数据）。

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
  - `viewport` / `theme` / `mode` / `chapter` / `page` 枚举与 `audit_layout` 完全一致（`theme` 默认 `"sepia"`）。

---

### 2.7 `get_reader_capabilities` — SeLis 排版特性与最佳制作规范声明
返回结构化的 JSON 能力声明（支持的 EPUB 2/3 语义、脚注弹窗推荐标记、竖排分页与 RTL 声明方式、暗夜自适应 CSS 守则、全页彩插建议、主题与视口预设表），上游 AI 生成器在打包前调用一次即可生成「天生适配 SeLis 精排」的 EPUB。
