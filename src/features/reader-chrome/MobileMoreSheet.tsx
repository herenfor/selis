/**
 * 移动端阅读器「更多」底部手势面板（P1-04）。
 *
 * 从 `App.tsx` 拆出并接入统一的 `useSheetDrag`（顶部拖拽手柄 + 内容区到顶下拉关闭 + 遮罩透明度联动），
 * 补齐触屏跟手关闭与动量退场体验。
 */

import React, { useRef } from "react";
import { useSheetDrag } from "../../ui/sheetDrag";
import { SettingsSwitch } from "../../ui/ReadingSettings";
import { ChevronRightIcon } from "../../ui/readerIcons";
import { useUiText } from "../../ui/localization/UiLanguageProvider";

export interface MobileMoreSheetProps {
  closing: boolean;
  onClose(): void;
  supportsKeepScreenOn: boolean;
  keepScreenOn: boolean;
  onKeepScreenOnChange(value: boolean): void;
  supportsSystemStatusBar: boolean;
  hideSystemStatusBar: boolean;
  onHideSystemStatusBarChange(value: boolean): void;
  onOpenReadingSettings(): void;
  /** BYOK AI 助手：仅在完整配置后由调用方提供；缺省则完全不渲染入口。 */
  onOpenByokAi?: () => void;
  /** 听书朗读入口（固定版式书籍不显示）。 */
  onOpenTts?: () => void;
}

export const MobileMoreSheet: React.FC<MobileMoreSheetProps> = React.memo(({
  closing,
  onClose,
  supportsKeepScreenOn,
  keepScreenOn,
  onKeepScreenOnChange,
  supportsSystemStatusBar,
  hideSystemStatusBar,
  onHideSystemStatusBarChange,
  onOpenReadingSettings,
  onOpenByokAi,
  onOpenTts,
}) => {
  const { t } = useUiText();
  const sheetRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  const sheet = useSheetDrag({
    sheetRef,
    contentRef,
    backdropRef,
    disabled: closing,
    onDismiss: onClose,
  });

  return (
    <>
      <div
        ref={backdropRef}
        className={`mobile-more-backdrop${closing ? " is-closing" : ""}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={sheetRef}
        className={`mobile-more-sheet${closing ? " is-closing" : ""}${sheet.dragging ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("appUi.more.dialog")}
      >
        <div className="drawer-drag-handle" aria-hidden="true" {...sheet.grip} />
        <div className="mobile-more-title" {...sheet.grip}>{t("appUi.more.title")}</div>
        <div className="mobile-more-list" ref={contentRef}>
          {supportsKeepScreenOn && (
            <SettingsSwitch
              label={t("shelfMenu.keepScreenOn")}
              checked={keepScreenOn}
              onChange={onKeepScreenOnChange}
            />
          )}
          {supportsSystemStatusBar && (
            <SettingsSwitch
              label={t("shelfMenu.statusBar.tip")}
              checked={hideSystemStatusBar}
              onChange={onHideSystemStatusBarChange}
            />
          )}
          {onOpenTts && (
            <button
              type="button"
              className="shelf-settings-row"
              onClick={onOpenTts}
            >
              <span className="shelf-settings-row-text">
                <strong>{t("tts.more.title")}</strong>
                <small>{t("tts.more.detail")}</small>
              </span>
              <ChevronRightIcon size={15} className="shelf-settings-row-chevron" />
            </button>
          )}
          {onOpenByokAi && (
            <button
              type="button"
              className="shelf-settings-row"
              onClick={onOpenByokAi}
            >
              <span className="shelf-settings-row-text">
                <strong>{t("byokAi.more.title")}</strong>
                <small>{t("byokAi.more.detail")}</small>
              </span>
              <ChevronRightIcon size={15} className="shelf-settings-row-chevron" />
            </button>
          )}
          <button
            type="button"
            className="shelf-settings-row"
            onClick={onOpenReadingSettings}
          >
            <span className="shelf-settings-row-text">
              <strong>{t("tapRegions.title")}</strong>
              <small>{t("appUi.more.tapRegions.detail")}</small>
            </span>
            <ChevronRightIcon size={15} className="shelf-settings-row-chevron" />
          </button>
        </div>
      </div>
    </>
  );
});
