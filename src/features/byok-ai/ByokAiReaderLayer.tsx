import { useEffect } from "react";
import type { Book } from "../../core/types";
import { ByokAiDrawer } from "./ByokAiDrawer";
import { SelectionExplainPopover } from "./SelectionExplainPopover";
import { closeByokAiDrawer, closeByokAiExplain, useByokAiReaderUi } from "./uiStore";

export interface ByokAiReaderLayerProps {
  readonly book: Book;
  readonly bookHash: string;
  readonly spineIndex: number;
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
  onJumpToChapter,
}: ByokAiReaderLayerProps) {
  const ui = useByokAiReaderUi();
  useEffect(() => () => {
    closeByokAiDrawer();
    closeByokAiExplain();
  }, []);
  useEffect(() => {
    if (!ui.ready) {
      closeByokAiDrawer();
      closeByokAiExplain();
    }
  }, [ui.ready]);
  useEffect(() => {
    closeByokAiExplain();
  }, [bookHash]);
  if (!ui.ready) return null;
  const { config, explain } = ui;
  const position = explain?.rect ? { x: explain.rect.left, y: explain.rect.bottom + 12 } : undefined;
  return (
    <>
      <ByokAiDrawer
        open={ui.drawerOpen}
        onClose={ui.closeDrawer}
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
