import { fireEvent, screen, within } from "@testing-library/react";

/**
 * The kit Pager in a page test (#5707): find it, pick a "Show" size and read
 * its "Showing 1 to 25 of 80 results" line.
 *
 * A page-size test changes "Show" on page 1, where every list opens: picking a
 * size there only resets the page to the page it is already on, so a memo or
 * query key that misses the size never re-runs (#5812 round 1, H1). Pressing
 * Next first hides that bug.
 */
export function pagerNav(name: string | RegExp = /pages$/): HTMLElement {
  return screen.getByRole("navigation", { name });
}

export async function findPagerNav(
  name: string | RegExp = /pages$/,
): Promise<HTMLElement> {
  return screen.findByRole("navigation", { name });
}

export function chooseShow(nav: HTMLElement, size: number): void {
  fireEvent.change(within(nav).getByLabelText("Show"), {
    target: { value: String(size) },
  });
}

export function pagerRange(nav: HTMLElement): string {
  return within(nav).getByText(/^Showing /).textContent ?? "";
}
