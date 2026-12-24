import { TouchSlider } from "./TouchSlider";
import { InfoTip } from "./controls/InfoTip";
import { useUiText } from "./localization/UiLanguageProvider";
import {
  readScreenInsets,
  SCREEN_INSET_MAX_PX,
  SCREEN_INSET_MIN_PX,
  SCREEN_INSET_STEP_PX,
  type ScreenInsets,
  useScreenInsets,
} from "./screenInsets";

function InsetRow(props: {
  field: keyof ScreenInsets;
  label: string;
  value: number;
  onChange(next: number): void;
}) {
  const valueText = `${props.value} px`;
  const step = (delta: number) => {
    const current = readScreenInsets()[props.field];
    const next = Math.min(SCREEN_INSET_MAX_PX, Math.max(SCREEN_INSET_MIN_PX, current + delta));
    if (next !== current) props.onChange(next);
  };
  return (
    <div className="screen-inset-row">
      <div className="screen-inset-row-head">
        <span>{props.label}</span>
        <span className="screen-inset-value">{valueText}</span>
      </div>
      <div className="screen-inset-row-ctrl">
        <button
          type="button"
          className="screen-inset-step-btn"
          aria-label={`${props.label} -${SCREEN_INSET_STEP_PX}px`}
          disabled={props.value <= SCREEN_INSET_MIN_PX}
          onClick={() => step(-SCREEN_INSET_STEP_PX)}
        >
          −
        </button>
        <TouchSlider
          className="screen-inset-slider"
          min={SCREEN_INSET_MIN_PX}
          max={SCREEN_INSET_MAX_PX}
          step={SCREEN_INSET_STEP_PX}
          value={props.value}
          label={props.label}
          valueText={valueText}
          onChange={props.onChange}
        />
        <button
          type="button"
          className="screen-inset-step-btn"
          aria-label={`${props.label} +${SCREEN_INSET_STEP_PX}px`}
          disabled={props.value >= SCREEN_INSET_MAX_PX}
          onClick={() => step(SCREEN_INSET_STEP_PX)}
        >
          +
        </button>
      </div>
    </div>
  );
}

/**
 * User-adjustable extra top/bottom clearance added on top of automatic system
 * safe-area insets for both the shelf and the reader (#59).
 */
export function ScreenInsetsSection() {
  const { t } = useUiText();
  const [insets, update, reset] = useScreenInsets();
  const modified = insets.topPx > 0 || insets.bottomPx > 0;
  return (
    <section className="shelf-settings-group">
      <div className="shelf-settings-group-head">
        <span className="shelf-settings-group-label">
          <span>{t("shelfSettings.screenInsets.title")}</span>
          <InfoTip text={t("shelfSettings.screenInsets.detail")} />
        </span>
        <button type="button" className="ui-text-btn" disabled={!modified} onClick={reset}>
          {t("shelfSettings.screenInsets.reset")}
        </button>
      </div>
      <div className="shelf-settings-card screen-insets-card">
        <InsetRow
          field="topPx"
          label={t("shelfSettings.screenInsets.top")}
          value={insets.topPx}
          onChange={(topPx) => update({ topPx })}
        />
        <InsetRow
          field="bottomPx"
          label={t("shelfSettings.screenInsets.bottom")}
          value={insets.bottomPx}
          onChange={(bottomPx) => update({ bottomPx })}
        />
      </div>
    </section>
  );
}
