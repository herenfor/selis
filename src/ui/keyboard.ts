export function isComposingKey(event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function ownsPageKeys(target: EventTarget | null): boolean {
  return Boolean((target as Element | null)?.closest?.(
    'button, a[href], input, textarea, select, summary, [contenteditable], [tabindex]:not([tabindex="-1"]), [role="button"], [role="dialog"], [role="alertdialog"], [role="menu"], .sidebar-drawer, .footnote-pop',
  ));
}
