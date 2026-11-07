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

/** Unset: no stub in place. `undefined` inside: there was no matchMedia. */
let saved: { descriptor: PropertyDescriptor | undefined } | null = null;

/**
 * The same `(min-width: Npx)` answer, for a test that must not touch any
 * other global (#5707 S12, PR #5762 review round 1, L3): call
 * `stubPhoneWidth(390)` in the test and `unstubPhoneWidth()` in
 * `afterEach`, which restores `matchMedia` only, so a global the test file
 * stubbed itself stays stubbed. Any other query reads "no match".
 */
export function stubPhoneWidth(width: number): void {
  if (saved === null) {
    saved = {
      descriptor: Object.getOwnPropertyDescriptor(globalThis, "matchMedia"),
    };
  }
  // happy-dom has no layout, so the table's one media query is answered
  // here; any other query reads "no match".
  const matchMedia = (media: string) => {
    const found = /^\(min-width: (\d+)px\)$/.exec(media);
    return {
      media,
      matches: found ? width >= Number(found[1]) : false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    };
  };
  Object.defineProperty(globalThis, "matchMedia", {
    value: matchMedia,
    writable: true,
    configurable: true,
    enumerable: true,
  });
}

export function unstubPhoneWidth(): void {
  if (saved === null) return;
  const { descriptor } = saved;
  saved = null;
  if (descriptor) {
    Object.defineProperty(globalThis, "matchMedia", descriptor);
  } else {
    Reflect.deleteProperty(globalThis, "matchMedia");
  }
}
