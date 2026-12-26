import { useEffect, useState } from "react";
import type { BookReviewValue } from "../../core/bookReview/types";
import type { ShelfEntry } from "../../core/shelfTypes";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { ReviewShareSheet } from "../../ui/share/ReviewShareSheet";
import type { ShareSurface } from "../../ui/share/shareOutput";
import { formatEntryCreators } from "../../ui/shelf/bookMetaDisplay";
import type { ThumbnailProvider } from "../../ui/thumbnail";

export interface ReviewShareOverlayProps {
  entry: ShelfEntry;
  review: BookReviewValue;
  provider?: ThumbnailProvider;
  readingSeconds?: number;
  onNotice?(text: string, kind: "ok" | "warn" | "error"): void;
  onClose(): void;
}

/**
 * Loads the book's full-resolution cover (falling back to cached thumbnail)
 * into a managed object URL and mounts `ReviewShareSheet`.
 */
export function ReviewShareOverlay({
  entry,
  review,
  provider,
  readingSeconds,
  onNotice,
  onClose,
}: ReviewShareOverlayProps) {
  const { t } = useUiText();
  const [coverUrl, setCoverUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!provider) {
      setCoverUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    const descriptor = {
      id: entry.id,
      contentHash: entry.contentHash,
      coverMime: entry.coverMime,
      thumbnailMime: entry.thumbnailMime,
    };
    void (async () => {
      try {
        const asset = (await provider.readSourceCover(descriptor))
          ?? (await provider.readCachedThumbnail(descriptor));
        if (cancelled || !asset || asset.bytes.byteLength === 0) return;
        const copy = new Uint8Array(asset.bytes.byteLength);
        copy.set(asset.bytes);
        objectUrl = URL.createObjectURL(new Blob([copy], { type: asset.mime || "image/jpeg" }));
        setCoverUrl(objectUrl);
      } catch {
        if (!cancelled) setCoverUrl(null);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [entry.contentHash, entry.coverMime, entry.id, entry.thumbnailMime, provider]);

  const platform = getRuntimeCapabilities().platform;
  const surface: ShareSurface = platform === "android"
    ? "android"
    : platform === "web"
      ? "browser"
      : "desktop";

  return (
    <ReviewShareSheet
      book={{
        title: entry.title,
        author: formatEntryCreators(entry, t) || undefined,
        coverUrl,
        readingSeconds,
      }}
      review={review}
      surface={surface}
      onClose={onClose}
      onNotice={(text, kind) => onNotice?.(text, kind)}
    />
  );
}
