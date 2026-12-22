import { useEffect, useState } from "react";
import type { Book } from "../../core/types";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { menuCloseMs, useExitPresence } from "../../ui/menuMotion";
import { CloseIcon, SparklesIcon } from "../../ui/readerIcons";
import { useDismissLayer } from "../../ui/useDismissLayer";
import { ByokAiQaTab } from "./ByokAiQaTab";
import { ByokAiRecapTab } from "./ByokAiRecapTab";
import type { BookQaCitation } from "./client";
import type { ByokAiConfig } from "./config";
import "./byokAi.css";

export interface ByokAiDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly book: Book;
  readonly bookHash: string;
  readonly spineIndex: number;
  readonly config: ByokAiConfig;
  readonly onJumpToCitation: (citation: BookQaCitation) => void;
}

type DrawerTab = "recap" | "qa";

/**
 * Desktop side drawer / mobile bottom sheet hosting the recap and book Q&A tabs.
 */
export function ByokAiDrawer({
  open,
  onClose,
  book,
  bookHash,
  spineIndex,
  config,
  onJumpToCitation,
}: ByokAiDrawerProps) {
  const { t } = useUiText();
  const [tab, setTab] = useState<DrawerTab>("recap");

  useEffect(() => {
    setTab("recap");
  }, [bookHash]);

  const { present, closing } = useExitPresence(open, menuCloseMs);
  useDismissLayer(open, onClose, "panel");

  if (!present) return null;

  return (
    <aside
      className={`byok-ai-drawer${closing ? " is-closing" : ""}`}
      role="dialog"
      aria-modal="false"
      aria-label={t("byokAi.drawer.title")}
    >
      <header className="byok-ai-head">
        <span className="byok-ai-head-brand" title={t("byokAi.drawer.title")}>
          <SparklesIcon size={15} />
        </span>
        <div className="byok-ai-tabs" role="tablist" aria-label={t("byokAi.drawer.tabs")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "recap"}
            className={`byok-ai-tab${tab === "recap" ? " is-active" : ""}`}
            onClick={() => setTab("recap")}
          >
            {t("byokAi.drawer.tab.recap")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "qa"}
            className={`byok-ai-tab${tab === "qa" ? " is-active" : ""}`}
            onClick={() => setTab("qa")}
          >
            {t("byokAi.drawer.tab.qa")}
          </button>
        </div>
        <button
          type="button"
          className="byok-ai-icon-btn"
          onClick={onClose}
          aria-label={t("byokAi.drawer.close")}
        >
          <CloseIcon size={14} />
        </button>
      </header>

      {tab === "recap" ? (
        <ByokAiRecapTab
          open={open}
          book={book}
          bookHash={bookHash}
          spineIndex={spineIndex}
          config={config}
        />
      ) : (
        <ByokAiQaTab
          open={open}
          book={book}
          bookHash={bookHash}
          spineIndex={spineIndex}
          config={config}
          onJumpToCitation={onJumpToCitation}
        />
      )}
    </aside>
  );
}
