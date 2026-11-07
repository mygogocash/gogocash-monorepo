/**
 * Test helper for the S12 pages (#5707): put the window at a width so a page
 * that opted into the kit DataTable's `stacked` mode draws its cards (below
 * 768px) or its table (768px and up). happy-dom has no layout, so the table's
 * one media query is answered here; any other query reads "no match".
 *
 * Call `stubPhoneWidth(390)` at the start of a test and `unstubPhoneWidth()`
 * in `afterEach`.
 */
import { within } from "@testing-library/react";
import { vi } from "vitest";

export function stubPhoneWidth(width: number): void {
  vi.stubGlobal("matchMedia", (media: string) => {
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
  });
}

export function unstubPhoneWidth(): void {
  vi.unstubAllGlobals();
}

/**
 * The cards of the list named `listName`: the heading of each card, in row
 * order. Throws when the list is missing, which is how a page that did not
 * opt in fails.
 */
export function cardHeadings(
  container: HTMLElement,
  listName: string,
): string[] {
  const list = within(container).getByRole("list", { name: listName });
  return within(list)
    .getAllByRole("listitem")
    .map((item) => within(item).getByRole("heading").textContent ?? "");
}

/** The list item of the card whose heading reads `heading`. */
export function cardNamed(
  container: HTMLElement,
  listName: string,
  heading: string,
): HTMLElement {
  const list = within(container).getByRole("list", { name: listName });
  const found = within(list)
    .getAllByRole("listitem")
    .find((item) => within(item).getByRole("heading").textContent === heading);
  if (!found) throw new Error(`no card headed "${heading}"`);
  return found;
}
