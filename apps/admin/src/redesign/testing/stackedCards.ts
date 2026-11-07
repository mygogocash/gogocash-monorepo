import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { PHONE_WIDTH, stubViewportWidth } from "./narrowViewport";

/**
 * Page-test helpers for a DataTable that opts into stacked cards (#5707
 * S12). `usePhoneWindow()` puts every test of the block at the harness's
 * phone width, so the page draws cards instead of the table.
 */
export function usePhoneWindow(): void {
  beforeEach(() => {
    stubViewportWidth(PHONE_WIDTH);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
}

/**
 * A part the card shows up front: it is not folded under "More details".
 * happy-dom's `getByRole` and `getByText` still find what a closed
 * `<details>` holds, so only this tells the two apart.
 */
export function expectShown(element: HTMLElement): HTMLElement {
  expect(element.closest("details")).toBeNull();
  return element;
}

/** The card's heading text, the name its action group and More details use. */
function headingOf(card: HTMLElement): HTMLElement {
  const heading = card.querySelector<HTMLElement>("[data-row-anchor]");
  expect(heading, "the card has a heading").not.toBeNull();
  return heading as HTMLElement;
}

/**
 * The list `name` is drawn as cards and no table of that name is: each card
 * is a list item with one heading at `headingLevel`, no two cards share a
 * heading, and the first card's heading reads `firstTitle`. Returns the list
 * items, so a test can look inside a card.
 */
export function expectCards(
  name: string,
  firstTitle: string | RegExp,
  headingLevel: 2 | 3 | 4 = 3,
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
  const titles = items.map((item) => headingOf(item).textContent ?? "");
  // A heading names the card's action group and More details too: two cards
  // with one name cannot be told apart by heading or landmark.
  expect(
    titles.filter((title, index) => titles.indexOf(title) !== index),
    `${name}: card headings shared by two rows`,
  ).toEqual([]);
  if (typeof firstTitle === "string") expect(titles[0]).toBe(firstTitle);
  else expect(titles[0]).toMatch(firstTitle);
  return items;
}

/** The labels of a card's facts list, skipping a row whose value is empty. */
function factLabels(list: Element | null | undefined): string[] {
  if (!list) return [];
  return Array.from(list.children).flatMap((row) => {
    const value = row.querySelector("dd");
    if (!value || value.childNodes.length === 0) return [];
    return [row.querySelector("dt")?.textContent ?? ""];
  });
}

export type CardParts = {
  /** The status pill's words, in the slot beside the heading. */
  status?: string | RegExp;
  /** The fact labels shown up front, in order. */
  facts?: readonly string[];
  /** The labels under More details, in order; `[]` for no More details. */
  folded?: readonly string[];
  /** The primary action's name, in the card's "Actions for" group. */
  action?: string | RegExp;
};

/**
 * Pins where each part of one card sits (the card standard: heading, status
 * pill, 2 to 4 facts, primary action, every other column under More
 * details). Folding the status or the action under More details, or swapping
 * a fact, fails here even though happy-dom still finds the folded text.
 */
export function expectCardParts(card: HTMLElement, parts: CardParts): void {
  const heading = headingOf(card);
  const title = heading.textContent ?? "";
  if (parts.status !== undefined) {
    const slot = Array.from(heading.parentElement?.children ?? []).find(
      (el) => el !== heading && el.hasAttribute("data-column-key"),
    );
    expect(slot, `${title}: a status pill beside the heading`).toBeTruthy();
    expect(within(slot as HTMLElement).getByText(parts.status)).toBeTruthy();
  }
  if (parts.facts !== undefined) {
    const list = Array.from(card.children).find((el) => el.tagName === "DL");
    expect(factLabels(list), `${title}: the facts up front`).toEqual(
      parts.facts,
    );
  }
  if (parts.folded !== undefined) {
    const more = card.querySelector("details");
    expect(
      factLabels(more?.querySelector("dl")),
      `${title}: the parts under More details`,
    ).toEqual(parts.folded);
    if (parts.folded.length === 0) expect(more).toBeNull();
  }
  if (parts.action !== undefined) {
    const group = within(card).getByRole("group", {
      name: `Actions for ${title}`,
    });
    expectShown(group);
    const found = [
      ...within(group).queryAllByRole("button", { name: parts.action }),
      ...within(group).queryAllByRole("link", { name: parts.action }),
    ];
    expect(found.length, `${title}: the action ${parts.action}`).toBe(1);
  }
}
