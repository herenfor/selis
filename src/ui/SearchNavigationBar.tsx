import type { ReactNode } from "react";
import { useUiText } from "./localization/UiLanguageProvider";
import { ChevronRightIcon, CloseIcon, SearchIcon } from "./readerIcons";
import type { ReaderSearchController } from "./useReaderSearchController";
import "./searchNavigation.css";

type BarProps = ReaderSearchController["barProps"] & { hidden?: boolean; placement: "phone" | "desktop"; raised?: boolean };

function NavAction({ label, icon, disabled, onClick }: {
  label: string; icon: ReactNode; disabled?: boolean; onClick(): void;
}) {
  return <button type="button" className="search-nav-btn search-nav-action" aria-label={label} title={label}
    disabled={disabled} onClick={onClick}>{icon}<span>{label}</span></button>;
}

/**
 * Reader-side search navigation: visible while the current book has a search
 * query with published hits and the result panel is closed. Every action goes
 * through the existing precise-navigation entry; this bar owns no position.
 */
export function SearchNavigationBar(props: BarProps) {
  const { t } = useUiText();
  if (props.hidden || (props.count === 0 && !props.scanning)) return null;
  const position = props.current === null ? 0 : props.current + 1;
  const atEnd = props.current === null ? props.count === 0 : props.current >= props.count - 1;
  return (
    <div className={`search-nav-bar is-${props.placement}${props.raised ? " is-raised" : ""}`} role="group" aria-label={t("search.title")}>
      <span className="search-nav-position" aria-live="polite">
        {props.paused
          ? t("search.status.paused")
          : t("search.nav.progress", { current: position, total: props.count })}
        {props.waiting && ` · ${t("search.nav.waiting")}`}
      </span>
      <NavAction
        label={t("search.nav.prev")} icon={<ChevronRightIcon size={18} style={{ transform: "scaleX(-1)" }} />}
        onClick={props.onPrevious}
        disabled={props.busy || props.current === null || props.current <= 0}
      />
      <NavAction
        label={t("search.nav.next")} icon={<ChevronRightIcon size={18} />}
        onClick={props.onNext}
        disabled={props.busy || (atEnd && !props.scanning)}
      />
      <NavAction label={t("search.nav.back")} icon={<SearchIcon size={18} />} onClick={props.onBackToResults} />
      <button type="button" className="search-nav-btn is-close" onClick={props.onClose}
        aria-label={t("search.nav.exit")} title={t("search.nav.exit")}><CloseIcon /></button>
    </div>
  );
}
