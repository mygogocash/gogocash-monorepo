/**
 * The admin's own choice for the "Needs you today" panel, kept in this
 * browser: `open`, `closed`, or null when they never chose (#5705, P2-20).
 * Every read and write is guarded, because site data can be blocked and
 * `localStorage` itself then throws.
 *
 * The choice belongs to the browser, as the light or dark choice does
 * (`AppearanceToggle`), and it does not expire: that is the reading of the
 * audit's "remember the user's choice" this PR ships (#5798 review round 1,
 * L6). On a shared browser one admin's Hide therefore folds the panel for the
 * next admin, and a Hide stays until Show is pressed. The folded line still
 * shows the task count, so a waiting task is never hidden from view.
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
