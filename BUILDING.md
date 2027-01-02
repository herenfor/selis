# Building SeLis from Source · 从源码构建 SeLis

**English** ([Jump](#building-selis-from-source)) · **简体中文** ([跳转](#从源码构建-selis)) &nbsp;|&nbsp; Back to README: [English](README.md) · [简体中文](README.zh.md) · [繁體中文](README.zh-TW.md)

Official prebuilt release packages focus on **Windows (`x64`)** and **Android (`arm64`)**. Use this guide to run SeLis in development mode, build Windows or Android packages locally, or compile and troubleshoot SeLis on **Linux** from source.

---

## Building SeLis from Source

### Prerequisites & Common Commands

Requires [Node.js](https://nodejs.org/), [pnpm](https://pnpm.io/), [Rust](https://www.rust-lang.org/), and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
pnpm install
pnpm tauri:dev:core                # run desktop app in development mode
pnpm test:all                      # run the full test suite
pnpm test <path/to/file.test.ts>   # run a targeted unit test file
pnpm build:windows                 # build Windows installer in PowerShell
scripts/build-android.sh build     # build Android APK on Linux / WSL (requires Android SDK / NDK / JDK)
```

### Linux Source Build & Packaging Candidates

Install the GTK 3, WebKitGTK 4.1, and Fontconfig development packages for your distribution (for example `libgtk-3-dev`, `libwebkit2gtk-4.1-dev`, and the matching Fontconfig development package — `libfontconfig1-dev` or `libfontconfig-dev` — on Debian/Ubuntu; `gtk3`, `webkit2gtk-4.1`, and `fontconfig` on Arch Linux), plus [Node.js](https://nodejs.org/), [pnpm](https://pnpm.io/), and [Rust](https://www.rust-lang.org/).

```bash
pnpm install --frozen-lockfile
bash scripts/build-linux.sh --no-bundle      # standalone binary
bash scripts/build-linux.sh --bundles deb    # local Debian package
```

- **Build layout**: `scripts/build-linux.sh` sets `VITE_APP_PLATFORM=linux`, writes the frontend bundle to `dist/core-linux`, and outputs the binary under `src-tauri/target/linux-core/release/`.
- **Debian configuration**: Local `.deb` packaging metadata lives in [`src-tauri/tauri.linux-core.conf.json`](src-tauri/tauri.linux-core.conf.json) with desktop launcher templates in [`src-tauri/linux/`](src-tauri/linux/).
- **Flatpak candidate**: Local source-built sandbox packaging (not published on Flathub) is documented in [`packaging/flatpak/README.md`](packaging/flatpak/README.md). It reads books through the system file chooser / document portal and never requests whole-home access.
- **Arch Linux (`PKGBUILD`) candidate**: Local Arch build notes live in [`packaging/aur/README.md`](packaging/aur/README.md) (not uploaded to the AUR). Build it on Arch Linux only from a pinned local source archive.
- **Trust boundary**: Linux support remains experimental as GPU/Wayland behavior varies across distributions. Do not install Linux packages from third parties claiming to be official SeLis releases.

### Linux Graphics & Runtime Troubleshooting

- **GTK / WebKitGTK development packages**: If the build stops with `Install the GTK 3, WebKitGTK 4.1 and Fontconfig development packages for your distribution.`, install the packages listed above and verify `pkg-config --modversion webkit2gtk-4.1`. Do not force-install packages built for another distribution.
- **CJK fonts**: If Chinese, Japanese, or Korean text renders as empty boxes, install a system CJK font (`fonts-noto-cjk` on Debian/Ubuntu, `noto-fonts-cjk` on Arch) and restart SeLis. SeLis uses system fonts and does not bundle proprietary Windows fonts.
- **Blank window or stopped web process**: Keep terminal output and copy sanitized diagnostics via *Shelf → Settings → About → Diagnostic Log* → *Copy diagnostics*. The diagnostic summary includes only app version/edition, platform, architecture, package channel, WebKitGTK version, Linux session type (X11/Wayland), and graphics compatibility mode — never books, file paths, credentials, or log bodies. Include your distribution, session type, WebKitGTK version, and GPU driver details when opening an issue. Do not disable the WebKit sandbox, disable hardware acceleration globally, or delete your library as a first workaround.
- **DMA-BUF / GBM blank window**: Fully quit SeLis, then launch via the desktop launcher's **Graphics Compatibility Mode** action, or run:
  ```bash
  epub-reader --graphics-compatibility
  # or for a local Flatpak build:
  flatpak run dev.epubreader.app --graphics-compatibility
  ```
  This opts out of the DMA-BUF presentation path for that launch only without disabling the WebKit sandbox or compositing entirely. Because compatibility mode can cost rendering performance, normal launches keep the default path. Diagnostics report `enabled` when a recognized fallback is configured (this indicates configuration, not measured GPU utilization). If SeLis is already running, quit the existing process first.
- **Flatpak file access**: If a raw host path is rejected inside Flatpak, open the book through the file chooser / document portal instead of granting whole-home filesystem access, and include the original portal error if reporting a bug.
- **Dependency download or build retries**: If a network hiccup interrupts `pnpm install` or Cargo, rerun the same command so it reuses local caches or your configured mirror/proxy. Do not substitute untrusted prebuilt binaries.

### Developer Extension & Authoring Specs

- **Extension Pack v1**: Offline `.zip` format for custom Chromium app themes (`Ctrl+Shift+Alt+0` Safe Mode reset), sandboxed HTML/CSS/SVG/Canvas share & review card templates, reader CSS templates, and rating presets — see [`specs/extension-pack-v1.md`](specs/extension-pack-v1.md) and [`specs/tools/card-template-preview.html`](specs/tools/card-template-preview.html).
- **Upstream Authoring MCP v1**: Read-only local stdio MCP server (`pnpm --silent mcp:authoring`) for EPUB structural inspection, ruby/table extraction, static validation, and Chromium layout audits — see [`specs/authoring-mcp-v1.md`](specs/authoring-mcp-v1.md).

---

## 从源码构建 SeLis

SeLis 官方预编译发行包目前聚焦 **Windows (`x64`)** 与 **Android (`arm64`)**。如需在本地以开发模式调试、自行打包各端，或在 **Linux** 发行版上编译与排查图形环境问题，请参考以下指南。

### 基础依赖与常用命令

需要安装 [Node.js](https://nodejs.org/)、[pnpm](https://pnpm.io/)、[Rust](https://www.rust-lang.org/) 与 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
pnpm install
pnpm tauri:dev:core                # 以开发模式启动桌面版
pnpm test:all                      # 运行全量测试套件
pnpm test <path/to/file.test.ts>   # 运行定向单测文件
pnpm build:windows                 # PowerShell 构建 Windows 安装包
scripts/build-android.sh build     # Linux / WSL 构建 Android APK（需配置 Android SDK / NDK / JDK）
```

### Linux 源码构建与候选打包配置

安装当前发行版对应的 GTK 3、WebKitGTK 4.1 与 Fontconfig 开发包（Debian/Ubuntu 例如 `libgtk-3-dev`、`libwebkit2gtk-4.1-dev` 以及 `libfontconfig1-dev` 或 `libfontconfig-dev`；Arch Linux 为 `gtk3`、`webkit2gtk-4.1`、`fontconfig`），并准备好 [Node.js](https://nodejs.org/)、[pnpm](https://pnpm.io/) 与 [Rust](https://www.rust-lang.org/)。

```bash
pnpm install --frozen-lockfile
bash scripts/build-linux.sh --no-bundle      # 构建独立二进制
bash scripts/build-linux.sh --bundles deb    # 构建本地 Debian 安装包
```

- **产物目录**：构建入口会设置 `VITE_APP_PLATFORM=linux`，前端资源输出至 `dist/core-linux`，二进制产物位于 `src-tauri/target/linux-core/release/`。
- **Debian 打包配置**：本地 `.deb` 配置位于 [`src-tauri/tauri.linux-core.conf.json`](src-tauri/tauri.linux-core.conf.json)，桌面启动器模板位于 [`src-tauri/linux/`](src-tauri/linux/)。
- **Flatpak（本地候选配置）**：沙箱构建说明见 [`packaging/flatpak/README.md`](packaging/flatpak/README.md)（未提交至 Flathub）。应用通过系统文件选择器／文档门户读取书籍，不申请整个主目录访问权限。
- **Arch Linux（`PKGBUILD` 本地候选配置）**：构建说明见 [`packaging/aur/README.md`](packaging/aur/README.md)（未上传至 AUR），仅支持在 Arch Linux 上基于固定的本地源码归档构建。
- **安全提示**：Linux 端图形栈与 Wayland 兼容性仍在持续演进中；请勿安装任何第三方声称是 SeLis 官方发布的 Linux 安装包。

### Linux 图形与运行排障

- **GTK / WebKitGTK 开发包检查**：若构建以 `Install the GTK 3, WebKitGTK 4.1 and Fontconfig development packages for your distribution.` 停止，请安装上述开发包并用 `pkg-config --modversion webkit2gtk-4.1` 验证。切勿强行安装为其他发行版构建的二进制开发包。
- **CJK 中日韩字体**：若中文显示为空白方框，请安装系统 CJK 字体（Debian/Ubuntu 安装 `fonts-noto-cjk`，Arch 安装 `noto-fonts-cjk`）后重启应用。SeLis 调用系统字体，不随包携带商业或 Windows 系统字体。
- **空白窗口或 Web 进程意外终止**：请保留终端输出，并从「书架 → 设置 → 关于 → 诊断日志」进入「日志与诊断」，点击「复制诊断信息」。复制内容仅含应用版本与 edition、平台、架构、包渠道、WebKitGTK 版本、Linux 会话类型（X11/Wayland）与兼容模式状态，不含任何书籍、路径、凭据或日志正文。提交 Issue 时请一并附上发行版版本、桌面会话类型、WebKitGTK 版本与显卡驱动信息；不要把禁用 WebKit 沙箱、全局关闭硬件加速或清空书库当作首选排查手段。
- **DMA-BUF / GBM 报错导致白屏**：请先完全退出 SeLis，再从系统启动器右键选择「图形兼容模式」，或在终端运行：
  ```bash
  epub-reader --graphics-compatibility
  # 本地构建的 Flatpak 包请运行：
  flatpak run dev.epubreader.app --graphics-compatibility
  ```
  该参数仅在本次启动避开 DMA-BUF 呈现路径，不会禁用 WebKit 沙箱或整体关闭合成；由于兼容路径可能损耗部分渲染性能，常规启动仍保持默认路径。诊断信息中的 `enabled` 仅代表已配置兼容参数。若已有正在运行的 SeLis 进程，请先退出原进程再启动。
- **Flatpak 文件访问**：若宿主路径在沙箱内被拒绝，请通过系统文件选择器／文档门户选书，不要为此放开整个主目录权限；反馈问题时请保留门户返回的原始错误信息。
- **依赖下载或编译中断**：对同一条 `pnpm install` 或 Cargo 命令直接重试即可复用本地缓存或已配置的可信镜像／代理；请勿用来源不明的预编译包替代源码构建。

### 扩展包与上游做书 MCP 规范

- **开放扩展包 v1**：支持在「设置 → 扩展与模板」离线导入 `.zip` 扩展包（含高自由度应用主题、`Ctrl+Shift+Alt+0` 安全模式回退、沙盒化分享卡与书评卡模板、正文 CSS 与多维评分预设），详见 [`specs/extension-pack-v1.md`](specs/extension-pack-v1.md) 与本地预览台 [`specs/tools/card-template-preview.html`](specs/tools/card-template-preview.html)。
- **上游做书 MCP v1**：面向译书、EPUB 生成与自动修书工作流的本地只读 stdio MCP 服务（`pnpm --silent mcp:authoring`），详见 [`specs/authoring-mcp-v1.md`](specs/authoring-mcp-v1.md)。
