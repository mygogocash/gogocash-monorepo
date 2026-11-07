/**
 * The admin's own choice for the "Needs you today" panel, kept in this
 * browser: `open`, `closed`, or null when they never chose (#5705, P2-20).
 * Every read and write is guarded, because site data can be blocked and
 * `localStorage` itself then throws.
 */
export type NeedsYouTodayChoice = "open" | "closed";

const NEEDS_YOU_TODAY_KEY = "ggc-admin-needs-you-today";

export function readNeedsYouTodayChoice(): NeedsYouTodayChoice | null {
  try {
    const saved = window.localStorage.getItem(NEEDS_YOU_TODAY_KEY);
    return saved === "open" || saved === "closed" ? saved : null;
  } catch {
    return null;
  }
}

export function saveNeedsYouTodayChoice(choice: NeedsYouTodayChoice): void {
  try {
    window.localStorage.setItem(NEEDS_YOU_TODAY_KEY, choice);
  } catch {
    // Blocked site data: the choice holds for this visit only.
  }
}
