/**
 * Top padding for the mobile/tablet home header chrome.
 *
 * The green header sits under a Stack/Tabs config with `headerShown: false`,
 * so it must clear the OS status bar itself. Designed content padding (28 /
 * 42) is applied *below* the safe-area inset so "Hi!" and the action buttons
 * never collide with the clock / battery / Dynamic Island.
 */
export function resolveMobileTabletHomeHeaderPaddingTop(
  insetTop: number,
  options: { isTabletFrame: boolean },
): number {
  const safeTop = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  const contentPadding = options.isTabletFrame ? 42 : 28;
  return safeTop + contentPadding;
}
