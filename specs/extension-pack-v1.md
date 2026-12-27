# SeLis Extension Pack Specification (v1)

> **定位（启下）**：面向下游读者、主题作者与分享卡二创者的公开扩展规范。以 **Chromium 内核（Windows WebView2 / Android WebView）** 为标准渲染基底，开放极高自由度的外观定制与分享卡/书评卡创作能力，同时守住「不碰本地书库文件、不暴露原生凭据、样式异常一键逃生」的宿主底线。

---

## 1. 包形态与安装方式

一个 **SeLis Extension Pack** 是一个标准 `.zip` 压缩包（推荐使用 `.selispack.zip` 或 `.zip` 扩展名），解压后的根目录（或唯一顶层子目录）包含一份 `manifest.json` 以及被引用的 `.css` / `.html` / 图片 / SVG / 字体等静态资源。

在 SeLis「设置 → 扩展与模板」中点击 **「导入扩展包 (.zip)」** 即可一键安装、启用、停用或删除；全平台（Windows / Android / Linux / Web）通用，纯离线运行。

- **包体上限**：单包解压后总大小默认 ≤ 24 MB，单文件 ≤ 8 MB，最多 128 个文件。
- **路径规则**：所有资源引用必须为相对路径（禁止 `..` 越界与绝对 URL 外链）。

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
- **本地资源自动重写**：`theme.css` 中的相对资源引用（如 `url("./paper.svg")`、`url("./fonts/my.woff2")`）会在激活时自动重写为本机 `blob:` URL，无需任何服务器或外链。
- **推荐优先覆盖的语义 CSS 变量**（版本升级稳定性最高）：
  - 基础表面：`--bg`、`--fg`、`--muted`、`--accent`、`--accent-foreground`
  - 面板与卡片：`--panel-bg`、`--panel-card`、`--panel-border`、`--ui-control-bg`
  - 菜单高亮：`--menu-surface`、`--menu-surface-hover`、`--menu-surface-border`
- **安全模式与逃生舱**：
  - 任何第三方 CSS 若写坏导致界面遮挡或不可见，用户可随时按 **`Ctrl + Shift + Alt + 0`**（或启动时附加 `?safe-mode=1`，或在「设置 → 扩展与模板」点击 **「安全模式：一键停用全部自定义样式」**）立即卸载所有扩展 CSS，绝不损坏书库与数据。

---

### 3.2 分享卡与书评卡模板（`contributes.cardTemplates`）

允许社区作者用 **HTML + CSS +（可选）纯前端 Canvas/SVG/JS** 自由创作摘录分享卡或书评分享卡，直接出现在 SeLis 的「分享卡」与「书评分享卡」样式列表中，支持实时预览、自定义控件与 1080px PNG 导出。

```json
{
  "id": "library-borrow-card",
  "name": "复古借书卡",
  "kinds": ["review", "excerpt"],
  "entry": "card.html",
  "preview": { "bg": "#f6f0e2", "fg": "#241f1a", "accent": "#9e3b2e" },
  "options": [
    { "key": "stampText", "label": "馆藏印章", "type": "text", "default": "SELIS 藏书" },
    { "key": "accentColor", "label": "印泥颜色", "type": "color", "default": "#9e3b2e" },
    { "key": "showLines", "label": "显示格线", "type": "boolean", "default": true },
    { "key": "paperStyle", "label": "纸张肌理", "type": "select", "default": "cream", "choices": [
      { "value": "cream", "label": "米黄旧卡" },
      { "value": "mint", "label": "青灰档案" }
    ]}
  ]
}
```

#### 沙盒隔离边界
- 模板页面运行在 **`<iframe sandbox="allow-scripts">`**（不含 `allow-same-origin`），**无法访问 `window.__TAURI_INTERNALS__`、主窗口 DOM、Cookie 或 IndexedDB**。
- 强制注入严格 CSP：`default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline' blob: data:; img-src data: blob:; font-src data: blob:;`，彻底阻断外部联网与隐私外泄；模板包内引用的相对图片/字体/CSS 在加载时自动内联为 `data:` URL。

#### 宿主注入的 `window.SeLisCard` SDK

SeLis 会自动向模板 `<head>` 注入轻量桥接脚本 `window.SeLisCard`，模板只需监听数据并输出 PNG：

```html
<script>
  window.SeLisCard.onData(async (payload) => {
    // 方式 A（最推荐，像素精准、支持任意特效）：绘制到 <canvas> 并提交
    const canvas = document.createElement("canvas");
    canvas.width = payload.width;   // 固定 1080
    canvas.height = payload.height || 1440;
    const ctx = canvas.getContext("2d");
    // ... 自由绘制 ...
    window.SeLisCard.emitCanvas(canvas, { truncated: false });

    // 方式 B（纯 SVG 矢量排版）：
    // window.SeLisCard.emitSvg(svgElement, { width: 1080, height: 1440 });

    // 方式 C（纯 HTML/CSS DOM 节点，借助 Chromium foreignObject 栅格化）：
    // await window.SeLisCard.emitDom(document.getElementById("card"), { width: 1080 });
  });
</script>
```

#### 推送数据 `payload`（`specVersion: 1`）

```ts
interface SeLisCardPayload {
  specVersion: 1;
  renderId: string;
  kind: "review" | "excerpt";
  width: 1080;
  /** 固定比例为像素高度（3:4=1440, 1:1=1080, 9:16=1920）；"long" 长图模式为 null（由模板自适应高度） */
  height: number | null;
  ratio: "3:4" | "1:1" | "9:16" | "long";
  book: {
    title: string;
    author?: string;
    chapter?: string;
    coverDataUrl?: string | null;
    coverTone?: string | null;
    readingTimeLabel?: string;
    dateLabel?: string;
  };
  /** 用户在模板 manifest.options 中调节的自定义参数值 */
  customOptions: Record<string, string | boolean | number>;
  /** kind === "review" 时提供 */
  review?: {
    rating: number;               // 1..10
    verdictLabel?: string;
    comment: string;
    quote: string;
    tags: string[];
    radarEnabled: boolean;
    dimensions: Array<{ id: string; label: string; score: number }>;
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
    accent?: string;
    marks: Array<{ start: number; end: number; kind: string }>;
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

用于向读者提供可复用的正文 CSS 样式片段，可在扩展面板一键复制或导入到阅读器的自定义 CSS 模板列表中。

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

## 4. 官方参考示例

仓库内置了两套可直接打包为 `.zip` 导入体验的最小范例：
- `specs/examples/song-edition-theme/` — 宋刻青墨应用主题包（含相对路径 SVG 纸纹）
- `specs/examples/library-card-template/` — 复古图书馆借书卡模板（同时支持书评雷达卡与摘录卡，带 3 个可调自定义选项）
