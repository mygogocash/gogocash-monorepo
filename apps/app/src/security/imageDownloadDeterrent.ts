import { Platform } from "react-native";

/**
 * Image download deterrent — the JS half of the founder request (2026-07-22) to
 * discourage casual image saving. Swallows the right-click "Save image" callout
 * and drag-to-save on every `<img>` / `[data-expoimage]` element app-wide.
 *
 * This used to live as an inline `<script>` in `apps/app/public/index.html`. It
 * was moved into the bundle so the customer web CSP can drop `'unsafe-inline'`
 * from `script-src` (issue #1264): unlike the LINE auth bootstrap, this handler
 * has no pre-hydration ordering constraint, so relocating it removes an inline
 * script outright rather than pinning it with a hash.
 *
 * Deterrent ONLY — screenshots and the network tab still expose the raw asset.
 * Real protection needs CDN hotlink protection / signed URLs on
 * media.gogocash.co. Pairs with the `img`/`[data-expoimage]` CSS reset in
 * `public/index.html`.
 *
 * Returns a teardown function; a strict no-op (never throws) off web.
 */
export function startImageDownloadDeterrent(): () => void {
  const noop = () => {};
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return noop;
  }

  const isImage = (target: EventTarget | null): boolean => {
    const el = target as (Element & { closest?: Element["closest"] }) | null;
    return Boolean(
      el &&
        (el.tagName === "IMG" ||
          (typeof el.closest === "function" &&
            el.closest("[data-expoimage]"))),
    );
  };

  const onContextMenu = (event: Event) => {
    if (isImage(event.target)) event.preventDefault();
  };
  const onDragStart = (event: Event) => {
    if (isImage(event.target)) event.preventDefault();
  };

  // Capture phase so the guard runs before React's delegated listeners, matching
  // the original inline handler's `true` third argument.
  document.addEventListener("contextmenu", onContextMenu, true);
  document.addEventListener("dragstart", onDragStart, true);

  return () => {
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("dragstart", onDragStart, true);
  };
}
