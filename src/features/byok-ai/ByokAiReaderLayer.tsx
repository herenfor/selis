import { useEffect, useRef } from "react";
import type { Book } from "../../core/types";
import { ByokAiDrawer } from "./ByokAiDrawer";
import type { BookQaCitation } from "./client";
import { SelectionExplainPopover } from "./SelectionExplainPopover";
import { closeByokAiExplain, useByokAiReaderUi } from "./uiStore";

export interface ByokAiReaderLayerProps {
  readonly book: Book;
  readonly bookHash: string;
  readonly spineIndex: number;
  readonly drawerOpen: boolean;
  readonly onCloseDrawer: () => void;
  /** True whenever any reader panel, modal, or popover is open so selection explain closes cleanly. */
  readonly hasActiveSurface?: boolean;
  readonly onJumpToCitation: (citation: BookQaCitation) => void;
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
  onJumpToCitation,
}: ByokAiReaderLayerProps) {
  const ui = useByokAiReaderUi();
  const closeRef = useRef(onCloseDrawer);
  closeRef.current = onCloseDrawer;

  useEffect(() => () => {
    closeRef.current();
    closeByokAiExplain();
  }, []);
  useEffect(() => {
    if (!ui.ready) {
      closeRef.current();
      closeByokAiExplain();
    }
  }, [ui.ready]);
  useEffect(() => {
    if (hasActiveSurface || drawerOpen) {
      closeByokAiExplain();
    }
  }, [hasActiveSurface, drawerOpen]);
  useEffect(() => {
    closeByokAiExplain();
  }, [bookHash]);
  if (!ui.ready) return null;
  const { config, explain } = ui;
  const position = explain?.rect ? { x: explain.rect.left, y: explain.rect.bottom + 12 } : undefined;
  return (
    <>
      <ByokAiDrawer
        open={drawerOpen}
        onClose={onCloseDrawer}
        book={book}
        bookHash={bookHash}
        spineIndex={spineIndex}
        config={config}
        onJumpToCitation={onJumpToCitation}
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
          anchorRect={explain.rect}
          onClose={ui.closeExplain}
        />
      )}
    </>
  );
}
