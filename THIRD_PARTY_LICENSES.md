# Third-Party Software Notices

SeLis includes third-party open-source software.
Each component remains subject to its respective license.

本项目的原创代码自 `v0.4.0` 起采用 [GNU General Public License v3.0 (GPL-3.0-only)](LICENSE) 提供，授权说明见
[LICENSING.md](LICENSING.md)。本文件不改变任何第三方组件自身的许可证与版权归属；
下表与 `third-party-licenses/` 中的 Apache-2.0、MIT、MPL-2.0 等许可证文本均属于
第三方组件，仍按其原始条款适用。

## Runtime dependencies

| Component | Version | License | Source |
|---|---:|---|---|
| React | 18.3.1 | MIT | https://github.com/facebook/react |
| React DOM | 18.3.1 | MIT | https://github.com/facebook/react |
| parse5 (inert chapter parsing) | 8.1.1 | MIT | https://github.com/inikulin/parse5 |
| entities (parse5) | 9.0.0 | BSD-2-Clause | https://github.com/fb55/entities |
| QuickJS and quickjs-emscripten (book-script worker) | 0.32.0 JS package | MIT | https://github.com/justjake/quickjs-emscripten |
| imagesize (remote book image headers) | 0.15.0 | MIT | https://crates.io/crates/imagesize |
| fflate | 0.8.3 | MIT | https://github.com/101arrowz/fflate |
| pixi.js (AI experimental avatar only) | 6.5.10 | MIT | https://github.com/pixijs/pixijs |
| pixi-live2d-display (AI experimental avatar only) | 0.4.0 | MIT; bundled Cubism framework has its own license | https://github.com/guansss/pixi-live2d-display |
| qrcode | 1.5.4 | MIT | https://github.com/soldair/node-qrcode |
| LXGW WenKai Lite (subsetted WOFF2 under `src/assets/fonts/`) | 1.530 | SIL OFL 1.1 | https://github.com/lxgw/LxgwWenKai-Lite |
| @tauri-apps/api | 2.13.0 | MIT OR Apache-2.0 | https://github.com/tauri-apps/tauri |
| @tauri-apps/plugin-dialog | 2.9.0 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| @tauri-apps/plugin-fs | 2.8.0 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| @tauri-apps/plugin-opener | 2.7.3 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| Tauri (Rust) | 2.13.0 | MIT OR Apache-2.0 | https://github.com/tauri-apps/tauri |
| tauri-plugin-dialog | 2.9.0 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| tauri-plugin-fs | 2.8.0 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| tauri-plugin-opener | 2.7.3 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| tauri-plugin-single-instance | 2.5.5 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| tauri-plugin-updater (Windows) | 2.14.1 | MIT OR Apache-2.0 | https://github.com/tauri-apps/plugins-workspace |
| minisign-verify (Windows updater signatures) | 0.3.0 | MIT | https://github.com/jedisct1/rust-minisign-verify |
| winreg (Windows installation identity) | 0.56.0 | MIT | https://github.com/gentoo90/winreg-rs |
| serde | 1.0.229 | MIT OR Apache-2.0 | https://github.com/serde-rs/serde |
| serde_json | 1.0.154 | MIT OR Apache-2.0 | https://github.com/serde-rs/json |
| sha2 | 0.11.3 | MIT OR Apache-2.0 | https://github.com/RustCrypto/hashes |
| rustls | 0.23.48 | Apache-2.0 OR ISC OR MIT | https://github.com/rustls/rustls |
| tokio-rustls | 0.26.6 | MIT OR Apache-2.0 | https://github.com/rustls/tokio-rustls |
| rcgen | 0.14.11 | MIT OR Apache-2.0 | https://github.com/rustls/rcgen |
| ring | 0.17.14 | Apache-2.0 AND ISC | https://github.com/briansmith/ring |
| subtle | 2.6.1 | BSD-3-Clause | https://github.com/dalek-cryptography/subtle |
| getrandom | 0.4.3 | MIT OR Apache-2.0 | https://github.com/rust-random/getrandom |
| quick-xml | 0.42.0 | MIT | https://github.com/tafia/quick-xml |
| roxmltree (reader search) | 0.21.2 | MIT OR Apache-2.0 | https://github.com/RazrFalcon/roxmltree |
| memchr (reader search) | 2.8.3 | Unlicense OR MIT | https://github.com/BurntSushi/memchr |
| icu_normalizer (reader search) | 2.4.0 | Unicode-3.0 | https://github.com/unicode-org/icu4x |
| encoding_rs (TXT decoding) | 0.8.44 | (Apache-2.0 OR MIT) AND BSD-3-Clause | https://github.com/hsivonen/encoding_rs |
| chardetng (TXT encoding detection) | 1.0.0 | Apache-2.0 OR MIT | https://github.com/hsivonen/chardetng |
| tempfile (anonymous TXT reading resources) | 3.27.0 | MIT OR Apache-2.0 | https://github.com/Stebalien/tempfile |
| zip | 9.9.0 | MIT | https://github.com/zip-rs/zip2 |
| rusqlite | 0.43.0 | MIT | https://github.com/rusqlite/rusqlite |
| libsqlite3-sys | 0.40.0 | MIT | https://github.com/rusqlite/rusqlite/tree/master/libsqlite3-sys |
| SQLite (bundled) | 3.54.1 | Public Domain | https://www.sqlite.org/copyright.html |
| windows (Windows target) | 0.101.0 / 0.62.2 | MIT OR Apache-2.0 | https://crates.io/crates/windows |
| webview2-com (Windows target) | 0.39.1 | MIT OR Apache-2.0 | https://crates.io/crates/webview2-com |
| reqwest (Rust, blocking + rustls) | 0.13.5 | MIT OR Apache-2.0 | https://github.com/seanmonstar/reqwest |
| fs4 (Rust file locks and disk-space checks) | 1.1.1 | MIT OR Apache-2.0 | https://github.com/al8n/fs4 |

The Android target adds `com.journeyapps:zxing-android-embedded:4.3.0`
(Apache-2.0) with its transitive `com.google.zxing:core:3.4.1` (Apache-2.0)
only for the optional camera QR-scan entry. The scanner is offline and does
not require Google Play services; the camera permission is requested only
after the user taps the scan action.

The Windows target dependencies `windows` (0.101.0 / 0.62.2) and `webview2-com`
(0.39.1) are used for DirectWrite system font enumeration, native LAN adapter
selection, and WebView2 native viewport snapshot capture, and are recorded
under their MIT OR Apache-2.0 terms. This feature adds no GPL dependency. Android system-font enumeration is not
implemented in this release; only the frontend interface space is reserved.

The optional AI/RAG derived-data store uses `rusqlite` with its bundled SQLite
feature. `rusqlite` and `libsqlite3-sys` are MIT licensed; the bundled SQLite
amalgamation is dedicated to the public domain. This does not add a GPL
dependency or change the license of the project's original code.

RAG C-57 directly uses `reqwest` 0.13.5 (`MIT OR Apache-2.0`) for the isolated
blocking/rustls download worker and `fs4` 1.1.1 (`MIT/Apache-2.0`, recorded here
as the equivalent dual-license choice) for disk-space checks. The repository
and license values above were checked against the local crate Cargo metadata.
Core and AI also use `fs4` for whole-file locks and archive and LAN-transfer
disk-space checks. This is a direct-dependency notice, not a complete Cargo.lock
transitive license, copyright, NOTICE, SBOM, or target-platform audit; that
audit remains explicitly deferred.

### Android runtime (Android build only)

The Android package additionally bundles the following Java/Kotlin libraries,
resolved from the release runtime classpath. All of them are available under
Apache-2.0, whose full text is in `third-party-licenses/Apache-2.0.txt`.

| Component | Version | License | Source |
|---|---:|---|---|
| AndroidX (activity, annotation, appcompat, core, fragment, lifecycle, webkit and their transitive AndroidX modules) | webkit 1.18.0, appcompat 1.8.0, activity 1.13.0, lifecycle 2.11.1, core 1.18.0 | Apache-2.0 | https://developer.android.com/jetpack/androidx |
| Material Components for Android | 1.14.0 | Apache-2.0 | https://github.com/material-components/material-components-android |
| Kotlin standard library | 2.4.21 | Apache-2.0 | https://github.com/JetBrains/kotlin |
| kotlinx.coroutines | 1.9.0 | Apache-2.0 | https://github.com/Kotlin/kotlinx.coroutines |
| Jackson (core, annotations, databind) | 2.15.3 | Apache-2.0 | https://github.com/FasterXML/jackson |
| JetBrains Java annotations | 23.0.0 | Apache-2.0 | https://github.com/JetBrains/java-annotations |
| JSpecify | 1.0.0 | Apache-2.0 | https://github.com/jspecify/jspecify |
| Guava ListenableFuture | 1.0 | Apache-2.0 | https://github.com/google/guava |
| Error Prone annotations | 2.15.0 | Apache-2.0 | https://github.com/google/error-prone |
| rustls-platform-verifier-android (Android JVM component; this version is the `org.rustls:rustls-platform-verifier` Maven artifact version used by `app/build.gradle.kts`) | 0.2.0 | MIT OR Apache-2.0 | https://github.com/rustls/rustls-platform-verifier |

The Tauri Android runtime (`tauri-android`) and the Android parts of the
official dialog, fs and opener plugins are covered by the Tauri rows above.

### C-58B local embedding runtime (AI edition only)

The AI edition adds a local ONNX embedding path. Core never enables the `ai`
feature, so it does not compile or link any of the following.

| Component | Version | License | Source |
|---|---:|---|---|
| ort (Rust bindings) | 2.0.0-rc.15 | MIT OR Apache-2.0 | https://github.com/pykeio/ort |
| ort-sys | 2.0.0-rc.15 | MIT OR Apache-2.0 | https://github.com/pykeio/ort |
| ONNX Runtime (prebuilt, linked statically) | 1.31.0 | MIT | https://github.com/microsoft/onnxruntime |
| tokenizers (Rust) | 0.23.2 | Apache-2.0 | https://github.com/huggingface/tokenizers |
| esaxx-rs (tokenizers backend) | 0.1.10 | Apache-2.0 | https://github.com/Narsil/esaxx-rs |

The Windows DirectML build of ONNX Runtime is fetched at build time by
`ort-sys` from a hash-pinned Microsoft distribution
(`https://cdn.pyke.io/0/pyke:ort-rs/ms@1.31.0/x86_64-pc-windows-msvc+directml.tar.lzma2`,
SHA-256 `f99aaef23f12986abb05924c944d8433521263ad756b462df762a5a982c98405`, the
`directml` row of the crate's `build/download/dist.tsv` distribution table) and
linked statically. `DirectML.dll` is copied next to the executable by the
`copy-dylibs` feature and is redistributed under Microsoft's DirectML terms;
it is not open-source software and its redistribution terms must be confirmed
before any installer ships it. This batch records the dependency and the real
digest instead of asserting a verified redistribution claim.

The first validated model package is BAAI/bge-small-zh-v1.5 (MIT), used through
the pinned ONNX conversion in `Xenova/bge-small-zh-v1.5` revision
`75c43b069aac4d136ba6bc1122f995fedcfd2781` with tokenizer assets from
`BAAI/bge-small-zh-v1.5` revision
`7999e1d3359715c523056ef9478215996d62a620`. Model files are not redistributed
with the application; `scripts/prepare-semantic-model.ps1` downloads them into
the user's model library and records real SHA-256 digests in the package
manifest.

### Bundled dictionary data

| Component | Version | License | Source |
|---|---:|---|---|
| OpenCC dictionary subset (`TSPhrases` + `TSCharacters`, `STPhrases` + `STCharacters`) | commit `3ac34aa439a9908dd49fa92b5174b46314787ac2` | Apache-2.0 | https://github.com/BYVoid/OpenCC |

The OpenCC data is bundled for offline simplified/traditional display and is
not a runtime dependency. Its full license text is the shared
`third-party-licenses/Apache-2.0.txt`; module-level attribution is recorded in
`src/render/textProjection/OPENCC_DATA_LICENSE.txt`. The pinned OpenCC revision
has no standalone NOTICE file, so no additional upstream NOTICE is attached.

### Bundled source: libmobi (MOBI/AZW3 reading)

The native MOBI/AZW3 adapter vendors libmobi 0.12 at commit
`906274205c11944b628da1c553b255acb1af7c55`, licensed under
**LGPL-3.0-or-later**. The complete upstream license text is in
`third-party-licenses/LGPL-3.0.txt`; the source tree, attribution, local
patches and build script are kept at `src-tauri/crates/mobi-adapter/` so the
library can be rebuilt and relinked. The adapter's own Rust/C bridge code is
original SeLis code under GPL-3.0-only. The vendored source is compiled into
the application as a static library; no system libmobi or separate runtime
installation is required.

| Component | Version | License | Source |
|---|---:|---|---|
| libmobi (vendored) | 0.12 / `9062742` | LGPL-3.0-or-later | https://github.com/bfabiszewski/libmobi |
| mobi-adapter bridge (SeLis) | 0.1.0 | GPL-3.0-only | `src-tauri/crates/mobi-adapter/` |

The libmobi source archive is included in the release source attachment. Its
local modifications (64-bit stream offsets, zero-length PDB records) are
documented in `src-tauri/crates/mobi-adapter/vendor/libmobi/PATCHES.md`.

## Development dependencies

| Component | Version | License | Source |
|---|---:|---|---|
| TypeScript | 5.9.3 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| Vite | 8.4.1 | MIT | https://github.com/vitejs/vite |
| @vitejs/plugin-react | 6.3.1 | MIT | https://github.com/vitejs/vite-plugin-react |
| Vitest | 5.1.2 | MIT | https://github.com/vitest-dev/vitest |
| Playwright | 1.65.2 | Apache-2.0 | https://github.com/microsoft/playwright |
| ESLint | 10.16.0 | MIT | https://github.com/eslint/eslint |
| eslint-plugin-react-hooks | 7.1.1 | MIT | https://github.com/facebook/react |
| @typescript-eslint/parser | 8.74.0 | MIT | https://github.com/typescript-eslint/typescript-eslint |
| @tauri-apps/cli | 2.13.0 | MIT OR Apache-2.0 | https://github.com/tauri-apps/tauri |
| tsx | 4.23.15 | MIT | https://github.com/privatenumber/tsx |
| linkedom | 0.18.15 | ISC | https://github.com/WebReflection/linkedom |
| @xmldom/xmldom | 0.9.12 | MIT | https://github.com/xmldom/xmldom |

## MPL-2.0 components

The following transitive components are available under the Mozilla Public
License 2.0; the list and versions are exactly the MPL-2.0 entries resolved in
`src-tauri/Cargo.lock`:

- cssparser 0.38.0
- cssparser-macros 0.7.1
- dtoa-short 0.3.5
- option-ext 0.2.0
- selectors 0.41.0

Their corresponding source code is available from crates.io / docs.rs
at the exact versions listed above:

- https://crates.io/crates/cssparser/0.38.0
- https://crates.io/crates/cssparser-macros/0.7.1
- https://crates.io/crates/dtoa-short/0.3.5
- https://crates.io/crates/option-ext/0.2.0
- https://crates.io/crates/selectors/0.41.0

许可证全文见 [third-party-licenses/MPL-2.0.txt](third-party-licenses/MPL-2.0.txt)。

## Alternative-license components

r-efi 5.3.0 and 6.0.0 are licensed under:

    MIT OR Apache-2.0 OR LGPL-2.1-or-later

This distribution relies on the MIT/Apache-2.0 licensing option and
does not rely on the LGPL alternative.

## Copyright notices

The following components carry their own copyright notices, reproduced
from their respective LICENSE files:

- **React / React DOM** — Copyright (c) Facebook, Inc. and its affiliates. (MIT)
- **fflate** — Copyright (c) 2026 Arjun Barrett (MIT)
- **qrcode** — Copyright (c) 2012 Ryan Day (MIT)
- **ZXing Android Embedded / ZXing core** — Copyright (c) 2012-2024 ZXing authors (Apache-2.0)
- **Tauri / Tauri 官方插件 (incl. updater)** — Copyright (c) 2017 - Present Tauri Apps Contributors (MIT OR Apache-2.0)
- **minisign-verify** — Copyright (c) 2019-2025 Frank Denis (MIT)
- **winreg** — Copyright (c) 2015 Igor Shaula (MIT)
- **serde / serde_json** — Copyright (c) 2019 Serde Authors (MIT OR Apache-2.0)
- **quick-xml** — Copyright (c) 2016 Johann Tuffe (MIT)
- **libmobi** — Copyright (c) Bartek Fabiszewski and contributors (LGPL-3.0-or-later)
- **zip** — Copyright (c) 2014 Mathijs van de Nes (MIT)
- **rusqlite / libsqlite3-sys** — Copyright (c) 2014 The rusqlite developers (MIT)
- **fs4** — Copyright (c) 2015 The Rust Project Developers (MIT OR Apache-2.0)
- **rustls** — Copyright (c) 2016 Joseph Birr-Pixton (Apache-2.0 OR ISC OR MIT)
- **tokio-rustls** — Copyright (c) 2017 quininer kel (MIT OR Apache-2.0)
- **rcgen** — Copyright (c) 2019-2026 est31 and contributors (MIT OR Apache-2.0)
- **ring** — Copyright 2015-2025 Brian Smith and contributors (Apache-2.0 AND ISC)
- **subtle** — Copyright (c) 2016-2017 Isis Agora Lovecruft, Henry de Valence; 2016-2024 Isis Agora Lovecruft (BSD-3-Clause)
- **AndroidX / Material Components for Android** — Copyright (c) The Android Open Source Project (Apache-2.0)
- **Kotlin / kotlinx.coroutines / JetBrains Java annotations** — Copyright (c) JetBrains s.r.o. and Kotlin Programming Language contributors (Apache-2.0)
- **Jackson** — Copyright (c) FasterXML, LLC (Apache-2.0)
- **Guava / Error Prone** — Copyright (c) The Guava Authors / The Error Prone Authors (Apache-2.0)
- **JSpecify** — Copyright (c) The JSpecify Authors (Apache-2.0)

## License texts

### AI-only local Live2D experiment

The experimental renderer uses PixiJS and pixi-live2d-display; their MIT notices
are preserved in `third-party-licenses/pixi-js-MIT.txt` and
`third-party-licenses/pixi-live2d-display-MIT.txt`. The latter includes portions
of the Cubism Web Framework under the
[Live2D Open Software License](https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html).
Its notice is preserved in `third-party-licenses/Live2D-Open-Software-License.md`.

Hiyori FREE (the AIRI sample preset, illustrations by Kani Biimu, model by Live2D)
and Cubism Core are **not MIT assets**. Local experiments may install them in
`.ai-companion-local/` with the upstream ReadMe and licenses retained. This
directory is ignored by Git, served only by the AI development server, and never
copied into any production bundle. No character model or Cubism Core binary is
included in this source distribution. Core builds do not include the renderer.
See the [official sample terms](https://www.live2d.com/en/learn/sample/) and
[SDK license](https://www.live2d.com/en/sdk/license/) before any future distribution.

### Optional AI development runtime

`experiments/companion-harness` has a separate, opt-in dependency graph using
DSH 0.2.1-rc.3 and `@deepseek-ai/cordis` 4.0.5 under MIT. Package copyright and
license notices are retained by the package manager. These Node development
dependencies are not included in Core, Android or the reader's release bundle.

标准许可证全文位于 [`third-party-licenses/`](third-party-licenses/):

- [Apache-2.0.txt](third-party-licenses/Apache-2.0.txt)
- [MIT.txt](third-party-licenses/MIT.txt)
- [MPL-2.0.txt](third-party-licenses/MPL-2.0.txt)
- [BSD-2-Clause.txt](third-party-licenses/BSD-2-Clause.txt)
- [BSD-3-Clause.txt](third-party-licenses/BSD-3-Clause.txt)
- [ISC.txt](third-party-licenses/ISC.txt)
- [Zlib.txt](third-party-licenses/Zlib.txt)
- [Unicode-3.0.txt](third-party-licenses/Unicode-3.0.txt)
- [CC-BY-4.0.txt](third-party-licenses/CC-BY-4.0.txt)

TXT decoding uses encoding_rs and chardetng, copyright Mozilla Foundation.
Their MIT notices, including the encoding table BSD attribution, are retained
in `third-party-licenses/txt-encoding-notices.txt`. The temporary resource file
uses tempfile under its MIT option (notice in the same file).

### Mozilla PDF.js

The PDF reader bundles the browser build of `pdfjs-dist` 6.5.438 (Apache-2.0), Adobe CMaps, standard fonts, ICC data and the image decoders it uses. The original notices for each shipped component are included alongside the assets in `pdfjs/` and in `third-party-licenses/pdfjs/`.
