<div align="center">
  <img src="src-tauri/icons/source/app-icon.svg" width="72" height="72" alt="SeLis 应用图标">
  <h1>SeLis</h1>
  <p><strong>安静、克制、尊重原书排版的跨平台本地阅读器</strong></p>

  <p>
    <a href="https://github.com/herenfor/selis/stargazers"><img src="https://img.shields.io/github/stars/herenfor/selis?style=flat&amp;logo=github&amp;label=Stars&amp;color=b7791f" alt="GitHub Stars"></a>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src="https://img.shields.io/github/downloads/herenfor/selis/total?style=flat&amp;label=%E6%80%BB%E4%B8%8B%E8%BD%BD%E9%87%8F&amp;color=2b6cb0" alt="总下载量"></a>
    <a href="https://github.com/herenfor/selis/releases/latest"><img src=".github/readme/release.svg" alt="最新版本"></a>
    <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%C2%B7%20Android-4a5568" alt="官方预编译平台：Windows 与 Android">
    <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-GPL--3.0-2b5b9e" alt="GPL-3.0 许可证"></a>
    <a href="https://afdian.com/a/herenfor"><img src="https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-%E8%B5%9E%E5%8A%A9%E6%94%AF%E6%8C%81-7c5cbf" alt="在爱发电赞助 SeLis"></a>
  </p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.zh-TW.md">繁體中文</a>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#核心体验">核心体验</a> ·
    <a href="#下载安装">下载安装</a> ·
    <a href="#赞助致谢">赞助致谢</a>
  </p>
</div>

<p align="center">
  <img src=".github/readme/spatial-pointcloud.gif" width="880" alt="SeLis「现代 · 书口藏山」WebGL2 3D 点云书架与动态水墨山水">
</p>
<p align="center">
  <sub>「现代 · 书口藏山」立体书架实机画面 —— 真实书口点云、阅读进度金脉、书签红丝带与随时间呼吸的三维水墨山水</sub>
</p>

---

SeLis 是一款默认离线、零广告、零遥测的跨平台本地电子书与漫画阅读器。它尽量按书籍原本的设计呈现版心宽度、不对称边距、内嵌字体、Ruby 注音与竖排双页对开，同时支持在零开销平面网格／列表与按需加载的 WebGL2 折纸／三维水墨点云立体书架间自由切换。原生离线支持 `EPUB`、`AZW3`、`FB2`、`TXT`、`CBZ/ZIP` 漫画与 `PDF` *(实验性)*，内置 **简体中文**、**繁體中文** 与 **English** 界面实时切换。

## 核心体验

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>忠于原书的精微排版</h3>
      <p>保留原书百分比版心、不对称边距、内嵌字体、竖排双页对开、Ruby 注音与固定版式。<code>Aa</code> 面板实时调节纸张主题、字号、行高、字重、间距、标题／正文独立字体与自定义 CSS 模板，随时一键恢复跟随原书。</p>
    </td>
    <td width="50%" valign="top">
      <h3>书口藏山 · WebGL2 立体书架</h3>
      <p>按需加载，平面书架零额外负担；提供「文艺 · 折山」折纸书架与「现代 · 书口藏山」3D 高斯点云水墨山水双风格及四季流云时令。真实封面、竖排书脊、红丝带书签与书口阅读进度金脉均由真实阅读数据驱动。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>拟真翻页、听书朗读与分享卡</h3>
      <p>桌面端配备可折叠 2D 书架侧栏、贴合主题的一体化顶栏与最多 5 本书多标签；阅读支持 120Hz 随时打断的跟手滑动、覆盖、精装 3D 翻页与 WebGL2 仿真卷页及音量键连翻。内置系统原生／在线 TTS 锁屏后台听书、1–10 分多维雷达书评、1080px 书摘／书评分享卡，以及可选 Bangumi 同步与自带密钥 AI 助手。</p>
    </td>
    <td width="50%" valign="top">
      <h3>默认本地，隐私自持</h3>
      <p>无需注册账号，提供独立密码隔离的隐私书架与默认关闭的单书联网／JS 权限开关。跨设备衔接时，可在同一 Wi‑Fi 下扫码加密点对点直传，接入自有 WebDAV 同步阅读记录与按需备份原书，或随时导出 <code>.epubsave</code> 可移植存档。</p>
    </td>
  </tr>
</table>

<p align="center">
  <img src=".github/readme/layout.svg" width="432" alt="Aa 实时排版面板与白底、羊皮纸、深灰、暗夜四套纸张主题切换">
  &nbsp;
  <img src=".github/readme/handoff.svg" width="432" alt="同一 Wi-Fi 局域网扫码加密点对点直传，不经过云端">
</p>

## 下载安装

官方发行包发布于 [**GitHub Releases**](https://github.com/herenfor/selis/releases/latest)，应用内「设置 → 关于」支持检查更新与无损覆盖升级（完整保留书架、阅读进度、书签与笔记）。

| 平台 | 系统要求 | 发行包形态 | 特性说明 |
| :--- | :--- | :--- | :--- |
| **Windows** | Windows 10 / 11 (`x64`) | 安装版 `.exe` · 免安装便携版 | 系统自带 WebView2；安装版支持应用内下载校验并自动重启升级 |
| **Android** | Android 7.0+ (`arm64`) | `.apk` 安装包 | 全面屏沉浸阅读、音量键翻页、锁屏后台听书、应用内校验覆盖升级 |

<details>
<summary><strong>首次安装提示（Windows WebView2 / Android Play 保护机制提示）</strong></summary>

- **Windows**：Windows 10 / 11 已自带所需的 WebView2 运行时；精简版系统可先行安装[常青版 WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。卸载程序默认保留本地书库与阅读记录。
- **Android**：下载 `.apk` 后按提示允许当前浏览器或文件管理器安装未知应用。因未通过 Google Play 分发，首次安装若遇 Play 保护机制提示「无法识别的应用」，点选**「更多详情 → 仍然安装」**即可。

</details>

> **Linux 与从源码构建**：官方预编译发行包目前聚焦 **Windows** 与 **Android**。Linux 用户（以及需要从源码构建各平台、打包本地 `.deb` / Flatpak / AUR 或排查 WebKitGTK 与 DMA-BUF 图形兼容性的开发者）请参阅 **[`BUILDING.md`](BUILDING.md)**。

## 赞助致谢

<p align="center">
  <a href="SPONSORS.md"><img src=".github/readme/sponsors.svg" width="860" alt="SeLis 赞助致谢画卷 —— 星火鸣谢、执灯支持与微光同行"></a>
</p>
<p align="center">
  <a href="https://afdian.com/a/herenfor"><img src=".github/readme/sponsor-cta-afdian.svg" height="34" alt="前往爱发电支持 SeLis"></a>
  &nbsp;
  <a href="SPONSORS.md"><img src=".github/readme/sponsor-cta-roll.svg" height="34" alt="查看 SPONSORS.md 完整致谢名册"></a>
  &nbsp;
  <a href="https://github.com/mcss1314"><img src=".github/readme/sponsor-credit-tester.svg" height="34" alt="特别测试致谢：@mcss1314"></a>
</p>

## 开源许可

遇到问题或有功能建议，欢迎前往 [GitHub Issues](https://github.com/herenfor/selis/issues) 反馈（请附上所用平台与「设置 → 关于」中的版本号）。

Copyright © 2026 HeRenFor。SeLis 原创代码采用 [GNU General Public License v3.0（`GPL-3.0-only`）](LICENSE) 开源许可发布。本许可**不授予** **SeLis** 名称、应用图标及官方标识（`dev.epubreader.app`、`dev.epubreader.ai`、`dev.herenfor.epubreader`）的商标使用权；第三方修改再分发版本须更换独立品牌标识。品牌规范与历史版本授权边界见 [LICENSING.md](LICENSING.md)，第三方开源组件声明见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。
