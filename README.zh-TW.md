<div align="center">
  <img src="src-tauri/icons/source/app-icon.svg" width="72" height="72" alt="SeLis 應用程式圖示">
  <h1>SeLis</h1>
  <p><strong>安靜、克制、尊重原書排版的跨平台本機閱讀器</strong></p>

  <p>
    <a href="https://github.com/herenfor/selis/stargazers"><img src="https://img.shields.io/github/stars/herenfor/selis?style=flat&amp;logo=github&amp;label=Stars&amp;color=b7791f" alt="GitHub Stars"></a>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src="https://img.shields.io/github/downloads/herenfor/selis/total?style=flat&amp;label=%E7%B8%BD%E4%B8%8B%E8%BC%89%E9%87%8F&amp;color=2b6cb0" alt="總下載量"></a>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src=".github/readme/release.svg" alt="最新版本"></a>
    <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%C2%B7%20Android-4a5568" alt="官方預編譯平台：Windows 與 Android">
    <a href="LICENSE"><img src="https://img.shields.io/badge/%E6%8E%88%E6%AC%8A%E6%A2%9D%E6%AC%BE-GPL--3.0-2b5b9e" alt="GPL-3.0 授權條款"></a>
    <a href="https://afdian.com/a/herenfor"><img src="https://img.shields.io/badge/%E6%84%9B%E7%99%BC%E9%9B%BB-%E8%B4%8A%E5%8A%A9%E6%94%AF%E6%8C%81-7c5cbf" alt="前往愛發電贊助 SeLis"></a>
  </p>

  <p>
    <a href="README.md">English</a> · <a href="README.zh.md">简体中文</a> · <strong>繁體中文</strong>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#核心體驗">核心體驗</a> ·
    <a href="#下載安裝">下載安裝</a> ·
    <a href="#贊助致謝">贊助致謝</a>
  </p>
</div>

<p align="center">
  <img src=".github/readme/spatial-pointcloud.gif" width="880" alt="SeLis「現代 · 書口藏山」WebGL2 3D 點雲書架與動態水墨山水">
</p>
<p align="center">
  <sub>「現代 · 書口藏山」立體書架實機畫面 —— 真實書口點雲、閱讀進度金脈、書籤紅絲帶與隨時間呼吸的三維水墨山水</sub>
</p>

---

SeLis 是一款預設離線、零廣告、零遙測的跨平台本機電子書與漫畫閱讀器。它忠實呈現原書設計的版心寬度、不對稱邊距、內嵌字型、Ruby 注音與臺日版直排雙頁對開，並可在零負擔的平面網格／列表檢視與按需載入的 WebGL2 折紙／三維水墨點雲立體書架之間自在切換。原生離線支援 `EPUB`、`AZW3`、`FB2`、`TXT`、`CBZ/ZIP` 漫畫與 `PDF` *(實驗性)*，內建 **繁體中文**、**简体中文** 與 **English** 介面即時切換。

## 核心體驗

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>忠於原書的精微排版</h3>
      <p>完整保留原書百分比版心、不對稱邊距、內嵌字型、直排雙頁對開、Ruby 注音與固定版式。<code>Aa</code> 面板即時微調紙張主題、字級、行高、字重、間距、標題／內文獨立字型與自訂 CSS 範本，隨時一鍵還原跟隨書籍。</p>
    </td>
    <td width="50%" valign="top">
      <h3>書口藏山 · WebGL2 立體書架</h3>
      <p>按需載入，平面書架零額外負擔；內建「文藝 · 折山」折紙書架與「現代 · 書口藏山」3D 高斯點雲水墨山水雙風格及四季流雲時令。真實封面、直排書脊、紅絲帶書籤與書口進度光脈皆由真實閱讀資料驅動。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>擬真翻頁、聽書朗讀與分享卡</h3>
      <p>桌面端配備可折疊 2D 書架側欄、契合主題的一體化標題列與最多 5 本閱讀分頁；閱讀支援 120Hz 隨時可打斷的跟手滑動、覆蓋、精裝 3D 翻頁與 WebGL2 仿真捲頁、閱讀時螢幕常亮與音量鍵連翻。內建系統原生／線上 TTS 鎖定畫面背景朗讀、1–10 分多維雷達書評、1080px 金句／書評分享卡，以及可選 Bangumi 同步與自帶金鑰 AI 閱讀助手。</p>
    </td>
    <td width="50%" valign="top">
      <h3>預設本機，隱私自持</h3>
      <p>無須註冊帳號，提供密碼隔離的本機隱私書架與預設關閉的單書聯網／JS 權限開關。跨裝置接力時，可在同一 Wi‑Fi 下掃碼加密點對點區網互傳，連接自架或個人 WebDAV 同步閱讀紀錄與按需備份原書，或匯出 <code>.epubsave</code> 可攜存檔隨身保存。</p>
    </td>
  </tr>
</table>

<p align="center">
  <img src=".github/readme/layout.svg" width="432" alt="Aa 即時排版面板與白底、羊皮紙、深灰、暗夜四套紙張主題切換">
  &nbsp;
  <img src=".github/readme/handoff.svg" width="432" alt="同一 Wi-Fi 區網掃碼加密點對點直傳，不經過任何雲端伺服器">
</p>

## 下載安裝

官方正式版本均釋出於 [**GitHub Releases**](https://github.com/herenfor/selis/releases/latest)，應用程式內「設定 → 關於」支援檢查新版本與無損升級（完整保留書架資料夾、閱讀進度、書籤與筆記）。

| 平台 | 系統需求 | 發行套件 | 重點支援 |
| :--- | :--- | :--- | :--- |
| **Windows** | Windows 10 / 11 (`x64`) | 安裝版 `.exe` · 免安裝可攜版 | 內建 WebView2；安裝版支援應用程式內下載驗證並自動重啟升級 |
| **Android** | Android 7.0+ (`arm64`) | `.apk` 安裝包 | 全螢幕沉浸閱讀、音量鍵翻頁、鎖定畫面背景朗讀、應用程式內驗證升級 |

<details>
<summary><strong>首次安裝提示（Windows WebView2 / Android Play 安全防護提示）</strong></summary>

- **Windows**：Windows 10 / 11 已內建所需的 WebView2 執行環境；精簡版系統可先安裝[常青版 WebView2 執行環境](https://developer.microsoft.com/microsoft-edge/webview2/)。解除安裝程式預設保留本機書庫與閱讀紀錄。
- **Android**：開啟下載的 `.apk` 後依系統提示允許安裝未知應用程式。由於未透過 Google Play 上架，首次安裝若出現 Play 安全防護「無法辨識的應用程式」提示，點選**「更多詳情 → 仍要安裝」**即可。

</details>

> **Linux 與原始碼建置**：官方預編譯發行包目前聚焦於 **Windows** 與 **Android**。Linux 使用者（以及需要從原始碼建置各平台、打包本機 `.deb` / Flatpak / AUR，或進行 WebKitGTK 與 DMA-BUF 圖形相容性疑難排解的開發者）請參閱 **[`BUILDING.md`](BUILDING.md)**。

## 贊助致謝

<p align="center">
  <a href="SPONSORS.md"><img src=".github/readme/sponsors.svg" width="860" alt="SeLis 贊助致謝畫卷 —— 星火鳴謝、執燈支持與微光同行"></a>
</p>
<p align="center">
  <a href="https://afdian.com/a/herenfor"><img src=".github/readme/sponsor-cta-afdian.svg" height="34" alt="前往愛發電支持 SeLis"></a>
  &nbsp;
  <a href="SPONSORS.md"><img src=".github/readme/sponsor-cta-roll.svg" height="34" alt="檢視 SPONSORS.md 完整致謝名冊"></a>
  &nbsp;
  <a href="https://github.com/mcss1314"><img src=".github/readme/sponsor-credit-tester.svg" height="34" alt="特別測試致謝：@mcss1314"></a>
</p>

## 開源授權

若遇到問題或有任何建議，歡迎至 [GitHub Issues](https://github.com/herenfor/selis/issues) 回報（請一併附上使用平台與「設定 → 關於」中的版本號）。

Copyright © 2026 HeRenFor。SeLis 原創程式碼採用 [GNU General Public License v3.0（`GPL-3.0-only`）](LICENSE) 開源授權條款釋出。本授權**不授予** **SeLis** 名稱、應用程式圖示及官方識別碼（`dev.epubreader.app`、`dev.epubreader.ai`、`dev.herenfor.epubreader`）之商標權利；第三方修改再散佈版本須更換獨立品牌識別。品牌規範與歷代版本授權邊界詳見 [LICENSING.md](LICENSING.md)，第三方開源元件聲明詳見 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。
