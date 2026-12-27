/**
 * Sandboxed `<iframe sandbox="allow-scripts">` host for high-freedom community
 * Share Card & Review Card templates (Extension Pack v1).
 *
 * Security boundary:
 * - No `allow-same-origin` -> opaque origin, zero access to Tauri `invoke()`,
 *   parent DOM, localStorage, or IndexedDB.
 * - Strict CSP blocks all external network requests; local pack assets are
 *   inlined as `data:` URLs before mounting.
 * - Hard render timeout + clean iframe disposal prevent runaway scripts from
 *   stalling or crashing the host UI.
 */
import {
  bytesToDataUrl,
  decodeUtf8,
  extensionAssetMime,
  resolvePackRelativePath,
  rewriteCssRelativeUrls,
} from "./manifest";
import type {
  CardTemplateRenderResult,
  InstalledExtensionPack,
  ResolvedCardTemplate,
  SeLisCardPayload,
} from "./types";

const RENDER_TIMEOUT_MS = 5000;

const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline' blob: data:; img-src data: blob:; font-src data: blob:;";

/**
 * Minimal zero-dependency SDK injected into the sandboxed card template iframe.
 * Supports Canvas (`emitCanvas`), SVG (`emitSvg`), HTML/CSS DOM (`emitDom`),
 * or raw PNG (`emitPng`).
 */
const CARD_SDK_SCRIPT = `
<script>
(function () {
  var handler = null;
  var pendingPayload = null;
  var activeRenderId = "";

  function post(msg) {
    window.parent.postMessage(msg, "*");
  }

  function svgToPng(svgString, width, height) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        try {
          var c = document.createElement("canvas");
          c.width = width;
          c.height = height;
          var ctx = c.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);
          resolve(c.toDataURL("image/png"));
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = function () { reject(new Error("SVG rasterization failed")); };
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgString);
    });
  }

  function emitPng(pngDataUrl, meta) {
    var m = meta || {};
    post({
      type: "selis:card-result",
      renderId: activeRenderId,
      pngDataUrl: pngDataUrl,
      width: Number(m.width) || 1080,
      height: Number(m.height) || 1440,
      truncated: Boolean(m.truncated)
    });
  }

  function emitCanvas(canvas, meta) {
    try {
      var m = meta || {};
      emitPng(canvas.toDataURL("image/png"), {
        width: canvas.width,
        height: canvas.height,
        truncated: Boolean(m.truncated)
      });
    } catch (err) {
      emitError(err);
    }
  }

  async function emitSvg(svgEl, meta) {
    try {
      var m = meta || {};
      var w = Number(m.width) || Number(svgEl.getAttribute("width")) || 1080;
      var h = Number(m.height) || Number(svgEl.getAttribute("height")) || 1440;
      var clone = svgEl.cloneNode(true);
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.setAttribute("width", String(w));
      clone.setAttribute("height", String(h));
      var xml = new XMLSerializer().serializeToString(clone);
      var png = await svgToPng(xml, w, h);
      emitPng(png, { width: w, height: h, truncated: Boolean(m.truncated) });
    } catch (err) {
      emitError(err);
    }
  }

  function waitForDomImages(el) {
    var imgs = Array.from(el.querySelectorAll("img"));
    if (!imgs.length) return Promise.resolve();
    var waiters = imgs.map(function (img) {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return new Promise(function (resolve) {
        var done = function () { resolve(); };
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
        if (typeof img.decode === "function") {
          img.decode().then(done, done);
        }
      });
    });
    return Promise.race([
      Promise.all(waiters),
      new Promise(function (resolve) { setTimeout(resolve, 1500); })
    ]);
  }

  async function emitDom(el, meta) {
    try {
      var m = meta || {};
      await waitForDomImages(el);
      var rect = el.getBoundingClientRect();
      var w = Number(m.width) || Math.round(rect.width) || 1080;
      var rawH = Number(m.height) || Math.max(Math.round(rect.height), Math.round(el.scrollHeight || 0)) || 1440;
      var MAX_LONG_H = 12960;
      var truncated = Boolean(m.truncated);
      var h = rawH;
      if (h > MAX_LONG_H) {
        h = MAX_LONG_H;
        truncated = true;
      }
      var styles = Array.from(document.querySelectorAll("style"))
        .filter(function (s) { return !el.contains(s); })
        .map(function (s) { return s.textContent || ""; })
        .join("\\n");
      var serialized = new XMLSerializer().serializeToString(el);
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">'
        + '<foreignObject width="100%" height="100%">'
        + '<div xmlns="http://www.w3.org/1999/xhtml" style="width:' + w + 'px;height:' + h + 'px;margin:0;padding:0;overflow:hidden;">'
        + (styles ? '<style>' + styles.replace(/<\\/style>/gi, "") + '</style>' : '')
        + serialized
        + '</div></foreignObject></svg>';
      var png = await svgToPng(svg, w, h);
      emitPng(png, { width: w, height: h, truncated: truncated });
    } catch (err) {
      emitError(err);
    }
  }

  function emitError(err) {
    post({
      type: "selis:card-error",
      renderId: activeRenderId,
      message: err && err.message ? String(err.message) : String(err || "Template render failed")
    });
  }

  window.SeLisCard = {
    onData: function (fn) {
      handler = fn;
      if (pendingPayload) {
        var p = pendingPayload;
        pendingPayload = null;
        Promise.resolve().then(function () { return fn(p); }).catch(emitError);
      }
    },
    emitCanvas: emitCanvas,
    emitSvg: emitSvg,
    emitDom: emitDom,
    emitPng: emitPng,
    emitError: emitError
  };

  window.addEventListener("error", function (e) {
    emitError(e.error || e.message || "Unhandled template error");
  });
  window.addEventListener("unhandledrejection", function (e) {
    emitError(e.reason || "Unhandled template rejection");
  });

  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || msg.type !== "selis:card-data") return;
    activeRenderId = String(msg.payload && msg.payload.renderId || "");
    if (handler) {
      Promise.resolve().then(function () { return handler(msg.payload); }).catch(emitError);
    } else {
      pendingPayload = msg.payload;
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { post({ type: "selis:card-ready" }); });
  } else {
    post({ type: "selis:card-ready" });
  }
})();
</script>
`;

/**
 * Inlines local relative stylesheets, scripts, and media inside a card template HTML file
 * and injects the strict CSP + `window.SeLisCard` bridge.
 */
export function buildSandboxedCardHtml(pack: InstalledExtensionPack, entryPath: string): string {
  const entryBytes = pack.files[entryPath];
  if (!entryBytes) throw new Error(`Missing card template entry: ${entryPath}`);

  const resolveDataUrl = (assetPath: string): string | null => {
    const bytes = pack.files[assetPath];
    if (!bytes) return null;
    return bytesToDataUrl(bytes, extensionAssetMime(assetPath));
  };

  let html = decodeUtf8(entryBytes);

  // Inline local <link rel="stylesheet" href="...">
  html = html.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi,
    (full, href: string) => {
      const rel = resolvePackRelativePath(entryPath, href);
      if (!rel || !(rel in pack.files)) return full;
      const css = rewriteCssRelativeUrls(decodeUtf8(pack.files[rel]), rel, resolveDataUrl);
      return `<style>${css}</style>`;
    },
  );

  // Inline local <script src="...">
  html = html.replace(
    /<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (full, src: string) => {
      const rel = resolvePackRelativePath(entryPath, src);
      if (!rel || !(rel in pack.files)) return full;
      return `<script>${decodeUtf8(pack.files[rel])}</script>`;
    },
  );

  // Rewrite inline <style> relative url(...)
  html = html.replace(/<style([^>]*)>([\s\S]*?)<\/style>/gi, (_full, attrs: string, css: string) => {
    return `<style${attrs}>${rewriteCssRelativeUrls(css, entryPath, resolveDataUrl)}</style>`;
  });

  // Rewrite <img src="..."> relative attributes
  html = html.replace(
    /(<img\b[^>]*\bsrc=)(["'])([^"']+)\2/gi,
    (full, prefix: string, quote: string, src: string) => {
      const rel = resolvePackRelativePath(entryPath, src);
      if (!rel) return full;
      const dataUrl = resolveDataUrl(rel);
      return dataUrl ? `${prefix}${quote}${dataUrl}${quote}` : full;
    },
  );

  const injection = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}" />\n${CARD_SDK_SCRIPT}`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${injection}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${injection}</head><body>${html}</body></html>`;
}

/** Converts an already-loaded HTMLImageElement to a data URL safe for opaque-origin iframes. */
export function imageElementToDataUrl(image: HTMLImageElement | null): string | null {
  if (!image || !image.naturalWidth || !image.naturalHeight) return null;
  try {
    const maxEdge = 960;
    const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

export function dataUrlToPngBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("Invalid PNG data URL");
  const header = dataUrl.slice(0, comma);
  const mimeMatch = /^data:([^;]+);base64$/i.exec(header);
  const mime = mimeMatch ? mimeMatch[1] : "image/png";
  const bin = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export function renderCardTemplateInSandbox(
  template: ResolvedCardTemplate,
  payload: SeLisCardPayload,
  signal?: AbortSignal,
): Promise<CardTemplateRenderResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    let srcdoc: string;
    try {
      srcdoc = buildSandboxedCardHtml(template.pack, template.contribution.entry);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("referrerpolicy", "no-referrer");
    iframe.style.position = "fixed";
    iframe.style.left = "-99999px";
    iframe.style.top = "-99999px";
    iframe.style.width = `${payload.width}px`;
    iframe.style.height = `${payload.height ?? 1600}px`;
    iframe.style.border = "0";
    iframe.style.pointerEvents = "none";

    let settled = false;
    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
      window.clearTimeout(timer);
      iframe.remove();
    };
    const finishOk = (result: CardTemplateRenderResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => finishErr(new DOMException("Aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = window.setTimeout(() => {
      finishErr(new Error("Card template render timed out (5s)"));
    }, RENDER_TIMEOUT_MS);

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "selis:card-ready") {
        iframe.contentWindow?.postMessage({ type: "selis:card-data", payload }, "*");
        return;
      }
      if (msg.type === "selis:card-result" && msg.renderId === payload.renderId) {
        const pngDataUrl = typeof msg.pngDataUrl === "string" ? msg.pngDataUrl : "";
        if (!pngDataUrl.startsWith("data:image/")) {
          finishErr(new Error("Card template emitted an invalid image payload"));
          return;
        }
        finishOk({
          pngDataUrl,
          width: typeof msg.width === "number" && msg.width > 0 ? Math.round(msg.width) : payload.width,
          height: typeof msg.height === "number" && msg.height > 0 ? Math.round(msg.height) : (payload.height ?? 1440),
          truncated: Boolean(msg.truncated),
        });
        return;
      }
      if (msg.type === "selis:card-error" && (!msg.renderId || msg.renderId === payload.renderId)) {
        finishErr(new Error(typeof msg.message === "string" ? msg.message : "Card template error"));
      }
    };

    window.addEventListener("message", onMessage);
    iframe.srcdoc = srcdoc;
    document.body.appendChild(iframe);
  });
}
