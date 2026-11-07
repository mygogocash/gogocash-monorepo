import { act } from "@testing-library/react";
import { vi } from "vitest";

type Change = { matches: boolean; media: string };
type Listener = (change: Change) => void;

/** A query someone listens to, and the answer it last heard. */
type LiveQuery = { media: string; last: boolean; listeners: Set<Listener> };

let viewportWidth = 1024;
const liveQueries = new Set<LiveQuery>();

/**
 * `(min-width: Npx)` and `(max-width: Npx)` from the width. Any other query
 * (`(prefers-reduced-motion: reduce)`, a colour scheme) answers no match, so
 * a part that asks one never crashes a page test.
 */
function answer(media: string, width: number): boolean {
  const min = /^\(min-width: (\d+)px\)$/.exec(media);
  if (min) return width >= Number(min[1]);
  const max = /^\(max-width: (\d+)px\)$/.exec(media);
  if (max) return width <= Number(max[1]);
  return false;
}

type Viewport = {
  /**
   * Moves the window to a new width and tells each query whose answer
   * changed, as a window resize or a tablet turned on its side does. Call it
   * inside `act`; `setViewportWidth` wraps the same move in `act` for you.
   */
  resize: (width: number) => void;
};

/**
 * Sets the window width a page test sees (#5707 S12). `matchMedia` answers
 * from this width, so a DataTable that opted in with `stacked` draws cards
 * below 768 and the table from 768. `resize` crosses the line with the page
 * still mounted. Pair every call with `vi.unstubAllGlobals()` in `afterEach`.
 */
export function stubViewportWidth(width: number): Viewport {
  viewportWidth = width;
  liveQueries.clear();
  vi.stubGlobal("matchMedia", (media: string) => {
    const live: LiveQuery = {
      media,
      last: answer(media, viewportWidth),
      listeners: new Set(),
    };
    const add = (listener: Listener) => {
      live.last = answer(media, viewportWidth);
      live.listeners.add(listener);
      liveQueries.add(live);
    };
    const remove = (listener: Listener) => {
      live.listeners.delete(listener);
      if (live.listeners.size === 0) liveQueries.delete(live);
    };
    return {
      media,
      get matches() {
        return answer(media, viewportWidth);
      },
      onchange: null,
      addEventListener: (_type: "change", listener: Listener) => add(listener),
      removeEventListener: (_type: "change", listener: Listener) =>
        remove(listener),
      addListener: add,
      removeListener: remove,
      dispatchEvent: () => false,
    };
  });
  return { resize: moveTo };
}

/** Moves the width and tells each query whose answer changed. */
function moveTo(width: number): void {
  viewportWidth = width;
  // A query added while this runs (a remount) starts from the new answer,
  // so it is skipped; one removed is not visited.
  for (const live of liveQueries) {
    const now = answer(live.media, width);
    if (now === live.last) continue;
    live.last = now;
    live.listeners.forEach((listener) =>
      listener({ matches: now, media: live.media }),
    );
  }
}

/**
 * Moves the window to `width` after the page has drawn, as a phone turning
 * does, and tells each query whose answer changed. Needs `stubViewportWidth`
 * first.
 */
export function setViewportWidth(width: number): void {
  act(() => moveTo(width));
}

/** The phone width the width harness measures first. */
export const PHONE_WIDTH = 390;
