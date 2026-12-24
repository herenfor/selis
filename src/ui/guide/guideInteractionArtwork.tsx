import type { ReactNode } from "react";

export type GuideInteractionArtworkId =
  | "selection"
  | "dockSidebar"
  | "imageDesktop"
  | "progressBar"
  | "tapZones"
  | "cornerBookmark"
  | "volumeKeys"
  | "selectionTouch"
  | "imageTouch";

/** Theme-adaptive schematic diagrams for desktop & touch reader interactions (128×80). */
export function renderInteractionArtwork(id: GuideInteractionArtworkId): ReactNode {
  switch (id) {
    case "selection":
      return (
        <>
          <rect x="14" y="10" width="100" height="62" rx="6" className="rg-surface" />
          <rect x="24" y="24" width="52" height="4" rx="2" className="rg-line-dim" />
          <rect x="24" y="34" width="14" height="4" rx="2" className="rg-line-dim" />
          <rect x="41" y="32" width="49" height="9" rx="2.5" className="rg-highlight" />
          <rect x="44" y="34.5" width="43" height="4" rx="2" className="rg-line-strong" />
          <rect x="24" y="46" width="76" height="4" rx="2" className="rg-line-dim" />
          <rect x="24" y="55" width="58" height="4" rx="2" className="rg-line-dim" />
          {/* Floating selection popover */}
          <rect x="33" y="13" width="64" height="15" rx="7.5" className="rg-float" />
          <circle cx="44" cy="20.5" r="3" className="rg-note-fill" />
          <path d="M54 18.8h6.5M54 22.2h4.5" className="rg-stroke-fg" strokeWidth="1.5" />
          <rect x="68" y="17.5" width="6" height="6" rx="1.2" className="rg-stroke-fg" strokeWidth="1.4" />
          <circle cx="85" cy="20.5" r="3" className="rg-accent-fill" />
          {/* Pointer arrow */}
          <path d="M90 41v11l3.2-2.8 2.3 4.3 1.9-1-2.3-4.3 4-.2z" className="rg-fg-fill" />
        </>
      );
    case "dockSidebar":
      return (
        <>
          <rect x="10" y="10" width="108" height="60" rx="6" className="rg-surface" />
          <path d="M16 10h32v60H16a6 6 0 0 1-6-6V16a6 6 0 0 1 6-6z" className="rg-accent-tint" />
          {/* Pin mark */}
          <circle cx="40.5" cy="18" r="2.2" className="rg-accent-fill" />
          <path d="M40.5 20.2v4" className="rg-stroke-accent" strokeWidth="1.5" />
          {/* TOC rows */}
          <rect x="16" y="28" width="26" height="5" rx="2.5" className="rg-accent-fill" />
          <rect x="16" y="38" width="22" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="16" y="46" width="25" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="16" y="54" width="19" height="3.5" rx="1.75" className="rg-line-dim" />
          {/* Draggable divider */}
          <line x1="48" y1="10" x2="48" y2="70" className="rg-stroke-accent" strokeWidth="1.8" />
          <rect x="43" y="33" width="10" height="14" rx="5" className="rg-float" />
          <path d="M46.5 38l-2 2 2 2M49.5 38l2 2-2 2" className="rg-stroke-accent" strokeWidth="1.4" />
          {/* Reader text */}
          <rect x="59" y="21" width="32" height="4.5" rx="2" className="rg-line-strong" />
          <rect x="59" y="32" width="49" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="59" y="40" width="45" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="59" y="48" width="48" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="59" y="56" width="34" height="3.5" rx="1.75" className="rg-line-dim" />
        </>
      );
    case "imageDesktop":
      return (
        <>
          <rect x="10" y="9" width="108" height="62" rx="6" className="rg-stage" />
          <rect x="28" y="15" width="72" height="39" rx="4" className="rg-surface rg-stroke-accent-thin" />
          <circle cx="44" cy="26" r="4.5" className="rg-note-fill" />
          <path d="M32 50l17-16 12 11 9-8 16 13z" className="rg-accent-soft" />
          {/* Zoom badge */}
          <circle cx="91" cy="23" r="5" className="rg-float" />
          <path d="M89 23h4M91 21v4" className="rg-stroke-accent" strokeWidth="1.4" />
          {/* Bottom viewer toolbar */}
          <rect x="41" y="58" width="46" height="9.5" rx="4.75" className="rg-float" />
          <path d="M53.5 64.5a2.6 2.6 0 1 1 2.2-3.9" className="rg-stroke-fg" strokeWidth="1.3" />
          <path d="M55.8 59.8v2h-2" className="rg-stroke-fg" strokeWidth="1.3" />
          <path d="M72 60v4.4M70 62.6l2 2 2-2M69 65.8h6" className="rg-stroke-accent" strokeWidth="1.4" />
        </>
      );
    case "progressBar":
      return (
        <>
          <rect x="12" y="9" width="104" height="62" rx="6" className="rg-surface" />
          <rect x="22" y="18" width="44" height="4" rx="2" className="rg-line-dim" />
          <rect x="22" y="26" width="84" height="3.5" rx="1.75" className="rg-line-dim" />
          {/* Chapter bubble above thumb */}
          <rect x="54" y="34" width="38" height="14" rx="4" className="rg-accent-fill" />
          <path d="M70 48l3 4 3-4z" className="rg-accent-fill" />
          <rect x="61" y="39.5" width="24" height="3" rx="1.5" className="rg-on-accent" />
          {/* Progress track */}
          <rect x="22" y="57.5" width="84" height="4" rx="2" className="rg-track" />
          <rect x="22" y="57.5" width="51" height="4" rx="2" className="rg-accent-fill" />
          <circle cx="42" cy="59.5" r="1.4" className="rg-on-accent" />
          <circle cx="92" cy="59.5" r="1.4" className="rg-line-dim" />
          <circle cx="73" cy="59.5" r="5" className="rg-accent-fill rg-thumb-ring" />
        </>
      );
    case "tapZones":
      return (
        <>
          <rect x="22" y="8" width="84" height="64" rx="8" className="rg-surface" />
          <rect x="26" y="12" width="22" height="56" rx="4" className="rg-zone" />
          <rect x="51" y="12" width="26" height="56" rx="4" className="rg-accent-tint" />
          <rect x="80" y="12" width="22" height="56" rx="4" className="rg-zone" />
          <path d="M39 36l-4 4 4 4" className="rg-stroke-fg" strokeWidth="1.8" />
          <path d="M89 36l4 4-4 4" className="rg-stroke-fg" strokeWidth="1.8" />
          <circle cx="64" cy="40" r="8.5" className="rg-stroke-accent" strokeWidth="1.3" strokeDasharray="2.5 2.5" />
          <path d="M60 37h8M60 40h8M60 43h8" className="rg-stroke-accent" strokeWidth="1.6" />
        </>
      );
    case "cornerBookmark":
      return (
        <>
          <rect x="18" y="10" width="92" height="60" rx="6" className="rg-surface" />
          <rect x="28" y="23" width="46" height="4" rx="2" className="rg-line-strong" />
          <rect x="28" y="33" width="54" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="28" y="42" width="50" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="28" y="51" width="42" height="3.5" rx="1.75" className="rg-line-dim" />
          {/* Tap target ring at top-right corner */}
          <circle cx="96" cy="21" r="10" className="rg-bookmark-ring" strokeWidth="1.4" strokeDasharray="2.5 2.5" />
          <path d="M90.5 10h11v25l-5.5-4.5-5.5 4.5z" className="rg-bookmark-fill" />
        </>
      );
    case "volumeKeys":
      return (
        <>
          <rect x="33" y="8" width="46" height="64" rx="8" className="rg-surface" />
          <rect x="42" y="20" width="28" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="42" y="28" width="24" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="42" y="36" width="27" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="42" y="44" width="22" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="48" y="65" width="16" height="2.5" rx="1.25" className="rg-line-dim" />
          {/* Side volume buttons */}
          <rect x="79.5" y="18" width="4.5" height="13" rx="2" className="rg-accent-fill" />
          <rect x="79.5" y="35" width="4.5" height="13" rx="2" className="rg-accent-fill" />
          {/* Direction cues */}
          <path d="M91 24.5h9M96.5 21l3.5 3.5-3.5 3.5" className="rg-stroke-accent" strokeWidth="1.6" />
          <path d="M100 41.5h-9M94.5 38l-3.5 3.5 3.5 3.5" className="rg-stroke-fg" strokeWidth="1.6" />
        </>
      );
    case "selectionTouch":
      return (
        <>
          <rect x="10" y="10" width="46" height="60" rx="5" className="rg-surface" />
          <rect x="72" y="10" width="46" height="60" rx="5" className="rg-surface" />
          <rect x="17" y="20" width="32" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="17" y="29" width="28" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="24" y="41" width="25" height="8" rx="2" className="rg-highlight" />
          <rect x="17" y="52" width="32" height="8" rx="2" className="rg-highlight" />
          {/* Start teardrop handle */}
          <circle cx="23" cy="51" r="3" className="rg-accent-fill" />
          {/* Cross-page bridge arrow */}
          <path d="M52 55c7 0 9-33 17-33" className="rg-stroke-accent" strokeWidth="1.8" strokeDasharray="3 2" />
          <path d="M66.5 19l3.5 3-3.5 3" className="rg-stroke-accent" strokeWidth="1.6" />
          {/* Next page continuation */}
          <rect x="79" y="19" width="32" height="8" rx="2" className="rg-highlight" />
          <rect x="79" y="30" width="22" height="8" rx="2" className="rg-highlight" />
          <circle cx="102" cy="40" r="3" className="rg-accent-fill" />
          <rect x="79" y="47" width="30" height="3.5" rx="1.75" className="rg-line-dim" />
          <rect x="79" y="55" width="24" height="3.5" rx="1.75" className="rg-line-dim" />
        </>
      );
    case "imageTouch":
      return (
        <>
          <rect x="14" y="9" width="100" height="62" rx="7" className="rg-stage" />
          <rect x="26" y="15" width="76" height="44" rx="4" className="rg-surface rg-stroke-accent-thin" />
          <circle cx="42" cy="27" r="4.5" className="rg-note-fill" />
          <path d="M30 55l18-17 13 11 10-9 26 15z" className="rg-accent-soft" />
          {/* Pinch zoom diagonal arrows */}
          <path d="M56 32l-8-8M48 29v-5h5" className="rg-stroke-accent" strokeWidth="1.7" />
          <path d="M72 42l8 8M80 45v5h-5" className="rg-stroke-accent" strokeWidth="1.7" />
          {/* Save badge */}
          <circle cx="98" cy="59" r="7.5" className="rg-float" />
          <path d="M98 55.5v5M95.5 58.5l2.5 2.5 2.5-2.5M94.5 62.5h7" className="rg-stroke-accent" strokeWidth="1.5" />
        </>
      );
  }
}
