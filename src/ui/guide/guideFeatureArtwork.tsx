import type { ReactNode } from "react";

export type GuideFeatureArtworkId =
  | "typography"
  | "formats"
  | "annotations"
  | "shelf"
  | "sync"
  | "syncBasic";

/** Theme-adaptive schematic diagrams for core SeLis feature highlights (128×80). */
export function renderFeatureArtwork(id: GuideFeatureArtworkId): ReactNode {
  switch (id) {
    case "typography":
      return (
        <>
          <rect x="10" y="11" width="108" height="58" rx="6" className="rg-surface" />
          <line x1="64" y1="11" x2="64" y2="69" className="rg-divider" />
          {/* Left page: text + inline illustration */}
          <rect x="18" y="20" width="38" height="3.5" rx="1.75" className="rg-line-strong" />
          <rect x="18" y="27.5" width="35" height="3" rx="1.5" className="rg-line-dim" />
          <rect x="18" y="34" width="38" height="19" rx="3" className="rg-accent-tint" />
          <path d="M21 51l9-9 7 6 5-4 11 7z" className="rg-accent-soft" />
          <rect x="18" y="57.5" width="30" height="3" rx="1.5" className="rg-line-dim" />
          {/* Right page: vector "Aa" + theme swatches */}
          <path d="M74 42l5.5-16h1.5L86.5 42M76.3 36.5h7.9" className="rg-stroke-fg" strokeWidth="2" />
          <path d="M98.5 34.5a4.5 4.5 0 1 0 0 6v-6M98.5 34.5V42" className="rg-stroke-accent" strokeWidth="2" />
          <circle cx="77" cy="56" r="4.5" fill="#ffffff" className="rg-swatch-border" />
          <circle cx="91" cy="56" r="4.5" fill="#f3e9d2" className="rg-stroke-accent" strokeWidth="1.8" />
          <circle cx="105" cy="56" r="4.5" fill="#23262d" className="rg-swatch-border" />
        </>
      );
    case "formats":
      return (
        <>
          {/* Left text document card */}
          <g transform="rotate(-7 34 42)">
            <rect x="16" y="18" width="36" height="46" rx="5" className="rg-surface" />
            <rect x="22" y="28" width="24" height="3.2" rx="1.6" className="rg-line-dim" />
            <rect x="22" y="35" width="21" height="3.2" rx="1.6" className="rg-line-dim" />
            <rect x="22" y="42" width="24" height="3.2" rx="1.6" className="rg-line-dim" />
            <rect x="22" y="49" width="16" height="3.2" rx="1.6" className="rg-line-dim" />
          </g>
          {/* Right manga/PDF grid card */}
          <g transform="rotate(7 94 42)">
            <rect x="76" y="18" width="36" height="46" rx="5" className="rg-surface" />
            <rect x="82" y="25" width="11" height="14" rx="2" className="rg-accent-tint" />
            <rect x="95" y="25" width="11" height="14" rx="2" className="rg-note-soft" />
            <rect x="82" y="42" width="24" height="15" rx="2" className="rg-accent-soft" />
          </g>
          {/* Center hero EPUB card */}
          <rect x="44" y="12" width="40" height="54" rx="5.5" className="rg-float rg-stroke-accent-thin" />
          <path d="M68 12h9v14l-4.5-3.5L68 26z" className="rg-bookmark-fill" />
          <rect x="51" y="33" width="22" height="4" rx="2" className="rg-line-strong" />
          <rect x="51" y="41" width="26" height="3.2" rx="1.6" className="rg-line-dim" />
          <rect x="51" y="48" width="23" height="3.2" rx="1.6" className="rg-line-dim" />
          <rect x="51" y="55" width="16" height="3.2" rx="1.6" className="rg-accent-fill" />
        </>
      );
    case "annotations":
      return (
        <>
          {/* Underlying book page with highlight */}
          <rect x="10" y="16" width="56" height="52" rx="5" className="rg-surface" />
          <rect x="17" y="26" width="36" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="17" y="34" width="40" height="8" rx="2" className="rg-highlight" />
          <rect x="17" y="46" width="34" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="17" y="54" width="26" height="3.5" rx="1.75" className="rg-line-dim" />
          {/* Elevated quote share card */}
          <rect x="48" y="10" width="70" height="56" rx="7" className="rg-float rg-stroke-accent-thin" />
          <rect x="57" y="20" width="3.5" height="22" rx="1.75" className="rg-note-fill" />
          <rect x="65" y="21" width="42" height="4" rx="2" className="rg-line-strong" />
          <rect x="65" y="29" width="38" height="3.5" rx="1.75" className="rg-line-strong" />
          <rect x="65" y="37" width="28" height="3.5" rx="1.75" className="rg-line-dim" />
          <line x1="57" y1="50" x2="109" y2="50" className="rg-divider" />
          <circle cx="60" cy="57" r="2.5" className="rg-accent-fill" />
          <rect x="66" y="55.5" width="22" height="3" rx="1.5" className="rg-line-dim" />
        </>
      );
    case "shelf":
      return (
        <>
          <rect x="10" y="10" width="108" height="60" rx="6" className="rg-surface" />
          {/* Folder card stack */}
          <rect x="21" y="21" width="22" height="28" rx="3" className="rg-zone" />
          <rect x="18" y="24" width="22" height="28" rx="3" className="rg-accent-tint rg-stroke-accent-thin" />
          <rect x="22" y="30" width="14" height="3" rx="1.5" className="rg-accent-fill" />
          {/* Book cover cards */}
          <rect x="47" y="23" width="21" height="29" rx="3" className="rg-note-soft" />
          <rect x="51" y="29" width="13" height="3" rx="1.5" className="rg-note-fill" />
          <rect x="74" y="23" width="21" height="29" rx="3" className="rg-zone" />
          <rect x="78" y="29" width="12" height="3" rx="1.5" className="rg-line-strong" />
          {/* Shelf plank */}
          <line x1="16" y1="56" x2="112" y2="56" className="rg-divider" />
          {/* Search magnifier + AI sparkle */}
          <circle cx="98" cy="45" r="10.5" className="rg-float" />
          <circle cx="96.5" cy="43.5" r="4.5" className="rg-stroke-accent" strokeWidth="1.8" />
          <path d="M100 47l3.5 3.5" className="rg-stroke-accent" strokeWidth="1.8" />
          <path d="M107 18l1.2 3.2 3.2 1.2-3.2 1.2-1.2 3.2-1.2-3.2-3.2-1.2 3.2-1.2z" className="rg-note-fill" />
        </>
      );
    case "sync":
      return (
        <>
          {/* Cloud node */}
          <path
            d="M48 36h32a8 8 0 0 0 1.4-15.9A11.5 11.5 0 0 0 58.6 19a7.8 7.8 0 0 0-10.6 17z"
            className="rg-accent-tint rg-stroke-accent"
            strokeWidth="1.7"
          />
          {/* Auto-sync circular arrows inside cloud */}
          <path d="M60 24.5a4.8 4.8 0 0 1 7.6 1M68 29.5a4.8 4.8 0 0 1-7.6-1" className="rg-stroke-accent" strokeWidth="1.5" />
          <path d="M68.2 23.3v2.5h-2.5M59.8 30.7v-2.5h2.5" className="rg-stroke-accent" strokeWidth="1.4" />
          {/* Left desktop device */}
          <rect x="13" y="44" width="32" height="20" rx="3" className="rg-surface" />
          <line x1="9" y1="67" x2="49" y2="67" className="rg-stroke-fg" strokeWidth="2" />
          <rect x="19" y="50" width="20" height="3" rx="1.5" className="rg-line-dim" />
          <rect x="19" y="56" width="14" height="3" rx="1.5" className="rg-accent-fill" />
          {/* Right phone device */}
          <rect x="92" y="40" width="22" height="30" rx="4.5" className="rg-surface" />
          <rect x="97" y="47" width="12" height="3" rx="1.5" className="rg-line-dim" />
          <rect x="97" y="53" width="9" height="3" rx="1.5" className="rg-accent-fill" />
          <rect x="99" y="65.5" width="8" height="2" rx="1" className="rg-line-dim" />
          {/* Sync bridges */}
          <path d="M35 42c3-6 7-8 12-9" className="rg-stroke-accent" strokeWidth="1.6" strokeDasharray="3 2.5" />
          <path d="M92 42c-3-6-7-8-12-9" className="rg-stroke-accent" strokeWidth="1.6" strokeDasharray="3 2.5" />
          <path d="M53 56h30M57 53l-4 3 4 3M79 53l4 3-4 3" className="rg-stroke-fg" strokeWidth="1.5" />
        </>
      );
    case "syncBasic":
      return (
        <>
          <rect x="38" y="16" width="52" height="48" rx="7" className="rg-surface rg-stroke-accent-thin" />
          <path d="M38 30h52" className="rg-divider" />
          <rect x="55" y="21" width="18" height="4" rx="2" className="rg-accent-fill" />
          <path d="M55 51V39M51 43l4-4 4 4" className="rg-stroke-accent" strokeWidth="1.8" />
          <path d="M73 39v12M69 47l4 4 4-4" className="rg-stroke-fg" strokeWidth="1.8" />
        </>
      );
  }
}
