<div align="center">
  <img src="src-tauri/icons/source/app-icon.svg" width="72" height="72" alt="SeLis App Icon">
  <h1>SeLis</h1>
  <p><strong>A quiet, restrained, cross-platform local reader that respects the book's original typography</strong></p>

  <p>
    <a href="https://github.com/herenfor/selis/stargazers"><img src="https://img.shields.io/github/stars/herenfor/selis?style=flat&amp;logo=github&amp;label=Stars&amp;color=b7791f" alt="GitHub Stars"></a>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src="https://img.shields.io/github/downloads/herenfor/selis/total?style=flat&amp;label=Downloads&amp;color=2b6cb0" alt="Total Downloads"></a>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src=".github/readme/release.svg" alt="Latest release"></a>
    <img src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20Android-4a5568" alt="Official prebuilt platforms: Windows and Android">
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-2b5b9e" alt="GPL-3.0 License"></a>
    <a href="https://afdian.com/a/herenfor"><img src="https://img.shields.io/badge/Afdian-Sponsor-7c5cbf" alt="Sponsor SeLis on Afdian"></a>
  </p>

  <p>
    <strong>English</strong> · <a href="README.zh.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#highlights">Highlights</a> ·
    <a href="#download">Download</a> ·
    <a href="#sponsors">Sponsors</a>
  </p>
</div>

<p align="center">
  <img src=".github/readme/spatial-pointcloud.gif" width="880" alt="SeLis Fore-edge Mountains WebGL2 3D point-cloud bookshelf with living ink-wash landscape">
</p>
<p align="center">
  <sub>"Fore-edge Mountains" spatial bookshelf — real point-cloud fore-edges, golden reading-progress veins, crimson silk bookmark ribbons, and a living 3D ink-wash landscape</sub>
</p>

---

SeLis is an offline-first, ad-free, telemetry-free local ebook and comic reader built to honor how a book was actually typeset — preserving original widths, asymmetric margins, embedded fonts, ruby, and vertical spreads while offering effortless switching between zero-overhead 2D Grid/List shelves and a lazy-loaded WebGL2 Origami or 3D ink-wash spatial shelf. Read `EPUB`, `AZW3`, `FB2`, `TXT`, `CBZ/ZIP` comics, and `PDF` *(experimental)* locally with live interface switching across **English**, **简体中文**, and **繁體中文**.

## Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Faithful Micro-Typography</h3>
      <p>Honors original margins, percentage widths, embedded fonts, vertical two-page spreads, ruby annotations, and fixed layouts. The live <code>Aa</code> panel tunes paper themes, font size, line height, weight, spacing, independent heading/body fonts, and custom CSS templates — with one-tap reset to follow the book.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Fore-edge Mountains · WebGL2 Spatial Shelf</h3>
      <p>Lazy-loaded with zero 2D overhead, featuring literary folded-paper <strong>Zheshan</strong> and <strong>Fore-edge Mountains</strong> 3D Gaussian point-cloud ink-wash landscapes with four-season mountain mist. Silk bookmark ribbons, side note tabs, and golden fore-edge progress veins reflect your real library data.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Fluid Motion, Read-Aloud &amp; Share Cards</h3>
      <p>Desktop pairs a collapsible 2D shelf sidebar and theme-matched title bar with up to 5 book tabs; reading offers 120Hz finger-following Slide, Cover, Hardcover 3D Flip, and WebGL2 Paper Curl page turns plus volume-key turning. Includes native &amp; online TTS with Android lock-screen playback, 1–10 radar-chart book reviews, 1080px excerpt/review share cards, and optional Bangumi &amp; BYOK AI aids.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Local First, Private by Design</h3>
      <p>No account required, with a password-isolated Private Shelf and default-off per-book network &amp; JavaScript switches. Pair over local Wi‑Fi via QR code for encrypted P2P transfer, connect your own WebDAV server for metadata sync and opt-in book backup, or carry <code>.epubsave</code> portable archives anywhere.</p>
    </td>
  </tr>
</table>

<p align="center">
  <img src=".github/readme/layout.svg" width="432" alt="Live Aa typography panel switching between Light, Sepia, Gray, and Night paper themes">
  &nbsp;
  <img src=".github/readme/handoff.svg" width="432" alt="Encrypted QR-paired LAN peer-to-peer transfer over local Wi-Fi without any cloud">
</p>

## Download

Official releases are published on [**GitHub Releases**](https://github.com/herenfor/selis/releases/latest), and *Settings → About* inside the app supports update checks and lossless in-place upgrades (preserving your shelf, progress, bookmarks, and notes).

| Platform | Requirements | Packages | Highlights |
| :--- | :--- | :--- | :--- |
| **Windows** | Windows 10 / 11 (`x64`) | Installer `.exe` · Portable build | Built-in WebView2; installer supports verified in-app auto-upgrade |
| **Android** | Android 7.0+ (`arm64`) | `.apk` package | Edge-to-edge reading, volume-key turns, background TTS, verified in-app upgrade |

<details>
<summary><strong>First-time installation tips (Windows WebView2 / Android Play Protect)</strong></summary>

- **Windows**: Windows 10 and 11 include the required WebView2 runtime out of the box; trimmed-down systems can install the [Evergreen WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Uninstalling preserves your local library and reading records by default.
- **Android**: Open the downloaded `.apk` and allow installing unknown apps if prompted. Because SeLis is distributed directly rather than via Google Play, Play Protect may show an unrecognized-app prompt on first install — tap ***More details → Install anyway***.

</details>

> **Linux & Source Builds**: Official prebuilt release binaries currently focus on **Windows** and **Android**. Linux users — and anyone building SeLis from source, packaging local `.deb` / Flatpak / AUR builds, or troubleshooting WebKitGTK & DMA-BUF graphics — can follow **[`BUILDING.md`](BUILDING.md)**.

## Sponsors

<p align="center">
  <a href="SPONSORS.md"><img src=".github/readme/sponsors.svg" width="860" alt="SeLis Sponsors — Starlight Benefactors, Lantern Patrons, and Afdian Supporters"></a>
</p>
<p align="center">
  <a href="https://afdian.com/a/herenfor"><img src=".github/readme/sponsor-cta-afdian.svg" height="34" alt="Sponsor SeLis on Afdian"></a>
  &nbsp;
  <a href="SPONSORS.md"><img src=".github/readme/sponsor-cta-roll.svg" height="34" alt="View Full Honor Roll in SPONSORS.md"></a>
  &nbsp;
  <a href="https://github.com/mcss1314"><img src=".github/readme/sponsor-credit-tester.svg" height="34" alt="Special testing thanks: @mcss1314"></a>
</p>

## License

Bug reports and suggestions are always welcome in [GitHub Issues](https://github.com/herenfor/selis/issues) (please include your platform and version from *Settings → About*).

Copyright © 2026 HeRenFor. Original code in SeLis is licensed under the [GNU General Public License v3.0 (`GPL-3.0-only`)](LICENSE). The license does **not** grant trademark rights to the **SeLis** name, icons, or official identifiers (`dev.epubreader.app`, `dev.epubreader.ai`, `dev.herenfor.epubreader`); modified redistributions must use distinct branding. See [LICENSING.md](LICENSING.md) for brand rules and historical license boundaries, and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for third-party notices.
