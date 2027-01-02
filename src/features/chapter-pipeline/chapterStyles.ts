import { imageLayoutPolicy, scrollMediaDefaultsCss } from "../../render/imageLayoutPolicy";
import { DEFAULT_SETTINGS, normalizeIllustrationLayout, TEXT_MEASURE, type IllustrationLayout, type ReaderSettings } from "../../render/settings";

/**
 * 表单整体仍会删除；只有这些不会提交、不会选择本地文件的 input 类型可留在
 * 无脚本章节中，以支持作者 CSS 的 :enabled/:disabled/:checked 状态。
 * 空 type 是 HTML 的 text 默认值，因此与显式 text 同等处理。
 */

export const VIEWER_ID = "epub-viewer";
export const VIEWER_TAG = "epub-viewer";

export const DEFAULT_FONT_FAMILY = `"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif`;

/** Escape a font family for a CSS quoted string, including CSS-significant
 * control characters that could otherwise terminate or inject declarations. */
export function escapeCssString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `);
}

/** 仅接受 #hex 或安全色名，防止书里的 bgcolor 注入任意 CSS */
export function isSafeColor(v: string): boolean {
  if (/^#[0-9a-fA-F]{3,8}$/.test(v.trim())) return true;
  const SAFE_NAMES = new Set([
    "white", "black", "ivory", "beige", "linen", "seashell", "floralwhite",
    "oldlace", "snow", "mistyrose", "lavender", "lavenderblush", "honeydew",
    "mintcream", "azure", "aliceblue", "lightyellow", "lightgoldenrodyellow",
    "papayawhip", "antiquewhite", "bisque", "wheat", "cornsilk",
    "lightgray", "lightgrey", "gainsboro", "silver", "gray", "grey",
    "whitesmoke", "lightblue", "lightcyan", "lightpink", "lightgreen",
  ]);
  return SAFE_NAMES.has(v.trim().toLowerCase());
}

export function buildFontFallbackCss(s: ReaderSettings): string {
  const fallbackFamily = s.customFontName
    ? `"${escapeCssString(s.customFontName)}", ${DEFAULT_FONT_FAMILY}`
    : DEFAULT_FONT_FAMILY;
  const headingFallbackFamily = s.splitHeadingFont === true && s.headingFontName
    ? `"${escapeCssString(s.headingFontName)}", ${DEFAULT_FONT_FAMILY}`
    : null;
  return `@layer epub-reader-font-fallback { :where(html) { font-family: ${fallbackFamily}; }${headingFallbackFamily
    ? ` :where(h1, h2, h3, h4, h5, h6) { font-family: ${headingFallbackFamily}; }`
    : ""} :where(html[data-reader-sample-fonts]) { font-family: ${DEFAULT_FONT_FAMILY}; } :where(html[data-reader-sample-fonts]) :where(h1,h2,h3,h4,h5,h6) { font-family: inherit; } }`;
}

export function fontFallbackCssChanged(prev: ReaderSettings, next: ReaderSettings): boolean {
  return (
    (prev.customFontName || "") !== (next.customFontName || "") ||
    (prev.splitHeadingFont === true) !== (next.splitHeadingFont === true) ||
    (next.splitHeadingFont === true && (prev.headingFontName || "") !== (next.headingFontName || ""))
  );
}

function sameCustomFonts(
  a?: readonly { family: string; url: string }[],
  b?: readonly { family: string; url: string }[],
): boolean {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === 0 && (b?.length ?? 0) === 0;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].family !== b[i].family || a[i].url !== b[i].url) return false;
  }
  return true;
}

/**
 * True only when the static CSS rules produced by `buildOverrideCss` change
 * structurally (not merely numeric typography values updated via root CSS
 * custom properties `--reader-font-size`, `--reader-line-height`,
 * `--reader-font-weight`, `--reader-letter-spacing`, `--reader-word-spacing`).
 */
export function overrideStylesheetChanged(prev: ReaderSettings, next: ReaderSettings): boolean {
  if ((prev.lineHeight !== undefined) !== (next.lineHeight !== undefined)) return true;
  if ((prev.fontWeight !== undefined) !== (next.fontWeight !== undefined)) return true;
  if ((prev.letterSpacingPx !== undefined) !== (next.letterSpacingPx !== undefined)) return true;
  if ((prev.wordSpacingPx !== undefined) !== (next.wordSpacingPx !== undefined)) return true;
  if (prev.readingMode !== next.readingMode) return true;
  if (normalizeIllustrationLayout(prev.illustrationLayout) !== normalizeIllustrationLayout(next.illustrationLayout)) {
    return true;
  }
  if ((prev.fontFamily || "") !== (next.fontFamily || "")) return true;
  if ((prev.forceFontOverride === true) !== (next.forceFontOverride === true)) return true;
  if ((prev.forceHorizontal === true) !== (next.forceHorizontal === true)) return true;
  if ((prev.txtIndent === true) !== (next.txtIndent === true)) return true;
  if ((prev.splitHeadingFont === true) !== (next.splitHeadingFont === true)) return true;
  const prevImportedBody = prev.fontSource !== "system" ? (prev.customFontName || "") : "";
  const nextImportedBody = next.fontSource !== "system" ? (next.customFontName || "") : "";
  if (prevImportedBody !== nextImportedBody) return true;
  const prevImportedHeading =
    prev.splitHeadingFont === true && prev.headingFontSource !== "system" ? (prev.headingFontName || "") : "";
  const nextImportedHeading =
    next.splitHeadingFont === true && next.headingFontSource !== "system" ? (next.headingFontName || "") : "";
  if (prevImportedHeading !== nextImportedHeading) return true;
  const prevBodyOverride = prev.forceFontOverride === true ? (prev.customFontName || "") : "";
  const nextBodyOverride = next.forceFontOverride === true ? (next.customFontName || "") : "";
  if (prevBodyOverride !== nextBodyOverride) return true;
  const prevHeadingOverride =
    prev.forceFontOverride === true && prev.splitHeadingFont === true ? (prev.headingFontName || "") : "";
  const nextHeadingOverride =
    next.forceFontOverride === true && next.splitHeadingFont === true ? (next.headingFontName || "") : "";
  if (prevHeadingOverride !== nextHeadingOverride) return true;
  return !sameCustomFonts(prev.customFonts, next.customFonts);
}

export function buildUserCss(customCss?: string): string {
  if (!customCss) return "";
  return `/* [L2] 用户自定义 CSS（允许覆盖） */\n${customCss}`;
}

/**
 * 正文内单张 `.illus` 插图的随文覆盖：只命中分页正文里非整页、非多图组、
 * 非链接图页的 `.illus`；`.cover`/`.kuchie`/`.duokan-image-fullscreen`
 * 与纯图片章节完全不受影响。
 * auto 仅在竖屏窄视口（宽/高 ≤ 3/5）生效；inline 始终生效；fullpage 不输出。
 */
export function buildInlineIllustrationCss(layout: IllustrationLayout | undefined): string {
  const mode = normalizeIllustrationLayout(layout);
  if (mode === "fullpage") return "";
  const selector = `#${VIEWER_ID}:not(.fullpage-image):not([data-reader-image-pages]) .illus:not(.cover):not(.kuchie):not(.duokan-image-fullscreen):not([data-reader-image-group]):not([data-reader-image-page-media])`;
  const rules = `/* [L3] 正文内插图随文：恢复自然比例与上下间距，不强制占满整页。 */
${selector} {
  display: block !important;
  height: auto !important;
  max-width: 100% !important;
  margin: 0.75em 0 !important;
  padding: 0 !important;
  break-inside: avoid;
}
${selector} img {
  width: auto !important;
  height: auto !important;
  max-width: 100% !important;
  max-height: calc(var(--reader-page-height, 100vh) - 1.5em) !important;
  object-fit: contain;
}`;
  if (mode === "inline") return rules;
  const indented = rules.split("\n").map((line) => (line ? `  ${line}` : line)).join("\n");
  return `/* auto：竖屏窄视口（宽高比 ≤ 3/5）自动随文，宽屏保持整页。 */\n@media (max-aspect-ratio: 3/5) {\n${indented}\n}`;
}

export interface OverrideCssOptions {
  /** 章节内是否存在正文内 `.illus` 目标；false 时不输出随文规则。缺省输出。 */
  includeInlineIllustration?: boolean;
}

export function buildOverrideCss(s: ReaderSettings, options?: OverrideCssOptions): string {
  const maxEm = TEXT_MEASURE.maxEm;

  // ---- L1 安全/阅读器底线：脚注 aside 必须从正文流隐藏 ----
  const securityCss = `
/* [L1 安全] 脚注内容（aside）：从正文流隐藏，由阅读器弹层显示。
   第二段兼容 script.js（LK 参考脚本）的书：<note> 内 aside 即弹注内容。 */
#${VIEWER_ID} aside[epub\\:type="footnote"],
#${VIEWER_ID} note aside { display: none !important; }`;

  // ---- L2 用户设置：段落行高/字重/字距/词距 ----
  const lineHeightCss = s.lineHeight !== undefined
    ? `/* [L2] 用户行高作用于正文容器，保留内嵌装饰自己的行高。 */
#${VIEWER_ID},
:where(#${VIEWER_ID}) :is(p, h1, h2, h3, h4, h5, h6, li, dt, dd,
  blockquote, figcaption, address, pre, td, th) {
  line-height: var(--reader-line-height, ${s.lineHeight}) !important;
}`
    : "";
  const typeCss = [
    s.fontWeight !== undefined ? `font-weight: var(--reader-font-weight, ${s.fontWeight}) !important;` : "",
    s.letterSpacingPx !== undefined
      ? `letter-spacing: var(--reader-letter-spacing, ${s.letterSpacingPx}px) !important;`
      : "",
    s.wordSpacingPx !== undefined
      ? `word-spacing: var(--reader-word-spacing, ${s.wordSpacingPx}px) !important;`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  // ---- L3 阅读器默认版心：只作用于页面直接子（reader-top） ----
  const measureCss = `
/* [L3 默认版心] viewer 直接子打 reader-top 标记；嵌套元素不在默认层。 */
:where(#${VIEWER_ID}:not([data-reader-vertical]) .reader-top) {
  max-width: ${maxEm}rem;
}
:where(#${VIEWER_ID}:not([data-reader-vertical])) .reader-top {
  margin-left: auto !important;
  margin-right: auto !important;
}
/* [L3-C15] viewer 顶层链接默认是 inline，包住 p/div 时版心宽度与 auto margin
   不生效。仅把已标记的页面级链接设为 block；书籍更具体的 display 仍可覆盖。 */
:where(#${VIEWER_ID} a.reader-top) {
  display: block;
}
/* [L3-C22] HTML 允许链接包住块级内容，但 inline 锚点可在多栏断点把同一
   目录项的装饰线与文字拆到两列。把这类结构当作原子导航块；选择器保持
   零特异性，书籍明确的 display / break-inside 仍可覆盖。 */
:where(#${VIEWER_ID} a:has(> :is(
  address, article, aside, blockquote, div, dl, fieldset, figure, figcaption,
  footer, h1, h2, h3, h4, h5, h6, header, hgroup, hr, main, nav, ol, p, pre,
  section, table, ul
))) {
  display: block;
  break-inside: avoid;
}`;

  // ---- L3 默认代码换行：为代码/预格式化文本中的超长行提供零特异性软换行。 ----
  const codeWrapCss = `
/* [L3] 标准代码标记与带行号的代码列表：溢出时允许软断行。 */
:where(
  #${VIEWER_ID} pre,
  #${VIEWER_ID} code,
  #${VIEWER_ID} div.code > ol.code-content > li
) {
  overflow-wrap: anywhere;
}
/* [L3] pre 的 UA white-space:pre 会禁止折行；保留空白但允许软换行。 */
:where(#${VIEWER_ID} pre) {
  white-space: pre-wrap;
}
/* [L3] 正文里没有断点的长串（网址、======、————）只在溢出时折行，
   不影响可正常断行的中文排版；书显式的 overflow-wrap 仍然优先。 */
:where(#${VIEWER_ID}:not([data-reader-vertical])) {
  overflow-wrap: break-word;
}
/* [L3] 书显式 overflow-wrap/word-wrap:normal 时，普通段落仍不能越过栏边界：
   word-break:break-word 同样只在一行放不下时折行；表格内段落不加，免改列宽。 */
:where(#${VIEWER_ID}:not([data-reader-vertical]) p:not(td *, th *)) {
  word-break: break-word;
}`;

  const compatCss = `/* [L5-C09] fit-content 多栏异常：由分页器运行时统一补偿。 */`;

  const paginatedMediaDefaults = imageLayoutPolicy({
    readingMode: s.readingMode,
    paginatedFillEligible: false,
  }).usePaginatedMediaDefaults;
  const imageDefaultsCss = paginatedMediaDefaults
    ? `
/* [L3/L1] 正文普通图片：只限制溢出，不覆盖书定义的高度；
   object-fit:contain 保证被列宽压缩时按比例缩放不拉伸。
   用零特异性，书的 img 规则（包括 class）可覆盖。 */
:where(#${VIEWER_ID}) img { max-width: 100%; object-fit: contain; }
:where(#${VIEWER_ID}) img, :where(#${VIEWER_ID}) video, :where(#${VIEWER_ID}) svg { max-height: 100%; }
/* [L3] 全页图片块：豁免版心限制，占满一整页（正文中的插图页）。 */
#${VIEWER_ID} .illus, #${VIEWER_ID} .kuchie, #${VIEWER_ID} .cover,
#${VIEWER_ID} .duokan-image-fullscreen {
  max-width: none !important;
  height: 100% !important;
  break-inside: avoid;
  margin: 0 !important;
  padding: 0 !important;
  display: flex !important;
  align-items: center;
  justify-content: center;
}
#${VIEWER_ID} .illus img, #${VIEWER_ID} .kuchie img, #${VIEWER_ID} .cover img,
#${VIEWER_ID} .duokan-image-fullscreen img {
  width: 100% !important;
  height: 100% !important;
  max-width: none !important;
  max-height: none !important;
  border: none !important;
  object-fit: contain;
}`
    : scrollMediaDefaultsCss(VIEWER_ID);
  const illustrationFlowCss = paginatedMediaDefaults && options?.includeInlineIllustration !== false
    ? buildInlineIllustrationCss(s.illustrationLayout)
    : "";
  const imageCss = `${imageDefaultsCss}${illustrationFlowCss}
/* [L3] 脚注标记小图标：随字号缩放，middle 对齐（书常用 top 顶到上一行）。 */
#${VIEWER_ID} sup img,
#${VIEWER_ID} .duokan-footnote img,
#${VIEWER_ID} .zhangyue-footnote img {
  height: 1.2em !important;
  width: auto !important;
  max-width: none !important;
  max-height: none !important;
  vertical-align: middle;
  border: 0;
}`;

  const escapeFamily = escapeCssString;
  const selectedFamilies = new Set<string>();
  if (s.fontSource !== "system" && s.customFontName) selectedFamilies.add(s.customFontName);
  if (s.splitHeadingFont === true && s.headingFontSource !== "system" && s.headingFontName) {
    selectedFamilies.add(s.headingFontName);
  }
  const fontFaceCss = (s.customFonts ?? [])
    .filter((f) => selectedFamilies.has(f.family))
    .map(
      (f) =>
        `/* [L2] 用户上传字体 */\n@font-face { font-family: "${escapeFamily(f.family)}"; src: url("${f.url}") format("truetype"); font-display: swap; }`
    )
    .join("\n");
  const bodyFontCss = s.customFontName && s.forceFontOverride === true
    ? `font-family: "${escapeFamily(s.customFontName)}" !important;`
    : "";
  const readingFonts = ":where(:root:not([data-reader-sample-fonts]))";
  const headingExclusion = s.splitHeadingFont === true
    ? ", h1, h2, h3, h4, h5, h6, h1 *, h2 *, h3 *, h4 *, h5 *, h6 *"
    : "";
  const descendantFontCss = bodyFontCss
    ? `
/* [L2] 用户开启覆盖书籍字体：选定字体覆盖正文后代（关闭时不输出；标题分开时让出 h1–h6）。 */
${readingFonts} :where(#${VIEWER_ID}) :not(pre, code, kbd, samp, tt, pre *, code *, kbd *, samp *, tt *, svg, svg *, math, math *${headingExclusion}) {
  ${bodyFontCss}
}`
    : "";
  const headingFontName = s.splitHeadingFont === true ? s.headingFontName : undefined;
  const headingFontCss = headingFontName && s.forceFontOverride === true
    ? `font-family: "${escapeFamily(headingFontName)}" !important;`
    : "";
  const headingOverrideCss = headingFontCss
    ? `
/* [L2] 用户开启覆盖书籍字体：标题（h1–h6）使用单独选择的标题字体；代码/公式保留原字体。 */
${readingFonts} :where(#${VIEWER_ID}) :is(h1, h2, h3, h4, h5, h6),
${readingFonts} :where(#${VIEWER_ID}) :is(h1, h2, h3, h4, h5, h6) :not(pre, code, kbd, samp, tt, svg, svg *, math, math *) {
  ${headingFontCss}
}`
    : "";
  const writingModeCss = s.forceHorizontal === true
    ? `
/* [L2/C-46] 可重排章节的强制横排：覆盖书籍 html/body、分页 viewer 及其普通后代。
   SVG 本身及其后代不匹配后代选择器；SVG 书籍显式 writing-mode 仍可保留。
   祖先属性仍会作为 SVG 未声明属性的继承值，纯 CSS 无法凭空恢复未声明的书籍继承态。 */
html, body, #${VIEWER_ID},
#${VIEWER_ID} :not(svg):not(svg *) {
  writing-mode: horizontal-tb !important;
  -webkit-writing-mode: horizontal-tb !important;
  text-orientation: mixed !important;
}`
    : "";
  const txtIndentCss = s.txtIndent === true
    ? `/* [L2] TXT 段首缩进（见 core/documentFormats）。 */\n#${VIEWER_ID} { --reader-txt-indent: 2em; }`
    : "";
  const typographyCss = [
    `html { font-size: ${s.fontSizePx}px !important; }`,
    `html { font-size: var(--reader-font-size, ${s.fontSizePx}px) !important; }`,
    s.fontFamily ? `html:where(:not([data-reader-sample-fonts])) { font-family: ${s.fontFamily}; }` : "",
    `html[data-reader-sample-fonts] { font-size: ${DEFAULT_SETTINGS.fontSizePx}px !important; }`,
    fontFaceCss,
    bodyFontCss ? `${readingFonts} body { ${bodyFontCss} }` : "",
    descendantFontCss,
    headingOverrideCss,
    `/* [L2] PC 阅读静止隐藏指针：宿主在本文档根上切换 data-reader-cursor-idle
   （见 ui/readerCursorIdle.ts）；移动鼠标即移除。 */`,
    `:root[data-reader-cursor-idle], :root[data-reader-cursor-idle] * { cursor: none !important; }`,
    writingModeCss,
    txtIndentCss,
  ]
    .filter(Boolean)
    .join("\n");

  return [
    `/* [L1/L3-C21] 正文只由 viewer 分页，不使用根页面原生滚动（clip 可防止 Blink 选区拖向边缘时滚动 body）。
   border-box 让书籍 body padding 包含在 100% 高度内，避免短章节也撑出滚动条。 */
html, body { position: relative; height: 100%; margin: 0 !important; box-sizing: border-box; overflow: hidden !important; overflow: clip !important; }`,
    `/* [L3-C14] 分页容器使用专用标签，不能以 inline 默认值参与多栏测量。 */
${VIEWER_TAG}#${VIEWER_ID} { display: block; height: 100%; overflow: hidden; margin: 0 auto; box-sizing: border-box; }`,
    securityCss,
    lineHeightCss,
    `/* [L2] 用户排版属性（未设置 = 跟随书）。 */
:where(#${VIEWER_ID}) :not(img) {
  ${typeCss}
}`,
    measureCss,
    codeWrapCss,
    compatCss,
    imageCss,
    typographyCss,
  ].join("\n");
}

export const LINKED_IMAGE_PAGES_CSS = `
#${VIEWER_ID} [data-reader-image-page="linked"] {
  display: flex; flex-direction: column; justify-content: center;
  height: 100%; width: 100%; box-sizing: border-box;
  padding-bottom: 28px;
  max-width: none !important; break-inside: avoid;
}
#${VIEWER_ID} [data-reader-image-page="linked"] > [data-reader-image-page-media] {
  flex: 0 1 auto; min-height: 0; height: auto !important; overflow: hidden;
}
#${VIEWER_ID} [data-reader-image-page="linked"] > [data-reader-image-page-media] img,
#${VIEWER_ID} [data-reader-image-page="linked"] > [data-reader-image-page-media] svg {
  width: auto !important; height: auto !important;
  max-width: 100% !important; max-height: 100% !important;
  display: block; object-fit: contain;
}
#${VIEWER_ID} [data-reader-image-page="linked"] > :not([data-reader-image-page-media]) {
  flex: 0 0 auto; margin-top: 0.5em !important; margin-bottom: 0 !important;
}`;

export const FULLPAGE_IMAGE_CSS = `
#${VIEWER_ID}.fullpage-image :not(img):not(svg):not(image) {
  width: 100% !important;
  box-sizing: border-box !important;
  height: var(--reader-fill-height, 100%) !important;
  margin: 0 !important;
  padding: 0 !important;
  max-width: none !important;
}
#${VIEWER_ID}.fullpage-image img,
#${VIEWER_ID}.fullpage-image svg {
  width: 100% !important;
  height: var(--reader-fill-height, 100%) !important;
  max-width: none !important;
  max-height: none !important;
  border: none !important;
  box-shadow: none !important;
  object-fit: contain;
}
#${VIEWER_ID}.fullpage-image svg { display: block; }`;

export const SCROLL_MODE_CSS = `
/* [L3 滚动] viewer 保留确定高度并自行提供纵向滚动范围：html/body 已被 L1 锁死
   不滚动，正文容器自然增高后由 viewer 提供纵向滚动，隐藏原生滚动条保持界面整洁。若这里放成 height:auto /
   overflow:visible，viewer 不再是滚动容器，scrollTop 赋值会静默失效。 */
${VIEWER_TAG}#${VIEWER_ID} {
  height: 100% !important;
  max-height: 100% !important;
  overflow-y: auto !important;
  overflow-x: hidden !important;
  scrollbar-width: none !important;
  -ms-overflow-style: none !important;
}
${VIEWER_TAG}#${VIEWER_ID}::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
}
/* [L3 滚动] 滚动图片尺寸只由 buildOverrideCss 里的零特异性默认值决定，
   这里不再写 img 的 max-width/height/height:auto 覆盖或整页图祖先重置：
   那会拆掉作者的高度约束（封面/彩页被放大到约 2 屏）。 */
/* [L3 滚动] 章末自然过渡卡片与进入下一章提示 */
.reader-chapter-end {
  display: flex !important;
  flex-direction: column !important;
  align-items: center !important;
  justify-content: center !important;
  padding: 48px 16px 80px 16px !important;
  margin-top: 40px !important;
  user-select: none !important;
  -webkit-user-select: none !important;
  box-sizing: border-box !important;
}
.reader-chapter-end .chapter-end-divider {
  display: flex !important;
  align-items: center !important;
  width: 100% !important;
  max-width: 320px !important;
  margin-bottom: 24px !important;
  color: inherit !important;
  opacity: 0.45 !important;
  font-size: 13px !important;
  letter-spacing: 2px !important;
}
.reader-chapter-end .chapter-end-divider::before,
.reader-chapter-end .chapter-end-divider::after {
  content: "" !important;
  flex: 1 !important;
  border-bottom: 1px dashed currentColor !important;
  opacity: 0.6 !important;
}
.reader-chapter-end .chapter-end-divider span {
  padding: 0 12px !important;
  white-space: nowrap !important;
}
.reader-chapter-end .chapter-end-next-btn {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  padding: 8px 24px !important;
  font-size: 14px !important;
  font-weight: 500 !important;
  color: inherit !important;
  background: rgba(128, 128, 128, 0.12) !important;
  border: 1px solid rgba(128, 128, 128, 0.25) !important;
  border-radius: 20px !important;
  cursor: pointer !important;
  transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, transform 0.2s ease, opacity 0.2s ease !important;
  outline: none !important;
}
@media (hover: hover) {
  .reader-chapter-end .chapter-end-next-btn:hover {
    background: rgba(128, 128, 128, 0.22) !important;
    border-color: rgba(128, 128, 128, 0.45) !important;
    transform: translateY(-1px) !important;
  }
}
.reader-chapter-end .chapter-end-next-btn:active {
  transform: translateY(0) !important;
  opacity: 0.8 !important;
}
.reader-chapter-end .chapter-end-hint {
  margin-top: 12px !important;
  font-size: 12px !important;
  color: inherit !important;
  opacity: 0.4 !important;
  letter-spacing: 0.5px !important;
}`;
