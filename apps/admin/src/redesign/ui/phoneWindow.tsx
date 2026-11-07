import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";

/**
 * Test helpers for a page that opts its DataTable into stacked cards (#5707
 * S12). `usePhoneWindow()` makes the window answer "narrower than 768px" to
 * the kit's own query, so the page draws cards instead of the table.
 */
export function usePhoneWindow(): void {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (media: string) => {
      const found = /^\(min-width: (\d+)px\)$/.exec(media);
      if (!found) throw new Error(`unexpected media query ${media}`);
      return {
        media,
        matches: 390 >= Number(found[1]),
        addEventListener: () => {},
        removeEventListener: () => {},
      };
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
}

/**
 * A part the card shows up front: it is not folded under "More details", so a
 * column left out of the card's chosen parts fails here, not just in review.
 */
export function expectShown(element: HTMLElement): HTMLElement {
  expect(element.closest("details")).toBeNull();
  return element;
}

/**
 * The list `name` is drawn as cards and no table of that name is: each card
 * is a list item with its own heading, and the first card's heading reads
 * `firstTitle`. Returns the list items, so a test can look inside a card.
 */
export function expectCards(
  name: string,
  firstTitle: string | RegExp,
  headingLevel = 3,
): HTMLElement[] {
  expect(screen.queryByRole("table", { name })).toBeNull();
  const list = screen.getByRole("list", { name });
  const items = within(list).getAllByRole("listitem");
  expect(items.length).toBeGreaterThan(0);
  for (const item of items) {
    expect(
      within(item).getAllByRole("heading", { level: headingLevel }),
    ).toHaveLength(1);
  }
  const first = within(items[0]).getByRole("heading", {
    level: headingLevel,
  }).textContent;
  if (typeof firstTitle === "string") expect(first).toBe(firstTitle);
  else expect(first).toMatch(firstTitle);
  return items;
}
