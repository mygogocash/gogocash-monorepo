/** Phones: under Tailwind's `sm` (640px), where the top bar is one row and the account menu is a bottom sheet (#5707). */
export const PHONE_QUERY = "(max-width: 639px)";

/**
 * Whether the window is under 640px, read when it is needed so the first
 * paint never depends on the window. Without `matchMedia` (no window, an old
 * browser) it answers `fallback`: each caller names the answer that is safe
 * for it, since the top bar and the account menu need opposite ones (#5707
 * review round 1 L6).
 */
export function isPhoneWindow(fallback: boolean): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return fallback;
  }
  return window.matchMedia(PHONE_QUERY).matches;
}
