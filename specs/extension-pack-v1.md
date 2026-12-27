# SeLis Extension Pack Specification (v1)

> **定位（启下）**：面向下游读者、主题作者与分享卡二创者的公开扩展规范。以 **Chromium 内核（Windows WebView2 / Android WebView）** 为标准渲染基底，开放极高自由度的外观定制与分享卡/书评卡创作能力，同时守住「不碰本地书库文件、不暴露原生凭据、样式异常一键逃生」的宿主底线。

---

## 1. 包形态与安装方式

一个 **SeLis Extension Pack** 是一个标准 `.zip` 压缩包（推荐使用 `.selispack.zip` 或 `.zip` 扩展名），解压后的根目录（或唯一顶层子目录）包含一份 `manifest.json` 以及被引用的 `.css` / `.html` / 图片 / SVG / 字体等静态资源。

在 SeLis「设置 → 扩展与模板」中点击 **「导入扩展包 (.zip)」**（或直接拖入 `.zip`）即可一键安装、启用、停用或删除；全平台（Windows / Android / Linux / Web）通用，纯离线运行。

- **包体上限**：单包解压后总大小默认 ≤ 24 MB，单文件 ≤ 8 MB，最多 128 个文件。
- **路径解析规则**：所有资源引用必须为相对路径（禁止越出包根目录的 `..` 越界与外网 URL）。相对路径**始终相对于当前 CSS/HTML 文件所在目录解析**（例如 `themes/dark.css` 中的 `url("./grain.svg")` 解析为 `themes/grain.svg`，`url("../assets/bg.png")` 解析为 `assets/bg.png`）。
- **持久化**：已安装扩展包保存在本地 `IndexedDB`；当前激活的主题、安全模式开关、以及你在分享卡/书评卡中选中的自定义模板与调节过的自定义选项值均自动持久化在 `localStorage`，关闭弹窗或重启应用后自动恢复。

---

## 2. `manifest.json` 规范

```json
{
  "specVersion": 1,
  "id": "community.my-pack",
  "name": "示例扩展包",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "一句话说明这个扩展包的风格或用途",
  "contributes": {
    "themes": [],
    "cardTemplates": [],
    "readerStyles": [],
    "reviewPresets": []
  }
}
```

### 顶层字段

| 字段 | 必填 | 说明 |
| :--- | :--- | :--- |
| `specVersion` | 是 | 固定为 `1` |
| `id` | 是 | 全局唯一包 ID，仅允许 `a-z`、`0-9`、`.`、`-`、`_`，长度 3–64 |
| `name` | 是 | 显示名称（1–48 字） |
| `version` | 是 | 版本号字符串（如 `1.0.0`） |
| `author` | 否 | 作者名或主页标识 |
| `description` | 否 | 简介（建议 ≤ 120 字） |
| `contributes` | 是 | 声明本包提供的扩展项（至少声明以下 4 类之一） |

---

## 3. 扩展类型详解

### 3.1 应用主题包（`contributes.themes`）

提供高自由度的应用外观与书架/界面皮肤定制。

```json
{
  "id": "song-ink",
  "name": "宋刻青墨",
  "colorScheme": "light",
  "entry": "theme.css",
  "preview": { "bg": "#f4efe4", "fg": "#1e2422", "accent": "#2d5f5d" }
}
```

- **高自由度 Chromium CSS**：`theme.css` 支持完整标准 Chromium CSS（CSS 变量、渐变、网格、滤镜、`color-mix()`、`@font-face`、自定义动画等），**不限制选择器**。
- **`colorScheme` 基线与 `:root` 自动穿透**：
  - 声明 `"colorScheme": "dark"` 或 `"light"` 后，宿主会在注入作者 CSS 之前自动铺设对应的深/浅色基线与衍生表面变量（`--panel-surface`、`--shelf-card-bg`、`--btn-hover`、`--shelf-input-bg`、`--scroll-thumb`、`--ui-control-bg` 等），**即使作者只写下面 12 个核心变量，弹窗、设置页与书架卡片也不会出现白底白字或明暗割裂**。
  - 作者可以直接用最自然的 `:root { --bg: ...; }` 编写主题，宿主运行时会自动将其扩展为 `:root, :root[data-theme], .app, .app[data-theme]`，确保无论用户此前使用哪种内置主题（白底 / 羊皮纸 / 深灰 / 暗夜），扩展主题都能 100% 稳定覆盖生效。
  - 当用户在「设置 → 外观」或阅读器「Aa」中主动点击内置主题时，宿主会自动切回该内置外观并取消扩展主题覆盖。
- **本地资源自动重写**：`theme.css` 中的相对 `url(...)`（图片、SVG、`.woff2` 字体等）会在激活时自动重写为本机 `blob:` URL。

#### 推荐优先覆盖的语义 CSS 变量（版本稳定性最高）

| 分组 | 变量名 | 用途 |
| :--- | :--- | :--- |
| **核心表面** | `--bg`, `--fg`, `--muted`, `--accent`, `--accent-foreground` | 主画布底色、主文字色、次要文字色、强调色、强调按钮前景色 |
| **面板与卡片** | `--panel-bg`, `--panel-surface`, `--panel-card`, `--panel-border` | 侧栏/工具栏底色、设置窗/弹窗外壳底色、卡片底色、分割线 |
| **菜单与控件** | `--menu-surface`, `--menu-surface-hover`, `--menu-surface-border`, `--ui-control-bg`, `--ui-control-hover`, `--btn-hover` | 浮层菜单表面与悬停态、轻量按钮/分段控件背景 |
| **书架与滚动条** | `--shelf-card-bg`, `--shelf-card-border`, `--shelf-input-bg`, `--scroll-thumb` | 书架卡片底色与边框、搜索输入框底色、滚动条滑块 |

> 注：未显式覆写的次级变量（如 `--panel-surface`、`--shelf-card-bg`、`--btn-hover`）会自动由 `--bg` / `--panel-bg` / `--panel-card` / `--fg` 动态混合推导。

#### 常用稳定 DOM 选择器参考（高级皮肤可选）

- `.app` — 应用最外层根节点
- `.titlebar` — 顶部标题栏
- `.shelf-view` — 书架主滚动区域
- `.shelf-card` / `.shelf-cover-wrap` — 书架单本书卡片与封面容器（可自由定制悬停光晕、圆角、阴影）
- `.shelf-settings-window` / `.shelf-settings-nav` / `.shelf-settings-card` — 桌面设置弹窗、左侧导航与设置卡片
- `.share-sheet` — 分享卡与书评分享卡弹窗

#### 安全模式与逃生舱
- 任何第三方 CSS 若写坏导致界面遮挡或不可见，用户可随时按 **`Ctrl + Shift + Alt + 0`**（或启动时附加 `?safe-mode=1`，或在「设置 → 扩展与模板」开启 **「安全模式」**）立即卸载全部扩展 CSS，绝不损坏书库与数据。

---

### 3.2 分享卡与书评卡模板（`contributes.cardTemplates`）

允许社区作者用 **纯 HTML + CSS**（像写网页一样自由排版！）或 **Canvas 2D / SVG** 创作摘录分享卡与书评分享卡，直接出现在 SeLis 的「分享卡」与「书评分享卡」样式列表中，支持实时预览、自定义控件、状态持久化与 1080px PNG 导出。

```json
{
  "id": "film-ticket",
  "name": "胶片票根",
  "kinds": ["review", "excerpt"],
  "entry": "card.html",
  "preview": { "bg": "#141a24", "fg": "#efe8da", "accent": "#d9822b" },
  "options": [
    { "key": "ticketAccent", "label": "票根主色", "type": "color", "default": "#d9822b" },
    { "key": "watermarkText", "label": "副标题水印", "type": "text", "default": "MIDNIGHT · NO. 01" },
    { "key": "showPerforation", "label": "显示锯齿边", "type": "boolean", "default": true },
    { "key": "density", "label": "排版紧凑度", "type": "range", "default": 1, "min": 0.8, "max": 1.3, "step": 0.1 },
    { "key": "paperStyle", "label": "纸张肌理", "type": "select", "default": "night", "choices": [
      { "value": "night", "label": "深蓝暗房" },
      { "value": "sepia", "label": "复古影院" }
    ]}
  ]
}
```

#### 自定义选项类型（`options[]`）

| `type` | `default` 类型 | 附加字段 |
| :--- | :--- | :--- |
| `"text"` | `string` | 无（单行文本输入框） |
| `"color"` | `string`（`#rrggbb`） | 无（系统取色器） |
| `"boolean"` | `boolean` | 无（复选开关） |
| `"range"` | `number` | `min`（默认 0）、`max`（默认 100）、`step`（默认 1） |
| `"select"` | `string` | `choices: Array<{ value: string; label: string }>` |

#### 沙盒隔离边界与字体建议
- 模板运行在 **`<iframe sandbox="allow-scripts">`**（不含 `allow-same-origin`），无法访问 `window.__TAURI_INTERNALS__`、主窗口 DOM、Cookie 或 IndexedDB。
- 每次数据/选项变化都会在干净的新 iframe 实例中触发一次渲染（无需手动清理上次渲染的全局状态）。
- 强制注入严格 CSP：`default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline' blob: data:; img-src data: blob:; font-src data: blob:;`。外部 CDN 字体会被阻断，但包内相对引用的 `.woff2` 字体、CSS、JS、图片会自动内联为 `data:` URL。
- 跨平台系统 CJK 字体栈建议：
  - 现代无衬线：`"PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif`
  - 书卷明体/宋体：`"Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif`

#### 宿主注入的 `window.SeLisCard` SDK

SeLis 会自动向模板 `<head>` 注入 `window.SeLisCard` 桥接对象，支持四种渲染输出方式：

```html
<script>
  window.SeLisCard.onData(async (payload) => {
    // 方式 1（纯 HTML + CSS，最适合像网页一样自由排版）：
    // emitDom 会自动等待节点内所有 <img> 解码完成、自动合并 <head> 中的 <style>、
    // 长图模式（payload.height === null）自动按 DOM 实际高度（scrollHeight，上限 12960px）输出 PNG！
    await window.SeLisCard.emitDom(document.getElementById("card"), {
      width: payload.width,
      height: payload.height ?? undefined, // 长图省略 height 即可自动测高
    });

    // 方式 2（Canvas 2D，像素级特效/复杂雷达图推荐）：
    // window.SeLisCard.emitCanvas(canvas, { truncated: false });

    // 方式 3（纯 SVG 矢量排版）：
    // await window.SeLisCard.emitSvg(svgElement, { width: 1080, height: 1440 });

    // 方式 4（直接提交已编码的 data:image/png;base64,...）：
    // window.SeLisCard.emitPng(pngDataUrl, { width: 1080, height: 1440, truncated: false });
  });
</script>
```

> **提示**：使用 `emitDom` 时，由于 Chromium 通过 SVG `<foreignObject>` 栅格化，请保持所有图片使用 `data:` URL（宿主提供的 `book.coverDataUrl` 与包内相对 `<img src="./...">` 均已自动转为 `data:` URL），避免依赖外部网络资源。若渲染异常，可主动调用 `window.SeLisCard.emitError("原因")`。

#### 推送数据 `payload`（`specVersion: 1`）

```ts
interface SeLisCardPayload {
  specVersion: 1;
  renderId: string;
  kind: "review" | "excerpt";
  width: 1080;
  /** 固定比例为像素高度（3:4=1440, 1:1=1080, 9:16=1920）；"long" 长图模式为 null（由模板自适应高度，上限 12960px） */
  height: number | null;
  ratio: "3:4" | "1:1" | "9:16" | "long";
  book: {
    title: string;
    author?: string;
    chapter?: string;
    coverDataUrl?: string | null;   // 已转为 data:image/png;base64,...（无封面时为 null）
    coverTone?: string | null;      // 封面提取主色十六进制字符串
    readingTimeLabel?: string;      // 如 "阅读 2.5 小时"
    dateLabel?: string;             // 如 "2026.12.27"
  };
  /** 用户在 manifest.options 中调节的自定义参数值（已自动持久化） */
  customOptions: Record<string, string | boolean | number>;
  /** kind === "review" 时提供 */
  review?: {
    rating: number;                 // 1..10 整数
    verdictLabel?: string;          // 如 "神作" / "力荐" / "推荐"
    comment: string;
    quote: string;                  // 精选摘录
    tags: string[];
    radarEnabled: boolean;          // 是否满足绘制多维雷达条件（>= 3 个维度）
    /** 每个维度的 score 均为 1..10 分制 */
    dimensions: Array<{ id: string; label: string; score: number }>;
    /** 宿主不会在开关关闭时清空数据字段；模板应根据 toggles 决定是否渲染对应区块 */
    toggles: {
      showRadar: boolean;
      showQuote: boolean;
      showTags: boolean;
      showCover: boolean;
      showBrand: boolean;
    };
  };
  /** kind === "excerpt" 时提供 */
  excerpt?: {
    quote: string;
    notes: string[];
    accent?: string;                // 高亮主题色
    /** start / end 均为 JS 字符串 UTF-16 码元偏移（与 quote.slice(start, end) 对齐）；kind 为 "highlight" | "underline" */
    marks: Array<{ start: number; end: number; kind: string }>;
    /** start / end 为 UTF-16 偏移，reading 为注音文本 */
    rubies: Array<{ start: number; end: number; reading: string }>;
    toggles: {
      showMarks: boolean;
      showNote: boolean;
      showChapter: boolean;
      showCover: boolean;
      showBrand: boolean;
    };
  };
}
```

#### 错误与超时兜底
- 单次渲染默认超时 `5000ms`。若模板抛出异常或超时，SeLis 会安全提示错误并允许用户一键切回内置样式，不影响主界面。

---

### 3.3 正文排版样式包（`contributes.readerStyles`）

```json
{
  "id": "literary-book",
  "name": "精排书卷正文",
  "entry": "reader.css"
}
```

用于向读者提供可复用的正文 CSS 样式片段，可在扩展面板一键复制并粘贴到阅读器 Aa → 自定义 CSS 中使用。

---

### 3.4 书评多维评分预设（`contributes.reviewPresets`）

```json
{
  "id": "mystery-5axis",
  "name": "推理悬疑",
  "dimensions": ["诡计", "伏笔", "节奏", "氛围", "收尾"]
}
```

要求 3–6 个维度名称；启用后会自动出现在「书籍评价 → 多维评分雷达」的预设栏中，与内置预设并列使用。

---

## 4. 官方参考示例与本地调试工具

- **纯 HTML + CSS 卡片示例（`emitDom`）**：`specs/examples/film-ticket-template/` — 胶片票根分享卡/书评卡（零 Canvas 代码，支持 `3:4` 与 `long` 自适应长图及 3 个自定义选项）
- **Canvas 2D 卡片示例（`emitCanvas`）**：`specs/examples/library-card-template/` — 复古图书馆借书卡（含多维雷达绘制）
- **应用主题示例**：`specs/examples/song-edition-theme/` — 宋刻青墨主题包（含相对路径 SVG 纸纹）
- **零安装 Chrome 本地预览工作台**：直接用浏览器打开 `specs/tools/card-template-preview.html`，即可本地加载/粘贴任意 `card.html`，一键切换书评/摘录、3:4/1:1/9:16/长图与自定义选项并实时查看导出 PNG 像素效果，无需反复打包导入 SeLis。
