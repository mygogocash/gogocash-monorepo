import { expect, vi } from "vitest";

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

/**
 * Pins a stacked card's face (#5707 review round 1, L1): each named column is
 * drawn on the card itself, never under its closed More details, and shows
 * the given value (`true`: a part with no text, such as a picture). A config
 * that moves a fact off the face fails here, where a plain `getByText` still
 * finds it inside the closed disclosure.
 */
export function expectOnCardFace(
  card: HTMLElement,
  facts: Readonly<Record<string, string | RegExp | true>>,
): void {
  for (const [key, value] of Object.entries(facts)) {
    const cell = card.querySelector<HTMLElement>(`[data-column-key="${key}"]`);
    expect(cell, `column "${key}" is on the card`).not.toBeNull();
    expect(
      cell?.closest("details") ?? null,
      `column "${key}" is on the card's face, not under More details`,
    ).toBeNull();
    if (value === true) continue;
    // A fact row's value is its `dd`, without the header in its `dt`.
    expect(cell?.querySelector(":scope > dd") ?? cell).toHaveTextContent(value);
  }
}

/** The columns under a card's More details, in order (none: no disclosure). */
export function moreDetailsColumns(card: HTMLElement): string[] {
  const details = card.querySelector("details");
  if (!details) return [];
  return Array.from(
    details.querySelectorAll<HTMLElement>("[data-column-key]"),
    (node) => node.dataset.columnKey ?? "",
  );
}
