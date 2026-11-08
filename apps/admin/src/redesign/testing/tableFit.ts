import { expect } from "vitest";

/**
 * The content frame at a 1280px window (#5707 UX review, P1-1): 1280 minus
 * the 64px rail, the section menu and the page's sides. A table whose least
 * width fits it draws every column at 1280 without scrolling sideways.
 */
const FRAME_AT_1280 = 908;

/** A kit DataTable's least width below 1440px, from its inline style. */
function tableLeastWidth(table: HTMLElement): number {
  return Number.parseFloat(table.style.minWidth);
}

function headerCells(table: HTMLElement): HTMLElement[] {
  return Array.from(
    table.querySelectorAll<HTMLElement>('[role="columnheader"]'),
  );
}

/** The header cell whose text (visible or for screen readers) is `name`. */
function headerNamed(table: HTMLElement, name: string): HTMLElement {
  const found = headerCells(table).find(
    (th) => (th.textContent ?? "").trim() === name,
  );
  if (!found) throw new Error(`No "${name}" column in the table`);
  return found;
}

/**
 * Pins a page's table to the UX review's fit rules (#5707 P1-1, P2-9): the
 * row's name pinned to the left and its action to the right, every amount a
 * money column, the named columns hidden below 1440px and no others, and,
 * when `fitsAt1280`, a least width the 1280 frame holds.
 */
export function expectTableFit(
  table: HTMLElement,
  spec: {
    pinStart: string;
    pinEnd?: string;
    money?: readonly string[];
    low?: readonly string[];
    fitsAt1280: boolean;
  },
): void {
  const pins = headerCells(table)
    .filter((th) => th.dataset.pin)
    .map((th) => `${th.dataset.pin}:${(th.textContent ?? "").trim()}`);
  // In column order: the name comes before the action on every page.
  expect(pins).toEqual(
    spec.pinEnd
      ? [`start:${spec.pinStart}`, `end:${spec.pinEnd}`]
      : [`start:${spec.pinStart}`],
  );
  for (const name of spec.money ?? []) {
    expect(headerNamed(table, name).className, `${name} is money`).toContain(
      "text-right",
    );
  }
  const low = headerCells(table)
    .filter((th) => th.className.split(/\s+/).includes("max-[1440px]:hidden"))
    .map((th) => (th.textContent ?? "").trim());
  expect(low).toEqual([...(spec.low ?? [])]);
  const least = tableLeastWidth(table);
  expect(Number.isFinite(least)).toBe(true);
  // Never the 1000px a table got before it gave its columns' least sizes.
  expect(least).not.toBe(1000);
  if (spec.fitsAt1280) expect(least).toBeLessThanOrEqual(FRAME_AT_1280);
  else expect(least).toBeGreaterThan(FRAME_AT_1280);
}
