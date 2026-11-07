import { vi } from "vitest";

type Viewport = {
  /**
   * Moves the window to a new width and tells every `matchMedia` listener,
   * as a window resize or a tablet turned on its side does. Call it inside
   * `act`.
   */
  resize: (width: number) => void;
};

/**
 * Sets the window width a page test sees (#5707 S12). `matchMedia` answers
 * `(min-width: Npx)` from this width, so a DataTable that opted in with
 * `stacked` draws cards below 768 and the table from 768. `resize` crosses
 * the line with the page still mounted. Pair every call with
 * `vi.unstubAllGlobals()` in `afterEach`.
 */
export function stubViewportWidth(width: number): Viewport {
  let current = width;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (media: string) => {
    const found = /^\(min-width: (\d+)px\)$/.exec(media);
    if (!found) throw new Error(`unexpected media query ${media}`);
    const min = Number(found[1]);
    return {
      media,
      get matches() {
        return current >= min;
      },
      addEventListener: (_type: "change", listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: "change", listener: () => void) => {
        listeners.delete(listener);
      },
    };
  });
  return {
    resize: (next) => {
      current = next;
      for (const listener of Array.from(listeners)) listener();
    },
  };
}

/** The phone width the width harness measures first. */
export const PHONE_WIDTH = 390;
