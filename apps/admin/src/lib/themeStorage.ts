/**
 * The light or dark choice saved in this browser, or null when nothing is
 * saved or the browser blocks site data.
 *
 * With site data blocked, reading `localStorage` itself throws a SecurityError
 * (Chrome), and some browsers throw on the call instead, so the whole read is
 * guarded (#5705, S5). The inline script in the root layout
 * (`themeInitScript.ts`) guards its own read the same way, because it runs
 * before any module loads.
 */
export function readSavedTheme(): "light" | "dark" | null {
  try {
    const saved = window.localStorage.getItem("theme");
    return saved === "light" || saved === "dark" ? saved : null;
  } catch {
    return null;
  }
}
