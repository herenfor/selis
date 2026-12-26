import type { SVGProps } from "react";

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

export function ArrowLeftIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-arrow-left ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12.5 15.5L7 10l5.5-5.5" />
    </svg>
  );
}

export function HistoryBackIcon({ size = 18, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-history-back ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M7 5H3m0 0v4M3 5l4.5 4.5a6 6 0 1 1-1.3 6.3" />
    </svg>
  );
}

export function HistoryForwardIcon({ size = 18, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-history-forward ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M13 5h4m0 0v4m0-4l-4.5 4.5a6 6 0 1 0 1.3 6.3" />
    </svg>
  );
}

export function MenuHamburgerIcon({ size = 19, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-menu ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {/* Reader bar band: ink spans y 3.25–16.75 like the other bar icons. */}
      <line x1="3.5" y1="4" x2="16.5" y2="4" />
      <line x1="3.5" y1="10" x2="16.5" y2="10" />
      <line x1="3.5" y1="16" x2="16.5" y2="16" />
    </svg>
  );
}

export function BookmarkIcon({ size = 16, active = false, className = "", ...props }: IconProps & { active?: boolean }) {
  return (
    <svg
      className={`reader-svg-icon icon-bookmark ${active ? "is-active" : ""} ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill={active ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M5.5 3.2A1.7 1.7 0 0 1 7.2 1.5h5.6a1.7 1.7 0 0 1 1.7 1.7v14.6a.6.6 0 0 1-.95.49L10 15.3l-3.55 2.49a.6.6 0 0 1-.95-.49V3.2z" />
    </svg>
  );
}

export function StarIcon({ size = 16, filled = false, className = "", ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg
      className={`reader-svg-icon icon-star ${filled ? "is-filled" : ""} ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M10 2.6l2.24 4.54 5.01.73-3.62 3.53.85 4.99L10 14.03l-4.48 2.36.85-4.99-3.62-3.53 5.01-.73L10 2.6z" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 13, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M6 8l4 4 4-4" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 13, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M7.5 5.5L12 10l-4.5 4.5" />
    </svg>
  );
}

export function LocateIcon({ size = 17, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="10" cy="10" r="5.5" />
      <circle cx="10" cy="10" r="1.25" fill="currentColor" stroke="none" />
      <path d="M10 2v2.5m0 11V18M2 10h2.5m11 0H18" />
    </svg>
  );
}

export function BookOpenIcon({ size = 19, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-toc ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M2.5 4.5A2 2 0 0 1 4.5 2.5H9v14H4.5A2 2 0 0 0 2.5 18.5V4.5zM17.5 4.5A2 2 0 0 0 15.5 2.5H11v14h4.5a2 2 0 0 1 2 2V4.5z" />
    </svg>
  );
}

/**
 * Overview (contents lines + bookmark ribbon) for the reader bar and titlebar.
 * The bar's four marks share one vertical band — ink from y 3.25 to 16.75 of
 * the 20-unit box (stroke included) — so their tops and bottoms line up.
 */
export function ReaderBarContentsIcon({ size = 19, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-toc ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <line x1="3" y1="5.25" x2="9.75" y2="5.25" />
      <line x1="3" y1="10" x2="9.75" y2="10" />
      <line x1="3" y1="14.75" x2="9.75" y2="14.75" />
      <path d="M12.5 4.75a.75.75 0 0 1 .75-.75h3.25a.75.75 0 0 1 .75.75v10.95a.3.3 0 0 1-.48.24L14.88 14.4l-1.9 1.54a.3.3 0 0 1-.48-.24V4.75z" />
    </svg>
  );
}

export function SearchIcon({ size = 19, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-search ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {/* Reader bar band: ink spans y 3.25–16.75 like the other bar icons. */}
      <circle cx="9" cy="9" r="5" />
      <path d="M12.54 12.54L16 16" />
    </svg>
  );
}

export function PencilIcon({ size = 19, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-notes ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M13.5 2.5l3.5 3.5L6.5 16.5H3v-3.5L13.5 2.5z" />
    </svg>
  );
}

export function SparklesIcon({ size = 19, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-ai ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M10 2l1.6 3.8L15.5 7.5l-3.9 1.7L10 13l-1.6-3.8L4.5 7.5l3.9-1.7L10 2zM15 12.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8.8-1.9z" />
    </svg>
  );
}

export function WrenchIcon({ size = 18, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-wrench ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12.5 3.5a4 4 0 0 0-4.7 4.7L3.5 12.5a2 2 0 1 0 2.8 2.8l4.3-4.3a4 4 0 0 0 4.7-4.7l-2.4 2.4-2.8-.4-.4-2.8 2.8-2.7z" />
    </svg>
  );
}

export function PinIcon({ size = 15, pinned = false, className = "", ...props }: IconProps & { pinned?: boolean }) {
  return (
    <svg
      className={`reader-svg-icon icon-pin ${pinned ? "is-pinned" : ""} ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill={pinned ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12 3l5 5-1.8 1.8-1.4-1.4-3.8 3.8.3 3.6-1.6 1.6-1.5-3.1-3.1-1.5 1.6-1.6 3.6.3 3.8-3.8-1.4-1.4L12 3z" />
      <path d="M4 16l2.8-2.8" />
    </svg>
  );
}

export function CloseIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-close ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <line x1="5.5" y1="5.5" x2="14.5" y2="14.5" />
      <line x1="14.5" y1="5.5" x2="5.5" y2="14.5" />
    </svg>
  );
}

/** Shared checkmark for selected menu/select items. */
export function CheckIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-check ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <polyline points="4.5 10.5 8.3 14.3 15.8 6.3" />
    </svg>
  );
}

export function MinusIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <line x1="4.5" y1="10" x2="15.5" y2="10" />
    </svg>
  );
}

export function PlusIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <line x1="10" y1="4.5" x2="10" y2="15.5" />
      <line x1="4.5" y1="10" x2="15.5" y2="10" />
    </svg>
  );
}

export function RotateCcwIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M3 5v4h4" />
      <path d="M3.5 14.5a7 7 0 1 0 1.2-8L3 9" />
    </svg>
  );
}

/** 图片旋转：圆弧箭头 + 小方块，区别于“复原”用的 RotateCcwIcon。 */
function RotateQuarterIcon({ size = 18, className = "", mirrored, ...props }: IconProps & { mirrored: boolean }) {
  return (
    <svg
      className={`reader-svg-icon ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <g transform={mirrored ? "matrix(-1 0 0 1 20 0)" : undefined}>
        <path d="M4 3.5v3.5h3.5" />
        <path d="M4.3 7A6.5 6.5 0 0 1 16.5 9.5" />
        <rect x="7.5" y="10.5" width="7" height="6" rx="1" />
      </g>
    </svg>
  );
}

export function RotateLeftIcon(props: IconProps) {
  return <RotateQuarterIcon {...props} mirrored={false} />;
}

export function RotateRightIcon(props: IconProps) {
  return <RotateQuarterIcon {...props} mirrored />;
}

export function WarningCircleIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-warning ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="10" cy="10" r="7.5" />
      <line x1="10" y1="6.5" x2="10" y2="10.5" />
      <circle cx="10" cy="13.5" r="0.75" fill="currentColor" />
    </svg>
  );
}

/** Shared help/annotation mark (`?` inside a circle), paired with controls/InfoTip. */
export function HelpCircleIcon({ size = 15, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-help ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="10" cy="10" r="7.5" />
      <path d="M8 7.8a2.1 2.1 0 0 1 4.1.7c0 1.3-2.1 1.6-2.1 2.9" />
      <circle cx="10" cy="13.9" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Web search for the selection: a globe, apart from the in-book search magnifier. */
export function GlobeIcon({ size = 20, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-globe ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="10" cy="10" r="7" />
      <path d="M3 10h14" />
      <path d="M10 3c2 2 3 4.4 3 7s-1 5-3 7c-2-2-3-4.4-3-7s1-5 3-7z" />
    </svg>
  );
}

export function ShareIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-share ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M10 12.5V3M6.5 6.5L10 3l3.5 3.5M4.5 10.5v6h11v-6" />
    </svg>
  );
}

export function DownloadIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-download ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M10 3v9.5M6.5 9L10 12.5 13.5 9M4.5 11.5v4.5h11v-4.5" />
    </svg>
  );
}

export function TrashIcon({ size = 14, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-trash ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5l.8 11h7.4l.8-11" />
    </svg>
  );
}

/** Selection menu: a marker pen over a stroke of ink; the ink takes --hl-line when a color class is set. */
export function HighlighterIcon({ size = 20, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-highlighter ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M11.5 2.8l4.2 4.2-6.2 6.2H6.3v-3.2zM9.9 4.4l4.2 4.2" />
      <path d="M4.5 17.2h11" strokeWidth={2.4} style={{ stroke: "var(--hl-line, currentColor)" }} />
    </svg>
  );
}

/** Selection menu: a sheet with a folded corner and two lines of writing. */
export function NoteIcon({ size = 20, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-note ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M4.5 4.5h11V12L12 15.5H4.5zM15.5 12H12v3.5M7.5 8h5M7.5 11H10" />
    </svg>
  );
}

/** Selection menu: two stacked sheets. */
export function CopyIcon({ size = 20, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-copy ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M8.5 7.5h6A1.5 1.5 0 0 1 16 9v6a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 7 15V9a1.5 1.5 0 0 1 1.5-1.5z" />
      <path d="M13 7.5v-2A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7" />
    </svg>
  );
}

/** Selection menu: a sheet behind a small open book, i.e. copy the book's own text. */
export function CopyOriginalIcon({ size = 20, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-copy-original ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12.5 6.6V5.5A1.5 1.5 0 0 0 11 4H5.5A1.5 1.5 0 0 0 4 5.5V11a1.5 1.5 0 0 0 1.5 1.5h.6" />
      <path d="M7.5 9.2c1.4-.7 2.9-.7 4.3 0 1.4-.7 2.9-.7 4.3 0v6.6c-1.4-.7-2.9-.7-4.3 0-1.4-.7-2.9-.7-4.3 0zM11.8 9.2v6.6" />
    </svg>
  );
}

/** Selection menu: extend the current text selection onto the next page (#33). */
export function ExtendPageIcon({ size = 20, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-extend-page ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M11.5 15.5H5.5A1.5 1.5 0 0 1 4 14V6a1.5 1.5 0 0 1 1.5-1.5h6A1.5 1.5 0 0 1 13 6v1" />
      <path d="M6.8 8h3.4M6.8 11h2.4" />
      <path d="M11 11.5h5.5M14 9l2.5 2.5L14 14" />
    </svg>
  );
}

/** Reader TTS entry: minimal headphones glyph. */
export function HeadphonesIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-headphones ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M3.5 12v-1.5a6.5 6.5 0 0 1 13 0V12" />
      <rect x="3" y="11" width="3" height="5" rx="1.2" />
      <rect x="14" y="11" width="3" height="5" rx="1.2" />
    </svg>
  );
}

export function PlayIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-play ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="currentColor"
      stroke="none"
      aria-hidden="true"
      {...props}
    >
      <path d="M6.2 4.6a1 1 0 0 1 1.5-.86l8.2 4.9a1 1 0 0 1 0 1.72l-8.2 4.9a1 1 0 0 1-1.5-.86z" />
    </svg>
  );
}

export function PauseIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-pause ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="currentColor"
      stroke="none"
      aria-hidden="true"
      {...props}
    >
      <rect x="5.5" y="4.5" width="3.2" height="11" rx="1" />
      <rect x="11.3" y="4.5" width="3.2" height="11" rx="1" />
    </svg>
  );
}

export function SkipPrevIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-skip-prev ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M5 5v10" />
      <path d="M14.5 5.5 8.5 10l6 4.5z" fill="currentColor" />
    </svg>
  );
}

export function SkipNextIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-skip-next ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M15 5v10" />
      <path d="M5.5 5.5 11.5 10l-6 4.5z" fill="currentColor" />
    </svg>
  );
}

export function SlidersIcon({ size = 16, className = "", ...props }: IconProps) {
  return (
    <svg
      className={`reader-svg-icon icon-sliders ${className}`.trim()}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />
      <circle cx="7" cy="6" r="1.6" fill="var(--panel-surface, var(--bg))" />
      <circle cx="13" cy="10" r="1.6" fill="var(--panel-surface, var(--bg))" />
      <circle cx="8.5" cy="14" r="1.6" fill="var(--panel-surface, var(--bg))" />
    </svg>
  );
}
