import { useEffect, useRef } from "react";
import type { Book } from "../../core/types";
import { ByokAiDrawer } from "./ByokAiDrawer";
import { SelectionExplainPopover } from "./SelectionExplainPopover";
import { closeByokAiDrawer, closeByokAiExplain, useByokAiReaderUi } from "./uiStore";

export interface ByokAiReaderLayerProps {
  readonly book: Book;
  readonly bookHash: string;
  readonly spineIndex: number;
  readonly drawerOpen?: boolean;
  readonly onCloseDrawer?: () => void;
  /** True whenever any reader panel, modal, or popover is open so selection explain closes cleanly. */
  readonly hasActiveSurface?: boolean;
  readonly onJumpToChapter: (spineIndex: number, charOffset?: number) => void;
}

/**
 * Hosts the two in-reader BYOK AI surfaces (drawer and selection explain
 * popover). Before a complete configuration exists it renders nothing, so no
 * AI trigger or surface exists in the reader.
 */
export function ByokAiReaderLayer({
  book,
  bookHash,
  spineIndex,
  drawerOpen,
  onCloseDrawer,
  hasActiveSurface = false,
  onJumpToChapter,
}: ByokAiReaderLayerProps) {
  const ui = useByokAiReaderUi();
  const effectiveOpen = drawerOpen ?? ui.drawerOpen;
  const effectiveClose = onCloseDrawer ?? ui.closeDrawer;
  const closeRef = useRef(effectiveClose);
  closeRef.current = effectiveClose;

  useEffect(() => () => {
    closeRef.current();
    closeByokAiDrawer();
    closeByokAiExplain();
  }, []);
  useEffect(() => {
    if (!ui.ready) {
      closeRef.current();
      closeByokAiDrawer();
      closeByokAiExplain();
    }
  }, [ui.ready]);
  useEffect(() => {
    if (hasActiveSurface || effectiveOpen) {
      closeByokAiExplain();
    }
  }, [hasActiveSurface, effectiveOpen]);
  useEffect(() => {
    closeByokAiExplain();
  }, [bookHash]);
  if (!ui.ready) return null;
  const { config, explain } = ui;
  const position = explain?.rect ? { x: explain.rect.left, y: explain.rect.bottom + 12 } : undefined;
  return (
    <>
      <ByokAiDrawer
        open={effectiveOpen}
        onClose={effectiveClose}
        book={book}
        bookHash={bookHash}
        spineIndex={spineIndex}
        config={config}
        onJumpToChapter={onJumpToChapter}
      />
      {explain && (
        <SelectionExplainPopover
          key={`${explain.spineIndex}:${explain.text}`}
          selectedText={explain.text}
          spineIndex={explain.spineIndex}
          book={book}
          bookHash={bookHash}
          config={config}
          position={position}
          onClose={ui.closeExplain}
        />
      )}
    </>
  );
}
