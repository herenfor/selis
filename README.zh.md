<div align="center">
  <img src="src-tauri/icons/source/app-icon.svg" width="76" height="76" alt="SeLis 应用图标">
  <h1>SeLis</h1>
  <p><strong>安静、克制、尊重原书排版的跨平台本地阅读器</strong></p>

  <p>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src=".github/readme/release.svg" alt="最新版本"></a>
    <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%C2%B7%20Android%20%C2%B7%20Linux-4a5568" alt="支持平台">
    <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-GPL--3.0-2b5b9e" alt="GPL-3.0 许可证"></a>
    <a href="https://afdian.com/a/herenfor"><img src="https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-%E8%B5%9E%E5%8A%A9%E6%94%AF%E6%8C%81-946ce6" alt="在爱发电赞助 SeLis"></a>
  </p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#立体书架与阅读体验">核心体验</a> ·
    <a href="#下载与安装">下载安装</a> ·
    <a href="#支持格式与功能矩阵">格式与功能</a> ·
    <a href="#从源码构建">源码构建</a> ·
    <a href="#赞助与致谢">赞助致谢</a>
  </p>
</div>

<p align="center">
  <img src=".github/readme/spatial-pointcloud.gif" width="880" alt="SeLis「现代 · 书口藏山」WebGL2 3D 点云书架与动态水墨山水">
</p>
<p align="center">
  <sub>「现代 · 书口藏山」立体书架实机画面 —— 真实书口点云、阅读进度金脉、书签红丝带与随时间呼吸的三维水墨山水</sub>
</p>

---

SeLis 是一款默认离线、零广告、零遥测的跨平台本地电子书与漫画阅读器。它尽量按书籍原本的设计呈现版心宽度、不对称边距、浮动布局、内嵌字体、插图与脚注，只在原书未作声明处提供恰当的默认排版；回到书架时，既可使用零开销的平面网格与列表，也可展开由 WebGL2 构筑的折纸与三维点云山水画卷。

## 立体书架与阅读体验

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>忠于原书的精微排版</h3>
      <p>保留原书百分比宽度、不对称边距、内嵌字体、Ruby 注音与固定版式。<code>Aa</code> 面板实时调节主题、字号、行高、字重、间距、边距与栏数，支持标题／正文独立设字、4 套内置样式预设与最多 12 套本地命名自定义 CSS 模板，随时一键恢复跟随原书。</p>
    </td>
    <td width="50%" valign="top">
      <h3>书口藏山 · WebGL2 立体书架</h3>
      <p>按需加载，不给平面书架增加负担；内置「文艺 · 折山」折纸书架与「现代 · 书口藏山」3D 高斯点云双风格，支持四季时令切换、山体贴合流云与 3D 宋元水墨亭舟游鱼景致。真实封面、未拉伸竖排书脊、书底红丝带书签、侧边笔记便签与书口阅读进度金脉均由真实阅读数据驱动，高性能模式可开启百万级微泼溅动态水墨山水。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>跨端跟手与护眼细节</h3>
      <p>桌面端配备贴合主题的自绘顶栏与最多 5 本书多标签；触屏端支持随时打断的跟手滑动／覆盖翻页、页角点按挂书签丝带与音量键连翻。内置繁简转换、自定义字符替换、三色色弱辅助与无损画面滤镜，只改变画面显示，绝不触碰原书文件。</p>
    </td>
    <td width="50%" valign="top">
      <h3>默认本地，隐私自持</h3>
      <p>无需账号，不收集任何统计或遥测数据。提供独立密码保护的本地隔离隐私书架与默认关闭的单书独立联网／JS 权限开关；跨设备衔接时，可在同一 Wi‑Fi 下扫码加密点对点直传，或接入你自己的 WebDAV 网盘（默认仅同步阅读进度与批注资料，并支持完全手动按需备份与下载原书）。</p>
    </td>
  </tr>
</table>

<p align="center">
  <img src=".github/readme/layout.svg" width="432" alt="Aa 实时排版面板与白底、羊皮纸、深灰、暗夜四套纸张主题切换">
  &nbsp;
  <img src=".github/readme/handoff.svg" width="432" alt="同一 Wi-Fi 局域网扫码加密点对点直传，不经过云端">
</p>

## 下载与安装

所有发行版均发布于 [**GitHub Releases**](https://github.com/herenfor/selis/releases/latest)，支持在应用内「设置 → 关于」检查新版本、阅读更新说明并覆盖升级（完整保留书架、阅读进度、书签与笔记）。

| 平台 | 系统要求 | 发行包形态 | 说明 |
| :--- | :--- | :--- | :--- |
| **Windows** | Windows 10 / 11 (`x64`) | 安装版 `.exe` · 免安装便携版 | 系统自带 WebView2；安装版支持应用内下载校验并重启升级 |
| **Android** | Android 7.0+ (`arm64`) | `.apk` 安装包 | 支持全面屏沉浸阅读、音量键翻页、互传扫码器与应用内校验覆盖升级 |
| **Linux** *(实验性)* | Ubuntu 24.04+ (`amd64`, glibc 2.39) | `.deb`（附 Flatpak / AUR 候选配置） | 需 GTK 3 与 WebKitGTK 4.1；已支持 WebDAV 同步、局域网互传与复制到书库 |

<details>
<summary><strong>展开各平台首次安装提示与更新说明（WebView2 / Android Play 保护提示 / Linux 候选包）</strong></summary>

- **Windows**：下载安装版或免安装版即可使用。Windows 10 / 11 已自带所需的 WebView2 运行时；较旧或精简版系统可能需要先安装 [常青版 WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。卸载程序默认保留本地书架、进度、笔记、书签与设置数据。
- **Android**：
  1. 在手机或平板上下载 `.apk` 文件并打开，按系统提示为当前浏览器或文件管理器开启「允许安装未知来源应用」。
  2. 安装完成后即可在桌面找到 **SeLis**。
  3. 应用未通过 Google Play 分发，首次安装时 Play 保护机制可能提示「无法识别的应用」，选择 **「更多详情 → 仍然安装」** 即可。
- **Linux（实验性）**：从 `0.4.1` 起，发行页提供在 Ubuntu 24.04 上构建的 `amd64` `.deb`（glibc 2.39，运行依赖 GTK 3 与 WebKitGTK 4.1）；更旧发行版请按下方源码说明自行构建。Linux 支持仍标注为实验性，真实 GPU / Wayland 行为与最低发行版范围尚未最终确定。
  - **Flatpak（候选）**：本地源码构建的沙箱包，未提交 Flathub，见 [`packaging/flatpak/README.md`](packaging/flatpak/README.md)。它通过系统文件选择器／文档门户读取书籍，不获取整个主目录访问权限。
  - **Arch Linux（AUR 候选）**：`PKGBUILD` 与构建说明见 [`packaging/aur/README.md`](packaging/aur/README.md)，尚未上传到 AUR，仅应在 Arch Linux 上基于固定的本地源码归档构建。
  - **安全边界**：请勿安装任何第三方声称是 SeLis 官方的 Linux 安装包。
- **检查与安装更新**：打开「设置 → 关于」即可检查新版本并查看更新说明——Windows 安装版与 Android 版下载校验完成后自动进入安装流程，Windows 免安装版直接跳转发布页下载新包；覆盖升级始终保留原有书架、进度、书签与笔记。

</details>

## 支持格式与功能矩阵

| 格式 | 支持范围与核心排版特性 |
| :--- | :--- |
| **EPUB 2 / 3** | 流式与固定版式（`pre-paginated`）、商业字体反混淆、内嵌音频／视频、RTL 翻页、竖排阅读与双页見開き分页（可一键强制转横排）、连续单图章节自动拼跨页、非标准结构缺失友好诊断与 DRM 提示 |
| **AZW3 (KF8)** | 原生离线解析，完整接入 `Aa` 实时排版、目录抽屉、全文搜索、高亮笔记与书签丝带 |
| **FB2** | 原生 FictionBook 解析，支持章节导航、文内插图与脚注弹层查看 |
| **TXT** | 自动识别并支持手动切换 UTF-8 / UTF-16 / GB18030 / GBK / Big5 等编码，自动提取章节目录，提供段首缩进与两端对齐开关，绝不改动原文件 |
| **CBZ / ZIP 漫画** | 自然页序、单页／双页对开、按原始宽高比无缝纵向长条滚动、识别 `ComicInfo` 阅读方向、双指缩放与滚动模式整条缩放、大体积压缩包窗口化流式加载 |
| **PDF** *(实验性)* | 本地离线直读与单页／双页统一页脚翻页，单页异常隔离不拖垮全书 |

<details>
<summary><strong>展开完整功能清单（书架与存储 · 阅读排版与书摘分享 · 同步互传与平台特性）</strong></summary>

- **书架、存储与安全隔离**
  - **灵活导入**：单本／批量选择、桌面拖拽、系统「打开方式」直开、整目录扫描按子目录自动建夹（导入前预览分组、随时可停止并保留已导入项）、可选按系列自动归入文件夹，以及「设置 → 存储」空闲自动监控文件夹导入。
  - **原位读取与书库管理**：Windows 与 Android 均支持原位读取或复制到书库（原文件移动后可重新连接）；「书籍信息」弹窗完整展示元数据、存储方式与一键复制路径；支持 SHA 内容自动去重、Windows 自定义与断点搬迁书库目录、资源管理器定位、单本或整夹导出原书（`.zip`）；默认删除仅移除本地记录，删除本地原文件需明确勾选确认。
  - **多维整理与立体视图**：封面网格、详细列表与按需加载的 WebGL2 立体书架（5 行 50 槽 LRU GPU 滑窗，支持所有内置及自定义配色、完整保留 OOM 与上下文恢复）；支持左上角自定义／智能书架切换、手动设置书籍阅读状态（在读／未读重头开始／已读完／搁置，保留笔记与高亮）、完整解析 EPUB 2/3 与 FB2 富元数据（多作者角色胶囊、系列与卷序、简介、出版社等），支持按文件夹、全部书籍、系列（多卷自动归组、按卷序排序）、作者与本机自定义多标签整理，以及收藏、文件夹叠层卡片、文件夹内独立排序、整夹批量选择与「新」标记。
  - **隐私书架与单书权限**：书架顶栏密码解锁独立本地密码保护隔离书架（仅隔离展示、不加密或移动原书文件），不参与全库搜索、局域网互传与云同步；单书外部联网与 JavaScript 执行权限默认关闭，开启前均需二次确认。
- **阅读、排版与批注分享**
  - **多元阅读模式**：单页翻页、双页对开（章末空余半页自动跨章拼合、平滑过章）与跨章连续滚动，按书独立记忆；桌面端最多保留 5 本书多标签；翻页动画支持滑动、覆盖（Cover）、淡入与无，触屏滑动随时可打断，点击区域支持可视化定制（含左侧点击下一页）。
  - **实时 `Aa` 排版引擎**：内置白底、羊皮纸、深灰、暗夜 4 套主题与最多 6 套自定义配色（支持为自定义主题配置 5 款自适应矢量背景纹理或本地壁纸，独立调节填充、透明度、柔光遮罩、模糊与书架／阅读页生效范围）；字号、行高、字重、字距、词距、段距、边距与栏数拖动实时生效，滑杆默认显示原书值并可一键恢复；支持自定义字体（标题／正文分离设字）及最多 12 套本地命名自定义 CSS 模板（内置 4 套常用预设）。
  - **排版还原与兼容**：严格保持原书百分比宽度、不对称边距、浮动与内嵌字体；分页模式支持按阅读区横竖比自动适配的正文插图排布（自动／随文混排／独立占页）；大字号下宽文字表格自动收窄不溢出并保持列宽比，整页插图、SVG 封面与行内脚注不失真；超长章节与多字体大书后台按需预备。
  - **导航、批注、书评、听书与可选 AI 辅助**：目录／书签／笔记三合一可调宽停靠抽屉（支持长目录折叠）、桌面预测展开与移动端单胶囊变形「灵动岛进度条」（拖动或点击跳转自动记录原位置并支持前后返回）、书内与全书架全文搜索（命中关键词居中预览）、最近删除笔记回收站、页角挂红丝带书签（支持 `Ctrl+Z` 撤销）；内置 1–10 分书籍评分、3–6 轴自定义多维雷达图、`#标签`、多样式 1080px 书摘与书评分享卡片（保留高亮、自定义重点色与横竖排 Ruby 注音）及可选 Bangumi 条目同步（Token 仅存系统凭证库）；模块化「听书朗读」支持系统原生语音（Windows WinRT、Android 锁屏后台续播与媒体控制、Linux `spd-say`）及 OpenAI 兼容在线语音接口，配合正文高亮、日语注音／脚注跳过规则与全屏「专注听书」视图；插图浮层支持缩放拖动、适配窗口、原始尺寸与保存原图（`Ctrl+S`）；脚注支持桌面悬停预览与点击固定滚动；繁简转换、自定义字符替换、灰度／反色／暗化／饱和度／锐化滤镜（按住对照原图）及红绿蓝三色色弱辅助；另提供默认关闭的可选 BYOK 外部 AI 阅读助手（支持 OpenAI Chat/Responses、Anthropic 与 Gemini，提供划词解惑、无剧透前情提要与书内问答，密钥仅存系统凭证库）。
- **同步、互传、平台与本地化**
  - **局域网设备互传**：同一 Wi‑Fi 下扫码或粘贴连接码完成一次性加密点对点配对，不经外部服务器；支持多批次双向传输阅读记录与可选原书，接收前展示体积并由接收方手动确认。
  - **WebDAV 云同步、可移植存档与设置备份**：可选连接坚果云或任意兼容 WebDAV 服务，自动同步阅读进度、书签、笔记、收藏、分类与自定义书架（多设备冲突按设备名与时间可视化选择），并支持按需备份原书、勾选流式下载与缺书一键恢复（隐私书架隔离，内置 SHA-256 去重与同名不同书安全隔离）；支持导出／导入 `.epubsave` 可移植阅读存档（导入缺书时支持按文件夹扫描或选文件依 SHA-256 指纹找回绑定），并支持独立导出／导入排版设置、自定义主题、应用偏好与可选自定义字体备份（`.zip`，热生效且自动排除敏感凭据）。
  - **平台专属体验**：Windows 提供主题自绘顶栏、全屏还原切换、文件资源管理器定位与引导式目录搬迁；Android 提供全面屏沉浸模式、屏幕常亮、电量显示、音量键连翻与方向互换、内置互传扫码器（仅扫码时请求相机权限）及逐层系统返回手势；全平台提供「上下间距调整」以在系统安全区外叠加额外留白，并内置图文并茂的「使用说明」。
  - **开放扩展包 v1 与上游做书 MCP v1**：在「设置 → 扩展与模板」离线导入 `.zip` 扩展包，自由定制高自由度 Chromium 应用主题（支持 `Ctrl+Shift+Alt+0` 安全模式一键逃生）、沙盒隔离的纯 HTML/CSS/SVG/Canvas 分享卡与书评卡模板（自定义选项自动持久化）、正文 CSS 与多维评分预设（详见 [`specs/extension-pack-v1.md`](specs/extension-pack-v1.md) 与本地调试工作台 [`specs/tools/card-template-preview.html`](specs/tools/card-template-preview.html)）；同时面向译书、EPUB 生成与自动修书工具提供本地只读 stdio MCP 服务（`pnpm --silent mcp:authoring`，见 [`specs/authoring-mcp-v1.md`](specs/authoring-mcp-v1.md)），覆盖结构画像、去注音与表格提取、静态体检及真实 Chromium 排版验收与截图预览。
  - **界面语言与动效**：原生支持 **简体中文**、**繁體中文**、**English** 与跟随系统实时切换（无需重启），提供浅色／深色外观与「减少动效」开关。

</details>

## 从源码构建

需要安装 [Node.js](https://nodejs.org/)、[pnpm](https://pnpm.io/)、[Rust](https://www.rust-lang.org/) 与 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
pnpm install
pnpm tauri:dev:core              # 以开发模式启动桌面版
pnpm test                        # 运行测试套件
pnpm build:windows               # PowerShell 构建 Windows 安装包
scripts/build-android.sh build   # Linux / WSL 构建 Android APK（需配置 Android SDK / NDK / JDK）
```

<details>
<summary><strong>展开 Linux 源码构建命令与图形排障指南（WebKitGTK / CJK 字体 / DMA-BUF 图形兼容模式 / Flatpak）</strong></summary>

### Linux 构建

安装 GTK 3、WebKitGTK 4.1 与 Fontconfig 开发包（Debian/Ubuntu 例如 `libgtk-3-dev`、`libwebkit2gtk-4.1-dev`，以及对应的 Fontconfig 开发包——`libfontconfig1-dev` 或 `libfontconfig-dev`；Arch 为 `gtk3`、`webkit2gtk-4.1`、`fontconfig`），并准备 [Node.js](https://nodejs.org/)、[pnpm](https://pnpm.io/) 与 [Rust](https://www.rust-lang.org/)。

```bash
pnpm install --frozen-lockfile
bash scripts/build-linux.sh --no-bundle      # 独立二进制
bash scripts/build-linux.sh --bundles deb    # 本地 Debian 安装包
```

入口会设置 `VITE_APP_PLATFORM=linux`，前端输出到 `dist/core-linux`，二进制位于 `src-tauri/target/linux-core/release/`。deb 打包配置在 [`src-tauri/tauri.linux-core.conf.json`](src-tauri/tauri.linux-core.conf.json)，desktop 模板在 [`src-tauri/linux/`](src-tauri/linux/)；Flatpak 与 AUR 候选分别见 [`packaging/flatpak/README.md`](packaging/flatpak/README.md) 和 [`packaging/aur/README.md`](packaging/aur/README.md)。

### Linux 排障

- **GTK/WebKitGTK 开发包**：若构建以 `Install the GTK 3, WebKitGTK 4.1 and Fontconfig development packages for your distribution.` 停止，安装上面的开发包，并用 `pkg-config --modversion webkit2gtk-4.1` 检查。不要强行安装为其他发行版构建的包。
- **中文字体**：若中文显示为空白方框，安装系统 CJK 字体（Debian/Ubuntu 为 `fonts-noto-cjk`，Arch 为 `noto-fonts-cjk`）后重启应用。SeLis 使用系统字体，不随包携带 Windows 字体。
- **空白窗口或 Web 进程终止**：保留终端输出，并从「书架 → 设置 → 关于 → 诊断日志」进入「日志与诊断」，点击「复制诊断信息」。复制内容只含应用版本与 edition、平台、架构、包渠道、WebKitGTK 版本、Linux 会话类型和兼容模式，不含书籍、路径、凭据或日志正文。反馈时附上发行版、桌面会话（X11/Wayland）、WebKitGTK 版本和 GPU 信息。不要把禁用 WebKit 沙箱、关闭硬件加速或清空书库当作首选处理；这些都不是已确认的修复。
- **DMA-BUF／GBM 报错导致白屏**：先完全退出，再从启动器选择「图形兼容模式」，或运行 `epub-reader --graphics-compatibility`；Flatpak 使用 `flatpak run dev.epubreader.app --graphics-compatibility`。它只为本次启动避开 DMA-BUF 呈现路径，不禁用 WebKit 沙箱，也不整体关闭合成。兼容路径可能损失性能，普通启动保持默认路径；诊断中的 `enabled` 只表示已配置兼容路径，不表示实际 GPU 使用或帧率已验证。原进程还在运行时会提示先退出，不会假装已切换它的渲染模式。
- **Flatpak 文件访问**：若宿主路径被拒绝，请通过文件选择器／文档门户选书，不要为此放开整个主目录；报告中保留门户返回的原始错误。
- **下载或构建失败**：对同一条 `pnpm install` 或 Cargo 命令正常重试，复用已有本地缓存或工具中配置的可信镜像／代理；不要用来源不明的预编译包替代构建。AUR 只支持在 Arch 上构建。

</details>

## 路线图与反馈

- **演进方向**：语义搜索（理解含义而不止字面匹配） · 严格附带原文引用的书中 AI 问答 · 章节与全书摘要 · macOS / Linux 正式版 / iOS 构建。
- **问题反馈**：遇到问题或有建议，欢迎在 [Issues](https://github.com/herenfor/selis/issues) 中提出——每一条都会被认真读完。请附上所用平台与「设置 → 关于」中的版本号；若仅在特定书籍复现，也请注明书名。
- **特别致谢**：感谢 [mcss1314](https://github.com/mcss1314)（**主要测试人员**）长期承担版本测试、问题复现与细致反馈。

## 赞助与致谢

<p align="center">
  <a href="SPONSORS.md"><img src=".github/readme/sponsors.svg" width="860" alt="SeLis 赞助致谢名单（爱发电支持者）"></a>
</p>

SeLis 免费开源，无广告、无追踪，所有功能对每一位读者平等开放。如果它为你的日常阅读带来了一方安静与便利，欢迎通过爱发电支持项目的持续打磨与维护：

<p align="center">
  <a href="https://afdian.com/a/herenfor"><img src="https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-%E6%94%AF%E6%8C%81%20SeLis-946ce6?style=for-the-badge" alt="在爱发电赞助 SeLis"></a>
</p>

上方鸣谢画卷每日通过爱发电自动同步（涵盖 `✦ 星火鸣谢`、`◈ 执灯支持` 与 `微光同行` 三档支持者，按时间倒序展示），完整永久名册收录于 [`SPONSORS.md`](SPONSORS.md)，并随每个发行版静态收录至阅读器「设置 → 关于 → 致谢与赞助」（当年度星火鸣谢支持者亦会展示于版本更新说明底部）。赞助完全自愿；点亮 Star、向朋友推荐或在 Issues 中反馈问题，同样是对项目珍贵的支持。

## 许可

Copyright © 2026 HeRenFor。

SeLis 的原创代码自 `v0.4.0` 起采用 [GNU General Public License v3.0（`GPL-3.0-only`）](LICENSE) 开源许可证提供。

- 你可以依据 GPL-3.0 条款自由使用、研究、修改与再分发本软件；任何对外分发的修改版本或包含 SeLis 原创代码的衍生作品，均须作为整体同样以 GPL-3.0 协议开放完整源代码，并保留原有版权与许可声明。
- 本许可证**不授予**使用 **SeLis** 名称、应用图标及官方应用标识（`dev.epubreader.app`、`dev.epubreader.ai`、`dev.herenfor.epubreader`）的商标权利；第三方修改版或重打包分发版本必须更换名称、图标与包名，不得冒充官方版本。
- 第三方组件继续遵守各自原有的许可证（MIT、Apache-2.0、MPL-2.0、BSD、ISC、Zlib、Unicode-3.0 等）；完整清单、版权声明、许可证文本和源码位置见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

关于品牌标识保留、代码贡献约定、单独商业授权咨询以及历史版本的授权边界（`v0.2.2` 及之前为 Apache-2.0，`v0.2.3`–`v0.3.11` 为 PolyForm Strict 1.0.0），详见 [LICENSING.md](LICENSING.md)。
