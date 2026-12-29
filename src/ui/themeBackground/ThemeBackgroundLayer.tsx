import { useEffect, useMemo, type CSSProperties } from "react";
import {
  isThemeBackgroundActiveForView,
  resolveThemeBackgroundPriority,
  type CustomThemeBackground,
  type ThemeBackgroundPriority,
} from "../../config/customThemeBackground";
import type { CustomThemeColors } from "../../config/customThemes";
import { syncReaderBackgroundMediaOnDocument } from "../../render/readerTheme";
import { buildPresetTextureImage } from "./texturePresets";
import { useThemeBackgroundImageUrl } from "./themeBackgroundStore";
import "./themeBackground.css";

const READER_FRAMES = ".reader-presentation-host iframe";

export interface ThemeBackgroundLayerProps {
  readonly view: "shelf" | "reader";
  readonly colors: CustomThemeColors | null;
  readonly background: CustomThemeBackground | undefined;
  /** True when the 3D WebGL spatial shelf is active (keeps its own 3D landscape canvas). */
  readonly suppressed?: boolean;
  /** Render inside a local overlay host (e.g. `.shelf-stack` during reader-to-shelf return) instead of fixed viewport root. */
  readonly inline?: boolean;
}

function applyFrameMediaAttributes(
  priority: ThemeBackgroundPriority | null,
  paperBg: string,
): void {
  if (typeof document === "undefined") return;
  const frames = document.querySelectorAll<HTMLIFrameElement>(READER_FRAMES);
  for (const frame of frames) {
    try {
      const doc = frame.contentDocument;
      if (!doc?.documentElement) continue;
      syncReaderBackgroundMediaOnDocument(doc, priority !== null, priority ?? "follow", paperBg);
    } catch {
      /* Cross-origin or detached iframe */
    }
  }
}

/**
 * Keeps reader chapter iframes synchronized with `data-reader-bg-media` and
 * `data-reader-bg-priority` so toggling or tuning custom theme backgrounds is
 * 100% paint-only (zero reflow).
 *
 * Only the primary reader-view background layer (`enabled === true`) may mutate
 * reader iframe attributes; inline shelf-return layers (`inline === true`) and
 * shelf-view renders MUST NOT touch departing reader iframes, otherwise the
 * book's underlying body background color flashes during shelf return (#80).
 */
export function useSyncReaderIframeBackgroundMedia(
  enabled: boolean,
  priority: ThemeBackgroundPriority | null,
  paperBg: string,
): void {
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    applyFrameMediaAttributes(priority, paperBg);
    if (priority === null) return;

    const onLoad = (event: Event) => {
      if (event.target instanceof HTMLIFrameElement && event.target.matches(READER_FRAMES)) {
        applyFrameMediaAttributes(priority, paperBg);
      }
    };
    const observer = typeof MutationObserver !== "undefined"
      ? new MutationObserver((records) => {
          const frameMutated = records.some((record) =>
            [...record.addedNodes].some((node) =>
              node instanceof Element && (node.tagName === "IFRAME" || node.querySelector("iframe") !== null)));
          if (frameMutated) applyFrameMediaAttributes(priority, paperBg);
        })
      : null;
    document.addEventListener("load", onLoad, true);
    const observeRoot = document.querySelector(".main") ?? document.body;
    if (observeRoot) observer?.observe(observeRoot, { childList: true, subtree: true });

    return () => {
      document.removeEventListener("load", onLoad, true);
      observer?.disconnect();
    };
  }, [enabled, priority, paperBg]);
}

function fitStyles(fit: CustomThemeBackground["fit"], tileSize?: string): CSSProperties {
  switch (fit) {
    case "contain":
      return { backgroundSize: "contain", backgroundRepeat: "no-repeat", backgroundPosition: "center" };
    case "fill":
      return { backgroundSize: "100% 100%", backgroundRepeat: "no-repeat", backgroundPosition: "center" };
    case "tile":
      return {
        backgroundSize: tileSize ?? "auto",
        backgroundRepeat: "repeat",
        backgroundPosition: "top left",
      };
    case "cover":
    default:
      return { backgroundSize: "cover", backgroundRepeat: "no-repeat", backgroundPosition: "center" };
  }
}

/**
 * Full-bleed decorative background texture/image + readability veil for custom themes (#65).
 * Placed directly inside `.app` beneath `.shelf-view` and `.reader`.
 */
export function ThemeBackgroundLayer({ view, colors, background, suppressed = false, inline = false }: ThemeBackgroundLayerProps) {
  const imageId = background?.kind === "image" ? background.imageId : undefined;
  const { url: imageUrl } = useThemeBackgroundImageUrl(imageId);

  const presetTexture = useMemo(() => {
    if (!background || background.kind !== "preset" || !colors) return null;
    return buildPresetTextureImage(background.presetId ?? "paper", colors);
  }, [background, colors]);

  const activeForView = !suppressed && isThemeBackgroundActiveForView(background, view);
  const mediaCssImage = background?.kind === "preset"
    ? (presetTexture?.cssImage ?? null)
    : (imageUrl ? `url("${imageUrl}")` : null);
  const visible = activeForView && Boolean(mediaCssImage);

  useSyncReaderIframeBackgroundMedia(
    !inline && view === "reader",
    visible ? resolveThemeBackgroundPriority(background) : null,
    colors?.background ?? "#ffffff",
  );

  if (!visible || !background || !mediaCssImage) return null;

  const blurPx = Math.max(0, Math.min(24, background.blurPx));
  const bleedPx = blurPx > 0 ? blurPx * 2 : 0;
  const mediaStyle: CSSProperties = {
    backgroundImage: mediaCssImage,
    opacity: background.opacity,
    ...fitStyles(background.fit, background.kind === "preset" ? presetTexture?.tileSize : undefined),
    ...(blurPx > 0
      ? {
          filter: `blur(${blurPx}px)`,
          inset: `-${bleedPx}px`,
        }
      : undefined),
  };

  const scrimPct = Math.round(Math.max(0, Math.min(0.85, background.scrimOpacity)) * 100);
  const scrimStyle: CSSProperties | undefined = scrimPct > 0
    ? { background: `color-mix(in srgb, var(--bg) ${scrimPct}%, transparent)` }
    : undefined;

  return (
    <div className={`theme-bg-layer is-${view}${inline ? " is-inline" : ""}`} data-bg-kind={background.kind} aria-hidden="true">
      {inline && background.kind === "image" && imageUrl && (
        <img className="theme-bg-preload-img" src={imageUrl} alt="" decoding="async" />
      )}
      <div className="theme-bg-media" style={mediaStyle} />
      {scrimStyle && <div className="theme-bg-scrim" style={scrimStyle} />}
    </div>
  );
}
