import { useMemo, useSyncExternalStore } from "react";

/**
 * Next's app router, as far as a page test needs it for the address (#5707
 * S13). Next (14.1 and later; the admin runs 16) keeps `useSearchParams` and
 * `usePathname` in step with `history.pushState`, `history.replaceState` and
 * Back and Forward. This does the same over happy-dom's history, so a page
 * that keeps its view in the address with the kit's `useAddressView`
 * re-renders on each write as it does in the app. Mock `next/navigation`
 * with it:
 *
 *   vi.mock("next/navigation", async () =>
 *     (await import("../testing/addressHistory")).addressNavigationMock);
 *
 * and set the address a test starts at with `startAt("/withdraw?page=2")`.
 * happy-dom keeps one history per test file, so compare `history.length`
 * before and after, never with a fixed number.
 */

const listeners = new Set<() => void>();
let patched = false;

function notify() {
  for (const listener of listeners) listener();
}

/** Every history write tells the listeners, as Next's patched history does. */
function patchHistory() {
  if (patched) return;
  patched = true;
  const { history } = window;
  const push = history.pushState.bind(history);
  const replace = history.replaceState.bind(history);
  history.pushState = (data, unused, url) => {
    push(data, unused, url);
    notify();
  };
  history.replaceState = (data, unused, url) => {
    replace(data, unused, url);
    notify();
  };
  window.addEventListener("popstate", notify);
}

function subscribe(listener: () => void) {
  patchHistory();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function useLocationPart(part: "search" | "pathname") {
  return useSyncExternalStore(
    subscribe,
    () => window.location[part],
    () => "",
  );
}

/** Points the address at `href` before a render, with no new history entry. */
export function startAt(href: string) {
  patchHistory();
  window.history.replaceState(null, "", href);
}

/** The address as the admin sees it: path and query. */
export function address() {
  return `${window.location.pathname}${window.location.search}`;
}

export const addressNavigationMock = {
  useSearchParams: () => {
    const search = useLocationPart("search");
    return useMemo(() => new URLSearchParams(search), [search]);
  },
  usePathname: () => useLocationPart("pathname"),
  useRouter: () => ({
    push: (href: string) => window.history.pushState(null, "", href),
    replace: (href: string) => window.history.replaceState(null, "", href),
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    refresh: () => {},
    prefetch: () => {},
  }),
};
