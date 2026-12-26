/**
 * SeLis shared UI control library (`src/ui/controls`).
 *
 * Prefer composing from here (and `src/ui/readerIcons.tsx` for vector icons)
 * instead of introducing one-off feature widgets or raw native `<select>`s.
 *
 * Available primitives:
 * - `ActionButton` / `ConfirmDeleteButton` — capsule confirm/delete buttons with universal icons (`actionButton.css`)
 * - `Switch`          — binary on/off toggle (`switch.css`)
 * - `Segmented`       — compact single-select pill track (`controls.css`)
 * - `Select`          — frosted rounded dropdown select with portal + keyboard nav (`select.css`)
 * - `InfoTip`         — compact `?` annotation trigger + popover (`infoTip.css`)
 * - `MarkdownText`    — lightweight, XSS-safe, streaming-friendly Markdown prose (`markdownText.css`)
 * - `SponsorBadge`    — starlight inline pill for sponsor-requested release notes (`sponsorBadge.css`)
 * - `ThemeCards`      — theme swatch picker grid/row (`controls.css`)
 * - `CustomThemeEditor` — custom theme color editor (`customThemeEditor.css`)
 * - `UndoPill`        — floating toast with undo action (`undoPill.css`)
 * - `.ui-btn` / `.ui-chip` / `.ui-text-btn` / `.ui-quiet-btn` — shared button & chip classes (`controls.css`, `quietButton.css`)
 * - `navigateByArrow` — roving arrow-key navigation helper (`arrowNavigation.ts`)
 */
export {
  ActionButton,
  ConfirmDeleteButton,
  type ActionButtonIntent,
  type ActionButtonProps,
  type ActionButtonShape,
  type ActionButtonSize,
  type ActionButtonVariant,
  type ConfirmDeleteButtonProps,
} from "./ActionButton";
export { CustomThemeEditor } from "./CustomThemeEditor";
export { InfoTip, type InfoTipProps } from "./InfoTip";
export { MarkdownText, type MarkdownTextProps } from "./MarkdownText";
export { Segmented, type SegmentedOption } from "./Segmented";
export { Select, type SelectOption, type SelectProps } from "./Select";
export {
  DropdownBackdrop,
  DROPDOWN_CLOSE_MS,
  DROPDOWN_OPEN_MS,
  useDropdownMorph,
  useDropdownPresence,
  type DropdownMorphOptions,
} from "./dropdownMotion";
export { SponsorBadge, type SponsorBadgeProps } from "./SponsorBadge";
export { Switch, type SwitchProps } from "./Switch";
export { ThemeCards } from "./ThemeCards";
export { UndoPill } from "./UndoPill";
export { navigateByArrow } from "./arrowNavigation";
