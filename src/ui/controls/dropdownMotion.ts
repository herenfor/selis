import { createElement, useLayoutEffect, useRef, type RefObject } from "react";
import { useExitPresence } from "../menuMotion";
import { uiMotionReduced } from "../motionPreference";
import "./dropdownMotion.css";

/**
 * Pure-GPU 120Hz 3-slice unfurl/fold engine for dropdowns and anchor menus.
 *
 * Mirrors `ShelfResumeStage`'s 3-slice technique: fixed rounded top/bottom caps
 * + `scaleY` center slice + synchronized blurred shadow + smooth content slide,
 * with zero `clip-path` (avoiding Android WebView `ClipPathPaintWorklet` stalls)
 * and zero corner-radius or hairline-border distortion at every frame.
 */
export const DROPDOWN_OPEN_MS = 220;
export const DROPDOWN_OPEN_EASING = "cubic-bezier(0.2, 0.88, 0.22, 1)";
export const DROPDOWN_CONTENT_OPEN_MS = 175;
export const DROPDOWN_CONTENT_OPEN_DELAY_MS = 20;
export const DROPDOWN_CLOSE_MS = 160;
export const DROPDOWN_CLOSE_EASING = "cubic-bezier(0.32, 0.02, 0.24, 1)";
export const DROPDOWN_CONTENT_CLOSE_MS = 100;

export function supportsDropdownMorph(): boolean {
  if (uiMotionReduced()) return false;
  if (typeof Element === "undefined") return false;
  return typeof Element.prototype?.animate === "function";
}

/**
 * Keeps a closing dropdown mounted long enough for its 3-slice GPU fold-back
 * animation when WAAPI is available and motion is enabled; collapses
 * immediately under reduced motion or non-WAAPI test environments.
 */
export function useDropdownPresence(open: boolean): { present: boolean; closing: boolean } {
  const closeMs = () => (supportsDropdownMorph() ? DROPDOWN_CLOSE_MS : 0);
  const { present, closing } = useExitPresence(open, closeMs);
  if (!supportsDropdownMorph()) {
    return { present: open, closing: false };
  }
  return { present, closing };
}

/**
 * Presentational 3-slice backdrop + scaled shadow placed as the first child of
 * any `.ui-dropdown-surface` popover. Hidden at rest; takes over painting only
 * while `data-dropdown-morphing` is active.
 */
export function DropdownBackdrop() {
  return createElement(
    "div",
    { className: "ui-dropdown-backdrop", "aria-hidden": "true" },
    createElement("span", { className: "ui-dropdown-shadow" }),
    createElement("span", { className: "ui-dropdown-cap ui-dropdown-cap-top" }),
    createElement("span", { className: "ui-dropdown-cap ui-dropdown-cap-mid" }),
    createElement("span", { className: "ui-dropdown-cap ui-dropdown-cap-bot" }),
  );
}

export interface DropdownMorphOptions {
  readonly open: boolean;
  readonly closing: boolean;
  readonly openUp?: boolean;
  /** Re-trigger or skip opening morph until portal coordinates are measured. */
  readonly ready?: boolean;
}

/**
 * Drives the 120Hz pure-GPU 3-slice unfurl (open) and fold-back (close)
 * animation on a `.ui-dropdown-surface` containing `<DropdownBackdrop />` and
 * `.ui-dropdown-content`.
 */
export function useDropdownMorph(
  surfaceRef: RefObject<HTMLElement | null>,
  { open, closing, openUp = false, ready = true }: DropdownMorphOptions,
): void {
  const animsRef = useRef<Animation[]>([]);
  const genRef = useRef(0);
  const phaseRef = useRef<"idle" | "open" | "closing">("idle");

  useLayoutEffect(() => {
    const el = surfaceRef.current;
    const clearAnims = (resetDataset: boolean) => {
      for (const anim of animsRef.current) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      animsRef.current = [];
      if (resetDataset && el) {
        delete el.dataset.dropdownMorphing;
        const backdrop = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop");
        if (backdrop) backdrop.style.removeProperty("--dropdown-cap-r");
        const mid = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop > .ui-dropdown-cap-mid");
        if (mid) {
          mid.style.removeProperty("height");
          mid.style.removeProperty("transform-origin");
        }
        const shadow = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop > .ui-dropdown-shadow");
        if (shadow) shadow.style.removeProperty("transform-origin");
      }
    };

    if (!open || !ready || !el) {
      clearAnims(true);
      phaseRef.current = "idle";
      return;
    }

    const nextPhase = closing ? "closing" : "open";
    if (phaseRef.current === nextPhase) return;
    phaseRef.current = nextPhase;

    if (uiMotionReduced() || typeof el.animate !== "function") {
      clearAnims(true);
      return;
    }

    clearAnims(false);

    const rect = el.getBoundingClientRect();
    if (rect.height < 12 || rect.width < 12) {
      clearAnims(true);
      return;
    }

    const backdrop = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop");
    const shadow = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop > .ui-dropdown-shadow");
    const capTop = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop > .ui-dropdown-cap-top");
    const capMid = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop > .ui-dropdown-cap-mid");
    const capBot = el.querySelector<HTMLElement>(":scope > .ui-dropdown-backdrop > .ui-dropdown-cap-bot");
    const content = el.querySelector<HTMLElement>(":scope > .ui-dropdown-content");
    if (!backdrop || !capTop || !capMid || !capBot) {
      clearAnims(true);
      return;
    }

    const rawRadius = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius)
      : Number.NaN;
    const radiusPx = Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 12;

    // All layout reads finish before mutating dataset/style so revealing
    // .ui-dropdown-backdrop never forces a second synchronous layout flush.
    // The backdrop insets across the host's hairline border, matching rect.height.
    const boxH = rect.height;
    const capR = Math.max(4, Math.min(20, radiusPx, Math.floor(boxH / 2) - 2));
    const midTo = Math.max(2, boxH - capR * 2);
    const startH = Math.max(capR * 2 + 4, Math.min(Math.round(boxH * 0.44), 72));
    const midFrom = Math.max(2, startH - capR * 2);
    const scaleFrom = midFrom / midTo;
    const dy = startH - boxH; // <= 0
    const shadowScaleFrom = startH / boxH;
    const origin = openUp ? "bottom center" : "top center";

    const gen = ++genRef.current;
    el.dataset.dropdownMorphing = closing ? "closing" : "opening";
    backdrop.style.setProperty("--dropdown-cap-r", `${capR}px`);
    capMid.style.height = `${midTo.toFixed(2)}px`;
    capMid.style.transformOrigin = origin;
    if (shadow) shadow.style.transformOrigin = origin;

    const anims: Animation[] = [];
    const push = (target: HTMLElement | null, frames: Keyframe[], opts: KeyframeAnimationOptions) => {
      if (!target || typeof target.animate !== "function") return;
      anims.push(target.animate(frames, opts));
    };

    if (!closing) {
      const shellOpts: KeyframeAnimationOptions = {
        duration: DROPDOWN_OPEN_MS,
        easing: DROPDOWN_OPEN_EASING,
      };
      push(
        backdrop,
        [{ opacity: 0.45 }, { opacity: 1 }],
        { duration: 90, easing: "ease-out" },
      );
      push(
        capMid,
        [{ transform: `scaleY(${scaleFrom.toFixed(5)})` }, { transform: "scaleY(1)" }],
        shellOpts,
      );
      if (openUp) {
        push(
          capTop,
          [{ transform: `translate3d(0, ${(-dy).toFixed(2)}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
          shellOpts,
        );
      } else {
        push(
          capBot,
          [{ transform: `translate3d(0, ${dy.toFixed(2)}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
          shellOpts,
        );
      }
      push(
        shadow,
        [
          { opacity: 0, transform: `scaleY(${shadowScaleFrom.toFixed(5)})` },
          { opacity: 1, transform: "scaleY(1)" },
        ],
        shellOpts,
      );
      push(
        content,
        [
          { opacity: 0, transform: `translate3d(0, ${openUp ? 8 : -8}px, 0)` },
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ],
        {
          duration: DROPDOWN_CONTENT_OPEN_MS,
          delay: DROPDOWN_CONTENT_OPEN_DELAY_MS,
          easing: DROPDOWN_OPEN_EASING,
          fill: "backwards",
        },
      );
    } else {
      const shellOpts: KeyframeAnimationOptions = {
        duration: DROPDOWN_CLOSE_MS,
        easing: DROPDOWN_CLOSE_EASING,
        fill: "forwards",
      };
      push(
        content,
        [
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
          { opacity: 0, transform: `translate3d(0, ${openUp ? 6 : -6}px, 0)` },
        ],
        {
          duration: DROPDOWN_CONTENT_CLOSE_MS,
          easing: "ease-out",
          fill: "forwards",
        },
      );
      push(
        backdrop,
        [
          { opacity: 1, offset: 0 },
          { opacity: 1, offset: 0.42 },
          { opacity: 0, offset: 1 },
        ],
        {
          duration: DROPDOWN_CLOSE_MS,
          easing: "ease-in",
          fill: "forwards",
        },
      );
      push(
        capMid,
        [{ transform: "scaleY(1)" }, { transform: `scaleY(${scaleFrom.toFixed(5)})` }],
        shellOpts,
      );
      if (openUp) {
        push(
          capTop,
          [{ transform: "translate3d(0, 0, 0)" }, { transform: `translate3d(0, ${(-dy).toFixed(2)}px, 0)` }],
          shellOpts,
        );
      } else {
        push(
          capBot,
          [{ transform: "translate3d(0, 0, 0)" }, { transform: `translate3d(0, ${dy.toFixed(2)}px, 0)` }],
          shellOpts,
        );
      }
      push(
        shadow,
        [
          { opacity: 1, transform: "scaleY(1)" },
          { opacity: 0, transform: `scaleY(${shadowScaleFrom.toFixed(5)})` },
        ],
        shellOpts,
      );
    }

    // 让同一批 useLayoutEffect 内创建的 WAAPI 轨道在合成器首帧就绪时自然同相位起步，
    // 不回填空闲 VSync 滞后的 `timeline.currentTime`（避免低频唤醒首帧跳变）。
    animsRef.current = anims;

    if (!closing) {
      void Promise.all(
        anims.map((anim) => (anim.finished ? anim.finished.catch(() => {}) : Promise.resolve())),
      ).then(() => {
        if (genRef.current !== gen) return;
        clearAnims(true);
      });
    }

    return () => {
      if (genRef.current === gen && !closing) {
        clearAnims(true);
      }
    };
  }, [surfaceRef, open, closing, openUp, ready]);
}
