import { vi } from "vitest";

/**
 * Pins the window width for a kit DataTable that opted in to stacked cards
 * (#5707): the table asks `(min-width: 768px)` and nothing else. Call it in a
 * test, and `vi.unstubAllGlobals()` in the file's afterEach.
 */
export function stubViewport(width: number): void {
  vi.stubGlobal("matchMedia", (media: string) => {
    const found = /^\(min-width: (\d+)px\)$/.exec(media);
    if (!found || found[1] !== "768") {
      throw new Error(`unexpected media query ${media}`);
    }
    return {
      media,
      matches: width >= Number(found[1]),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
  });
}
