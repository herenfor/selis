<div align="center">
  <img src="src-tauri/icons/source/app-icon.svg" width="76" height="76" alt="SeLis App Icon">
  <h1>SeLis</h1>
  <p><strong>A quiet, restrained, cross-platform local reader that respects the book's original typography</strong></p>

  <p>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src=".github/readme/release.svg" alt="Latest release"></a>
    <img src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20Android%20%C2%B7%20Linux-4a5568" alt="Supported platforms">
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-2b5b9e" alt="GPL-3.0 License"></a>
    <a href="https://afdian.com/a/herenfor"><img src="https://img.shields.io/badge/Afdian-Sponsor-946ce6" alt="Sponsor SeLis on Afdian"></a>
  </p>

  <p>
    <strong>English</strong> · <a href="README.zh.md">简体中文</a>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#spatial-shelf-and-reading-experience">Highlights</a> ·
    <a href="#download-and-install">Download</a> ·
    <a href="#supported-formats-and-feature-matrix">Formats &amp; Features</a> ·
    <a href="#building-from-source">Build</a> ·
    <a href="#sponsors-and-credits">Sponsors</a>
  </p>
</div>

<p align="center">
  <img src=".github/readme/spatial-pointcloud.gif" width="880" alt="SeLis Fore-edge Mountains WebGL2 3D point-cloud bookshelf with living ink-wash landscape">
</p>
<p align="center">
  <sub>Live capture of the "Fore-edge Mountains" spatial bookshelf — real point-cloud fore-edges, golden reading-progress veins, crimson silk bookmark ribbons, and a living 3D ink-wash landscape</sub>
</p>

---

SeLis is an offline-first, ad-free, telemetry-free local ebook and comic reader. It presents page widths, asymmetric margins, floats, embedded fonts, illustrations, and footnotes as their creators designed them, supplying sensible defaults only where a book leaves them unspecified. Back on the shelf, switch effortlessly between zero-overhead 2D Grid/List views and a lazy-loaded WebGL2 folded-paper or 3D point-cloud landscape.

## Spatial Shelf and Reading Experience

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Faithful Micro-Typography</h3>
      <p>Preserves percentage widths, asymmetric margins, embedded fonts, ruby annotations, and fixed layouts. The compact <code>Aa</code> panel adjusts themes, size, line height, weight, spacing, margins, and columns live — with separate heading/body fonts, 4 built-in presets, and up to 12 locally saved custom CSS templates that reset to follow the book in one tap.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Fore-edge Mountains · WebGL2 Spatial Shelf</h3>
      <p>Lazy-loaded with zero overhead on 2D views, offering both literary folded-paper <strong>Zheshan</strong> and modern <strong>Fore-edge Mountains</strong> 3D Gaussian point-cloud styles with four-season atmosphere, terrain-following mountain mist, and 3D Song/Yuan ink-wash pavilions, skiff, and swimming fish. Real covers, unstretched vertical spines, crimson silk bookmark ribbons, side note tabs, and golden fore-edge progress veins map strictly to real library data, with a High-performance mode for million-splat living ink-wash mountains.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Fluid Motion and Eye Comfort</h3>
      <p>Desktop brings a theme-matched custom title bar and up to 5 book tabs; touch devices offer interruptible finger-following slide/cover page turns, corner-tap bookmark ribbons, and volume-key turning. Built-in Traditional/Simplified Chinese conversion, custom character replacement, RGB colour-weakness assistance, and lossless visual filters alter only the screen, never the book file.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Local by Default, Private by Design</h3>
      <p>No account required and zero telemetry collected. Includes a password-protected isolated Private Shelf plus per-book network and JavaScript permission switches (off by default). When you want cross-device continuity, pair over local Wi‑Fi via QR code for encrypted P2P transfer, or connect your own WebDAV server (syncing reading metadata automatically, with opt-in manual original-book backup and on-demand download).</p>
    </td>
  </tr>
</table>

<p align="center">
  <img src=".github/readme/layout.svg" width="432" alt="Live Aa typography panel switching between Light, Sepia, Gray, and Night paper themes">
  &nbsp;
  <img src=".github/readme/handoff.svg" width="432" alt="Encrypted QR-paired LAN peer-to-peer transfer over local Wi-Fi without any cloud">
</p>

## Download and Install

Every release is published on [**GitHub Releases**](https://github.com/herenfor/selis/releases/latest). Open *Settings → About* inside the app to check for updates, inspect release notes, and upgrade in place (your shelf, progress, bookmarks, and notes are always preserved).

| Platform | Requirements | Packages | Notes |
| :--- | :--- | :--- | :--- |
| **Windows** | Windows 10 / 11 (`x64`) | Installer `.exe` · Portable build | Built-in WebView2; installer supports verified in-app download and restart upgrade |
| **Android** | Android 7.0+ (`arm64`) | `.apk` package | Edge-to-edge reading, volume-key page turns, QR transfer scanner, verified in-app update |
| **Linux** *(experimental)* | Ubuntu 24.04+ (`amd64`, glibc 2.39) | `.deb` (plus Flatpak / AUR candidates) | Requires GTK 3 & WebKitGTK 4.1; supports WebDAV sync, LAN transfer, and copy-on-import |

<details>
<summary><strong>First-time installation notes and updating details (WebView2 / Android Play Protect / Linux candidates)</strong></summary>

- **Windows**: Download the installer or the portable build. Windows 10 and 11 already include the required WebView2 runtime; older or trimmed-down systems may need to install the [evergreen WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/) first. The uninstaller keeps your local library, reading progress, notes, bookmarks, and settings by default.
- **Android**:
  1. Download the `.apk` file on your phone or tablet and open it, enabling *Allow installing unknown apps* for your browser or file manager when prompted.
  2. Once installed, **SeLis** appears on your home screen.
  3. Because the app is not distributed through Google Play, Play Protect may warn about an unrecognised app on first install — choose ***More details → Install anyway***.
- **Linux (experimental)**: Starting with `0.4.1`, releases include an `amd64` `.deb` built on Ubuntu 24.04 (glibc 2.39), requiring GTK 3 and WebKitGTK 4.1; on older distributions, build from source using the instructions below. Linux support remains marked experimental, and native GPU/Wayland behavior as well as minimum older distributions are not yet final.
  - **Flatpak (candidate)**: A source-built sandbox package not submitted to Flathub. See [`packaging/flatpak/README.md`](packaging/flatpak/README.md). It reads books via the system file chooser/document portal and never receives whole-home access.
  - **Arch Linux (AUR candidate)**: The `PKGBUILD` and notes live in [`packaging/aur/README.md`](packaging/aur/README.md) (not uploaded to the AUR). Build it only on Arch Linux from the pinned local source archive.
  - **Trust boundary**: Do not install Linux packages from any third party claiming to be an official SeLis release.
- **Updating**: Open *Settings → About* to check for updates and read release notes. The Windows installer and Android builds download, verify, and launch the installer automatically; the Windows portable build links straight to the new release archive. Upgrading over an existing installation always preserves your library, progress, bookmarks, and notes.

</details>

## Supported Formats and Feature Matrix

| Format | Scope and Core Capabilities |
| :--- | :--- |
| **EPUB 2 / 3** | Reflowable & fixed-layout (`pre-paginated`), commercial font deobfuscation, embedded audio/video, RTL progression, vertical writing mode with single & two-page spread pagination (plus force-horizontal toggle), consecutive single-image spread pairing, nonstandard structure diagnostics, and DRM notices |
| **AZW3 (KF8)** | Native offline parsing with full access to `Aa` live typography, contents drawer, full-text search, highlights/notes, and bookmark ribbons |
| **FB2** | Native FictionBook parsing with chapter navigation, inline illustrations, and footnote popovers |
| **TXT** | Auto-detection and manual selection for UTF-8, UTF-16, GB18030/GBK, Big5, and legacy encodings; automatic chapter extraction, paragraph indent and full-justification toggles, leaving source files untouched |
| **CBZ / ZIP Comics** | Natural page ordering, single/two-page spreads, seamless aspect-preserving vertical strip scrolling, `ComicInfo` RTL support, pinch and whole-strip zoom, and windowed streaming for large archives |
| **PDF** *(experimental)* | Local offline reading with unified single/two-page footer navigation and per-page fault isolation |

<details>
<summary><strong>Expand full feature list (Library & Storage · Reading, Annotations & Share Cards · Sync, Platform & Localisation)</strong></summary>

- **Library, Storage, and Security Isolation**
  - **Flexible importing**: Single or batch file picker, desktop drag-and-drop, system *Open with SeLis*, full-directory scanning into matching shelf folders (with pre-import preview and cancellable progress), optional auto-filing by series on import, plus an automatic watched folder in *Settings → Storage* that scans when the shelf is idle.
  - **In-place reading or library copies**: Both Windows and Android let you read books directly from original locations or copy them into the app library (with file reconnection if moved); *Book Info* surfaces rich metadata, storage details, and one-tap copyable paths; automatic SHA duplicate detection, guided Windows library directory relocation, reveal in File Explorer, and original book export (single or `.zip`). Shelf deletion defaults to removing local records only, with explicit opt-in required to delete local files.
  - **Shelf organisation and spatial views**: Cover grid, detailed list, and lazy-loaded WebGL2 Spatial Shelf (5-row, 50-slot LRU GPU sliding window with native adaptation for all built-in and custom themes plus OOM/context-loss recovery); custom and rule-based smart shelves in the top-left switcher, manual reading statuses (Reading, Unread / Start Over, Finished, Shelved — preserving notes and highlights), full EPUB 2/3 and FB2 rich metadata (multi-author role pills, series & volume order, descriptions, publisher), unified arrangement by Folder, All Books, Series (multi-volume grouping and volume-order sorting), Author, and local custom multi-tags, plus favourites, stacked folder cards, independent per-folder sorting, batch selection, and "new" badges.
  - **Private shelf and per-book permissions**: Password-protected isolated local Private Shelf (isolates visibility without encrypting or moving source files) excluded from library-wide search, LAN transfer, and cloud sync; per-book network access and JavaScript execution default to off and require explicit confirmation.
- **Reading, Typography, Annotations, and Share Cards**
  - **Reading modes and motion**: Single-page, two-page spread (with automatic cross-chapter half-page pairing and smooth chapter handoffs), and continuous cross-chapter scrolling, remembered per book; up to 5 open book tabs; slide, cover, fade, or instant page turns with interruptible touch drags and visual tap-zone customisation (including left-side tap for next page).
  - **Live `Aa` typography engine**: 4 built-in page themes (Light, Sepia, Gray, Night) plus up to 6 custom colour themes with optional background media (5 theme-adaptive SVG textures or local custom wallpapers with fit, opacity, scrim, blur, and shelf/reader scope controls); live sliders for size, line height, weight, letter/word/paragraph spacing, margins, and columns reflecting each book's defaults with one-tap reset; custom font override with separate heading and body fonts, plus up to 12 locally named custom CSS templates and 4 built-in presets.
  - **Layout fidelity and compatibility**: Preserves percentages, asymmetric margins, floats, and embedded fonts; paginated mode supports aspect-ratio adaptive in-text illustration layout (Auto / Inline / Separate page); wide text tables wrap cleanly without overflowing columns while pre-formatted tables stay intact; full-page illustrations, single-image SVG covers, and inline footnote markers keep proper aspect ratios; heavy chapters prepare asynchronously in the background.
  - **Navigation, notes, reviews, TTS read-aloud, and optional AI aids**: Unified resizable docked drawer for contents (collapsible branches), bookmarks, and notes; predictive desktop & morphing mobile Dynamic Island progress scrubber with automatic jump-origin capture and back/forward history; in-book and full-library streaming search (with keyword-centered snippets) plus a recently deleted notes recycle bin; crimson bookmark ribbons with corner-tap toggle and `Ctrl+Z` undo; 1–10 book ratings with customizable 3–6 axis radar charts, `#tags`, styled 1080px excerpt & review share cards (preserving highlights, ruby, and custom accents), and optional Bangumi v0 sync (Access Token stored in the OS credential store); modular TTS read-aloud supporting native OS voices (Windows WinRT, Android lock-screen background playback via MediaSession, Linux `spd-say`) and OpenAI-compatible online endpoints with live highlighting, ruby/footnote rules, and a full-screen Focus Listen view; illustration viewer with zoom, pan, fit/original size, and *Save Original Image* (`Ctrl+S`); hover/pinned footnote popovers; Traditional/Simplified conversion, custom character replacements, grayscale/invert/dim/saturation/sharpen filters (press-and-hold original comparison), and adjustable RGB colour-weakness assistance; plus an opt-in BYOK external AI reading assistant (off by default; supports OpenAI Chat/Responses, Anthropic, and Gemini for selection explanations, anti-spoiler recaps, and grounded in-book Q&A with OS credential-store key storage).
- **Sync, Transfer, Per-Platform Polish, and Localisation**
  - **LAN device transfer**: One-time encrypted QR or code pairing over the same Wi‑Fi with no external servers; multi-batch bidirectional transfer of progress, bookmarks, notes, and optional book files with pre-receive size preview and manual confirmation.
  - **WebDAV sync, portable archives, and settings backups**: Opt-in Nutstore or compatible WebDAV sync automatically syncs reading metadata (progress, bookmarks, notes, favourites, folders, custom shelves) with visual multi-device progress conflict selection, plus on-demand original-book backup, selective streaming download, and missing-book cloud restore (Private Shelf isolated, with SHA-256 deduplication and safe rename isolation); export/import `.epubsave` portable archives (with folder-scan or file-pick SHA-256 matching to relocate missing books during import preview), plus standalone `.zip` backup/restore for typography settings, custom themes, app preferences, and optional custom fonts (hot-applied, excluding sensitive credentials).
  - **Platform craft**: Windows custom theme-aware title bar with fullscreen restore, File Explorer reveal, and guided library migration; Android edge-to-edge immersive mode, keep-screen-on, battery indicator, volume-key continuous turning and swap, built-in QR scanner (camera permission requested only when scanning), and step-by-step system back gestures; cross-platform extra Top/Bottom Margin Offset on top of system safe areas and an illustrated User Guide.
  - **Open Extension Pack v1 & Upstream Authoring MCP v1**: Import offline `.zip` packs in *Settings → Extensions & Templates* for high-freedom Chromium app themes (with `Ctrl+Shift+Alt+0` Safe Mode), sandboxed HTML/CSS/SVG/Canvas share & review card templates with persisted custom options, reader CSS, and rating presets (see [`specs/extension-pack-v1.md`](specs/extension-pack-v1.md) & [`specs/tools/card-template-preview.html`](specs/tools/card-template-preview.html)); upstream EPUB generators, translation workflows, and auto-repair agents can connect via the read-only local stdio MCP server (`pnpm --silent mcp:authoring`, [`specs/authoring-mcp-v1.md`](specs/authoring-mcp-v1.md)) for structural inspection, validation, real Chromium dark-mode/overflow layout audits, and visual PNG previews.
  - **Languages and accessibility**: Instant live switching across **简体中文**, **繁體中文**, **English**, and system default without restarting, alongside light/dark appearance and Reduced Motion support.

</details>

## Building from Source

Requires [Node.js](https://nodejs.org/), [pnpm](https://pnpm.io/), [Rust](https://www.rust-lang.org/), and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
pnpm install
pnpm tauri:dev:core              # run desktop app in development mode
pnpm test                        # run the test suite
pnpm build:windows               # build Windows installer in PowerShell
scripts/build-android.sh build   # build Android APK on Linux / WSL (requires Android SDK / NDK / JDK)
```

<details>
<summary><strong>Linux source build commands and graphics troubleshooting (WebKitGTK / CJK fonts / DMA-BUF Compatibility Mode / Flatpak)</strong></summary>

### Linux Build

Install the GTK 3, WebKitGTK 4.1 and Fontconfig development packages (for example `libgtk-3-dev`, `libwebkit2gtk-4.1-dev` and the matching Fontconfig development package — `libfontconfig1-dev` or `libfontconfig-dev` — on Debian/Ubuntu; `gtk3`, `webkit2gtk-4.1` and `fontconfig` on Arch), plus [Node.js](https://nodejs.org/), [pnpm](https://pnpm.io/) and [Rust](https://www.rust-lang.org/).

```bash
pnpm install --frozen-lockfile
bash scripts/build-linux.sh --no-bundle      # standalone binary
bash scripts/build-linux.sh --bundles deb    # local Debian package
```

The entry sets `VITE_APP_PLATFORM=linux`, writes the frontend to `dist/core-linux`, and puts the binary under `src-tauri/target/linux-core/release/`. The deb packaging lives in [`src-tauri/tauri.linux-core.conf.json`](src-tauri/tauri.linux-core.conf.json) with the desktop template in [`src-tauri/linux/`](src-tauri/linux/); the Flatpak and AUR candidates are documented in [`packaging/flatpak/README.md`](packaging/flatpak/README.md) and [`packaging/aur/README.md`](packaging/aur/README.md).

### Linux Troubleshooting

- **GTK/WebKitGTK development packages**: if the build stops with `Install the GTK 3, WebKitGTK 4.1 and Fontconfig development packages for your distribution.`, install the packages above and check `pkg-config --modversion webkit2gtk-4.1`. Do not force-install packages built for another distribution.
- **CJK fonts**: if Chinese text appears as empty boxes, install a system CJK font (`fonts-noto-cjk` on Debian/Ubuntu, `noto-fonts-cjk` on Arch) and restart the app. SeLis uses system fonts and does not bundle Windows fonts.
- **Blank window or stopped web process**: keep the terminal output and copy diagnostics from *Shelf → Settings → About → Diagnostic Log* → *Copy diagnostics*. The copy contains the app version and edition, platform, architecture, package channel, WebKitGTK version, Linux session type and compatibility mode; it does not contain books, paths, credentials or log text. Include the distribution, desktop session (X11/Wayland), WebKitGTK version and GPU details. Do not disable the WebKit sandbox, turn off hardware acceleration or delete the library as a first workaround; these are not established fixes.
- **DMA-BUF/GBM blank window**: fully quit SeLis, then use the launcher's **Graphics Compatibility Mode** action, or run `epub-reader --graphics-compatibility` (`flatpak run dev.epubreader.app --graphics-compatibility` for Flatpak). This opts out of the DMA-BUF presentation path for this launch only, without disabling the WebKit sandbox or compositing entirely. It can cost performance, so normal launches keep their default rendering path. Diagnostics report `enabled` when a recognized fallback is configured; this is not a measurement of GPU use or frame rate. If SeLis is already running normally, the action asks you to quit first rather than silently claiming to change that process.
- **Flatpak file access**: if a host path is rejected, choose the book through the file chooser/document portal. Do not grant whole-home access to work around it. Keep the original portal error in the report.
- **Downloads/build failures**: retry the same `pnpm install` or Cargo command. Reuse the existing local cache or a trusted mirror/proxy configured in the tool; do not replace the build with an unknown prebuilt package. AUR builds are supported on Arch only.

</details>

## Roadmap and Feedback

- **Roadmap**: Semantic search that understands meaning beyond exact keywords · AI-assisted Q&A grounded in the book with verbatim citations · Chapter and book summaries · macOS, stable Linux, and iOS builds.
- **Feedback**: Bugs and suggestions are welcome in [Issues](https://github.com/herenfor/selis/issues) — every report gets read. Please include your platform and app version (*Settings → About*), plus the book title if an issue is book-specific.
- **Special thanks**: Grateful to [mcss1314](https://github.com/mcss1314) (**Primary tester**) for ongoing release testing, bug reproduction, and thoughtful feedback.

## Sponsors and Credits

<p align="center">
  <a href="SPONSORS.md"><img src=".github/readme/sponsors.svg" width="860" alt="SeLis Sponsors — Starlight Benefactors, Lantern Patrons, and Afdian Supporters"></a>
</p>

SeLis is free and open-source software — all features are open to everyone with no ads or tracking. If SeLis has brought a quiet corner to your daily reading and you would like to support its ongoing craft and maintenance, you can sponsor the project on Afdian:

<p align="center">
  <a href="https://afdian.com/a/herenfor"><img src="https://img.shields.io/badge/Afdian-Sponsor%20SeLis-946ce6?style=for-the-badge" alt="Sponsor SeLis on Afdian"></a>
</p>

The credit scroll above syncs automatically from Afdian every day across three tiers (`✦ Starlight Benefactors`, `◈ Lantern Patrons`, and `Supporters`, newest first). The complete permanent honor roll lives in [`SPONSORS.md`](SPONSORS.md), and each release bundles a static snapshot under *Settings → About → Thanks & Sponsors* (annual Starlight Benefactors are also featured at the bottom of in-app release notes). Sponsorship is completely voluntary — starring the repository, sharing SeLis with friends, or reporting issues helps just as much.

## License

Copyright © 2026 HeRenFor.

Original code in SeLis is licensed under the [GNU General Public License v3.0 (`GPL-3.0-only`)](LICENSE).

- You are free to run, study, modify, and redistribute the software under the terms of the GPL-3.0. Any distributed modified versions or derivative works incorporating SeLis code must also be distributed as a whole under the GPL-3.0 with complete corresponding source code.
- The license does **not** grant rights to use the **SeLis** name, application icons, or official application identifiers (`dev.epubreader.app`, `dev.epubreader.ai`, `dev.herenfor.epubreader`) to endorse or impersonate official releases; redistributed modified builds must use distinct branding and identifiers.
- Third-party components remain subject to their respective licenses (MIT, Apache-2.0, MPL-2.0, BSD, ISC, Zlib, Unicode-3.0, and others); full lists, copyright notices, license texts, and source locations are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

For brand rules, contribution terms, alternative licensing inquiries, and historical release license boundaries (`v0.2.2` and earlier under Apache-2.0; `v0.2.3`–`v0.3.11` under PolyForm Strict 1.0.0), see [LICENSING.md](LICENSING.md).
