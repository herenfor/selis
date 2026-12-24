import { Fragment } from "react";
import { useUiText } from "../localization/UiLanguageProvider";
import { ReaderGuideIllustration } from "./ReaderGuideIllustration";
import { buildReaderGuide, type GuidePlatformMode, type GuideShortcutItem, type GuideTipItem } from "./readerGuideModel";
import "./readerGuide.css";

export interface ReaderGuidePanelProps {
  mode: GuidePlatformMode;
  supportsFullscreen?: boolean;
  supportsVolumeKeyTurn?: boolean;
  supportsLanTransfer?: boolean;
  supportsCloudSync?: boolean;
}

function ShortcutKeys({ combos }: { combos: GuideShortcutItem["keys"] }) {
  return (
    <span className="reader-guide-keys">
      {combos.map((combo, comboIndex) => (
        <Fragment key={combo.join("+")}>
          {comboIndex > 0 && <span className="reader-guide-sep" aria-hidden="true">/</span>}
          <span className="reader-guide-combo">
            {combo.map((key, keyIndex) => (
              <Fragment key={`${key}-${keyIndex}`}>
                {keyIndex > 0 && <span className="reader-guide-plus" aria-hidden="true">+</span>}
                <kbd className="reader-guide-kbd">{key}</kbd>
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

function TipList({ items }: { items: readonly GuideTipItem[] }) {
  const { t } = useUiText();
  return (
    <ul className="reader-guide-list">
      {items.map((item) => (
        <li key={item.id} className="reader-guide-tip">
          <ReaderGuideIllustration id={item.illustration} />
          <div className="reader-guide-tip-copy">
            <h3 className="reader-guide-tip-title">{t(item.titleKey)}</h3>
            <p className="reader-guide-tip-detail">{t(item.detailKey)}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Concise reader guide & shortcuts reference inside Shelf Settings (ER-0242 / Issue #19).
 */
export function ReaderGuidePanel({
  mode,
  supportsFullscreen,
  supportsVolumeKeyTurn,
  supportsLanTransfer,
  supportsCloudSync,
}: ReaderGuidePanelProps) {
  const { t } = useUiText();
  const guide = buildReaderGuide({
    mode,
    supportsFullscreen,
    supportsVolumeKeyTurn,
    supportsLanTransfer,
    supportsCloudSync,
  });

  return (
    <div className="reader-guide">
      {guide.readerShortcuts.length > 0 && (
        <div className="shelf-settings-card reader-guide-card">
          <div className="shelf-settings-card-title">{t("readerGuide.group.shortcuts")}</div>
          <dl className="reader-guide-shortcuts">
            {guide.readerShortcuts.map((item) => (
              <div key={item.id} className="reader-guide-shortcut-row">
                <dt className="reader-guide-shortcut-label">{t(item.labelKey)}</dt>
                <dd className="reader-guide-shortcut-keys"><ShortcutKeys combos={item.keys} /></dd>
              </div>
            ))}
          </dl>
          {guide.imageShortcuts.length > 0 && (
            <>
              <div className="reader-guide-subhead">{t("readerGuide.group.imageShortcuts")}</div>
              <dl className="reader-guide-shortcuts">
                {guide.imageShortcuts.map((item) => (
                  <div key={item.id} className="reader-guide-shortcut-row">
                    <dt className="reader-guide-shortcut-label">{t(item.labelKey)}</dt>
                    <dd className="reader-guide-shortcut-keys"><ShortcutKeys combos={item.keys} /></dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </div>
      )}

      <div className="shelf-settings-card reader-guide-card">
        <div className="shelf-settings-card-title">
          {t(mode === "touch" ? "readerGuide.group.gestures" : "readerGuide.group.interactions")}
        </div>
        <TipList items={guide.interactionTips} />
      </div>

      <div className="shelf-settings-card reader-guide-card">
        <div className="shelf-settings-card-title">{t("readerGuide.group.features")}</div>
        <TipList items={guide.featureHighlights} />
      </div>
    </div>
  );
}
