import { vi } from "vitest";

/**
 * Sets the window width a page test sees (#5707 S12). `matchMedia` answers
 * `(min-width: Npx)` from this width, so a DataTable that opted in with
 * `stacked` draws cards below 768 and the table from 768. Pair every call
 * with `vi.unstubAllGlobals()` in `afterEach`.
 */
export function stubViewportWidth(width: number): void {
  vi.stubGlobal("matchMedia", (media: string) => {
    const found = /^\(min-width: (\d+)px\)$/.exec(media);
    if (!found) throw new Error(`unexpected media query ${media}`);
    return {
      media,
      matches: width >= Number(found[1]),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  });
}

/** The phone width the width harness measures first. */
export const PHONE_WIDTH = 390;
