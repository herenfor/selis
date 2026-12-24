import { renderFeatureArtwork, type GuideFeatureArtworkId } from "./guideFeatureArtwork";
import { renderInteractionArtwork, type GuideInteractionArtworkId } from "./guideInteractionArtwork";

export type GuideIllustrationId = GuideInteractionArtworkId | GuideFeatureArtworkId;

const FEATURE_IDS: ReadonlySet<string> = new Set<GuideFeatureArtworkId>([
  "typography",
  "formats",
  "annotations",
  "shelf",
  "sync",
  "syncBasic",
]);

/**
 * Framed, theme-adaptive inline SVG schematic illustrating a guide entry.
 * Uses `data-ui-scale="fixed"` so global `--ui-icon-scale` never distorts the diagram.
 */
export function ReaderGuideIllustration({ id }: { readonly id: GuideIllustrationId }) {
  const artwork = FEATURE_IDS.has(id)
    ? renderFeatureArtwork(id as GuideFeatureArtworkId)
    : renderInteractionArtwork(id as GuideInteractionArtworkId);
  return (
    <figure className="reader-guide-figure" data-ui-scale="fixed" data-illustration={id} aria-hidden="true">
      <svg
        className="reader-guide-svg"
        viewBox="0 0 128 80"
        width="128"
        height="80"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {artwork}
      </svg>
    </figure>
  );
}
