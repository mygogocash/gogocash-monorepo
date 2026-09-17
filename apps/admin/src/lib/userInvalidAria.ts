/**
 * Bridge :user-invalid (visual) to aria-invalid (AT).
 * Native :user-invalid does not set ARIA. Sync only after the engine
 * considers the field user-interacted — never on first paint.
 * Chrome Modern Web Guidance: accessible-error-announcement.
 */

export function isUserInvalid(
  element: { matches: (selectors: string) => boolean } | null | undefined,
): boolean {
  if (!element) return false;
  try {
    return element.matches(":user-invalid");
  } catch {
    return false;
  }
}
