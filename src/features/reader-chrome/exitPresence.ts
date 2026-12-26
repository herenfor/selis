/**
 * 浮层与对话框统一的退场驻留原语（P1-04）。
 *
 * 为脚注气泡、划词菜单、笔记编辑器、分享面板、日志面板、双页书签弹窗等
 * 统一提供 CSS token 驱动的退场时长读取与 `useExitValue<T>` 驻留 Hook：
 * - 当状态值从非空变为 `null` 时，保留最后一次非空数据并打上 `closing: true`，
 *   待退场动效（`--popover-close` 120ms / `--dialog-out` 160ms / `--menu-close` 200ms）播完后自动卸载；
 * - 若退场期间重新打开或收到新值，立即取消旧定时器无缝切换；
 * - 若传入 `immediate: true`（如从划词菜单直接切入笔记编辑器或关闭减少动效时时长为 0），则 0ms 立即卸载不叠层。
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export const POPOVER_CLOSE_MS = 120;
export const DIALOG_CLOSE_MS = 160;
export const SUBPAGE_CLOSE_MS = 180;
export const PUSH_CLOSE_MS = 240;

function readCssDurationMs(name: string, fallback: number): number {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return fallback;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!/^\d+(?:\.\d+)?m?s$/.test(raw)) return fallback;
  return parseFloat(raw) * (raw.endsWith("ms") ? 1 : 1000);
}

/** 读取 `--popover-close`（默认 120ms，减弱动效自动收敛为 80ms / 0ms）。 */
export function popoverCloseMs(): number {
  return readCssDurationMs("--popover-close", POPOVER_CLOSE_MS);
}

/** 读取 `--dialog-out`（默认 160ms，减弱动效自动收敛为 0ms）。 */
export function dialogCloseMs(): number {
  return readCssDurationMs("--dialog-out", DIALOG_CLOSE_MS);
}

/** 读取 `--subpage-out`（默认 180ms，减弱动效自动收敛为 100ms / 0ms）。 */
export function subpageCloseMs(): number {
  return readCssDurationMs("--subpage-out", SUBPAGE_CLOSE_MS);
}

/** 读取 `--push-out`（默认 240ms，减弱动效自动收敛为 120ms / 0ms）。 */
export function pushCloseMs(): number {
  return readCssDurationMs("--push-out", PUSH_CLOSE_MS);
}

export interface ExitValueState<T> {
  /** 当前应渲染的快照：打开态为最新值，退场态为最后一次非空值，完全卸载为 `null`。 */
  readonly value: T | null;
  /** 是否正处于 `.is-closing` 退场阶段。 */
  readonly closing: boolean;
}

/**
 * 携带数据快照的退场驻留 Hook：
 * - 初次挂载时若 `value === null`，不占任何状态直接返回 `{ value: null, closing: false }`；
 * - 从非空切到 `null` 时保留快照 `ms` 毫秒，并标记 `closing: true`；
 * - `immediate = true` 时立即清空快照不播退场（用于互斥弹窗直接接管，避免两个弹窗短暂重叠）。
 */
export function useExitValue<T>(
  value: T | null,
  closeMs: number | (() => number) = popoverCloseMs,
  immediate = false,
): ExitValueState<T> {
  const open = value !== null;
  const [present, setPresent] = useState(open);
  const latestValueRef = useRef<T | null>(value);
  const closeMsRef = useRef(closeMs);
  closeMsRef.current = closeMs;

  useIsomorphicLayoutEffect(() => {
    if (value !== null) {
      latestValueRef.current = value;
    }
  }, [value]);

  useIsomorphicLayoutEffect(() => {
    if (open && !present) {
      setPresent(true);
    }
  }, [open, present]);

  useEffect(() => {
    if (open) return;
    if (!present) {
      latestValueRef.current = null;
      return;
    }
    if (immediate) {
      latestValueRef.current = null;
      setPresent(false);
      return;
    }
    const ms = typeof closeMsRef.current === "function" ? closeMsRef.current() : closeMsRef.current;
    if (!(ms > 0)) {
      latestValueRef.current = null;
      setPresent(false);
      return;
    }
    const timer = setTimeout(() => {
      latestValueRef.current = null;
      setPresent(false);
    }, ms);
    return () => clearTimeout(timer);
  }, [open, present, immediate]);

  if (value !== null) {
    return { value, closing: false };
  }
  if (immediate || !present || latestValueRef.current === null) {
    return { value: null, closing: false };
  }
  return { value: latestValueRef.current, closing: true };
}
