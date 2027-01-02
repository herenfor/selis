import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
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

const ACTIVE_TAB_HOST_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
};

const HIDDEN_TAB_HOST_STYLE: CSSProperties = {
  display: "none",
};

function findTabScroller(host: HTMLDivElement | null, tab: DrawerTab): HTMLElement | null {
  if (!host) return null;
  return host.querySelector<HTMLElement>(tab === "qa" ? ".byok-ai-transcript" : ".byok-ai-pane");
}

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
  const [mountedTabs, setMountedTabs] = useState<ReadonlySet<DrawerTab>>(() => new Set(["recap"]));
  const hostRefs = useRef<Partial<Record<DrawerTab, HTMLDivElement | null>>>({});
  const scrollTopRef = useRef<Partial<Record<DrawerTab, number>>>({});

  if (!mountedTabs.has(tab)) {
    const next = new Set(mountedTabs);
    next.add(tab);
    setMountedTabs(next);
  }

  const selectTab = (nextTab: DrawerTab): void => {
    if (nextTab === tab) return;
    const scroller = findTabScroller(hostRefs.current[tab] ?? null, tab);
    if (scroller) scrollTopRef.current[tab] = scroller.scrollTop;
    setTab(nextTab);
  };

  useEffect(() => {
    scrollTopRef.current = {};
    setTab("recap");
    setMountedTabs(new Set(["recap"]));
  }, [bookHash]);

  const { present, closing } = useExitPresence(open, menuCloseMs);
  useDismissLayer(open, onClose, "panel");

  useEffect(() => {
    if (!present && !open) {
      scrollTopRef.current = {};
      setMountedTabs((prev) => (prev.size === 1 && prev.has(tab) ? prev : new Set([tab])));
    }
  }, [present, open, tab]);

  useLayoutEffect(() => {
    if (!present) return;
    const scroller = findTabScroller(hostRefs.current[tab] ?? null, tab);
    const saved = scrollTopRef.current[tab];
    if (scroller && saved !== undefined && scroller.scrollTop !== saved) {
      scroller.scrollTop = saved;
    }
  }, [present, tab]);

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
            onClick={() => selectTab("recap")}
          >
            {t("byokAi.drawer.tab.recap")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "qa"}
            className={`byok-ai-tab${tab === "qa" ? " is-active" : ""}`}
            onClick={() => selectTab("qa")}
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

      {mountedTabs.has("recap") && (
        <div
          ref={(node) => { hostRefs.current.recap = node; }}
          className="byok-ai-tab-host"
          data-tab="recap"
          hidden={tab !== "recap"}
          aria-hidden={tab !== "recap" || undefined}
          style={tab === "recap" ? ACTIVE_TAB_HOST_STYLE : HIDDEN_TAB_HOST_STYLE}
          onScrollCapture={(event) => {
            if (tab !== "recap") return;
            const target = event.target as HTMLElement | null;
            if (target?.classList.contains("byok-ai-pane")) {
              scrollTopRef.current.recap = target.scrollTop;
            }
          }}
        >
          <ByokAiRecapTab
            open={open}
            book={book}
            bookHash={bookHash}
            spineIndex={spineIndex}
            config={config}
          />
        </div>
      )}
      {mountedTabs.has("qa") && (
        <div
          ref={(node) => { hostRefs.current.qa = node; }}
          className="byok-ai-tab-host"
          data-tab="qa"
          hidden={tab !== "qa"}
          aria-hidden={tab !== "qa" || undefined}
          style={tab === "qa" ? ACTIVE_TAB_HOST_STYLE : HIDDEN_TAB_HOST_STYLE}
          onScrollCapture={(event) => {
            if (tab !== "qa") return;
            const target = event.target as HTMLElement | null;
            if (target?.classList.contains("byok-ai-transcript")) {
              scrollTopRef.current.qa = target.scrollTop;
            }
          }}
        >
          <ByokAiQaTab
            open={open}
            book={book}
            bookHash={bookHash}
            spineIndex={spineIndex}
            config={config}
            onJumpToCitation={onJumpToCitation}
          />
        </div>
      )}
    </aside>
  );
}
