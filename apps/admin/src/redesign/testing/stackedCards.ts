import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { PHONE_WIDTH, stubViewportWidth } from "./narrowViewport";

/**
 * The one set of page-test helpers for a DataTable that opts into stacked
 * cards (#5707 S12). Three sets grew side by side (`stackedCard.ts`,
 * `stackedCards.ts` and `stackedViewport.ts`); this file is all of them, with
 * one reader of a card's parts (`cardParts`) that the others build on.
 *
 * - Putting a test at phone width: `usePhoneWindow`, `stubViewport`.
 * - Finding cards: `expectCards`, `cardHeadings`, `cardNamed`, `stackedCard`.
 * - Reading a card by the slot each part sits in: `cardParts`, `stackedCard`.
 * - Pinning where each part sits: `expectCardParts`, `expectOnCardFace`,
 *   `moreDetailsColumns`, `expectShown`.
 *
 * Every one reads a part through the slot the kit draws it in, never through
 * `textContent` or `getByText`: the kit draws each column a card does not name
 * under its closed More details with the same header, and happy-dom's queries
 * still find what a closed `<details>` holds, so a part that fell out of its
 * slot stayed green (PR #5758 review round 1, M1).
 */

/* ---------- Putting a test at phone width ---------- */

/**
 * `usePhoneWindow()` puts every test of the block at the harness's phone
 * width, so the page draws cards instead of the table.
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
 * Pins the window width for a kit DataTable that opted in to stacked cards:
 * the table asks `(min-width: 768px)` and nothing else. Call it in a test, and
 * `vi.unstubAllGlobals()` in the file's afterEach.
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

/* ---------- Where a part sits ---------- */

/**
 * A part the card shows up front: it is not folded under "More details".
 * happy-dom's `getByRole` and `getByText` still find what a closed
 * `<details>` holds, so only this tells the two apart.
 */
export function expectShown(element: HTMLElement): HTMLElement {
  expect(element.closest("details")).toBeNull();
  return element;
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

/* ---------- Reading one card by the slot each part sits in ---------- */

/** What `cardParts` reads from one card. */
export type CardParts = {
  heading: HTMLElement;
  /** The heading's level: 2, 3 or 4. */
  level: number;
  /** The pill beside the heading; null when the card names no status. */
  status: HTMLElement | null;
  /** The labels of the facts shown on the card, in order. */
  facts: string[];
  /** The value of one fact shown on the card; throws for any other label. */
  fact: (label: string) => HTMLElement;
  /** The labels under the closed More details, in order. */
  more: string[];
  /** The "Actions for <heading>" group; null when the card has no action. */
  actions: HTMLElement | null;
  /**
   * The button or link named `name` inside the "Actions for" group. Throws
   * when the card has no action group or the control is not in it, so an
   * action moved under More details fails.
   */
  action: (name: string | RegExp) => HTMLElement;
};

/** The rows of a facts list, skipping a row whose value is empty. */
function rowsOf(dl: Element | undefined): HTMLElement[] {
  if (!dl) return [];
  return Array.from(dl.children).filter((row): row is HTMLElement => {
    const dd = row.querySelector("dd");
    // A cell component that drew nothing leaves an empty value the kit hides.
    return row instanceof HTMLElement && !!dd && dd.childNodes.length > 0;
  });
}

function labelText(row: HTMLElement): string {
  return row.querySelector("dt")?.textContent ?? "";
}

/**
 * One card (its list item) read by the slot each part sits in: the heading
 * and status in the head row, the facts in the card's own `dl`, the labels
 * under the `details`, and the "Actions for" group among the card's children.
 */
export function cardParts(card: HTMLElement): CardParts {
  const children = Array.from(card.children);
  const head = children[0];
  const heading = head
    ? Array.from(head.children).find((el) => /^H[2-4]$/.test(el.tagName))
    : undefined;
  if (!(heading instanceof HTMLElement)) {
    throw new Error("the card has no heading in its head row");
  }
  const status =
    Array.from(head.children).find(
      (el): el is HTMLElement =>
        el instanceof HTMLElement && el.hasAttribute("data-column-key"),
    ) ?? null;
  const factRows = rowsOf(children.find((el) => el.tagName === "DL"));
  const details = children.find((el) => el.tagName === "DETAILS");
  const moreRows = rowsOf(details?.querySelector("dl") ?? undefined);
  const name = heading.textContent ?? "";
  const actions =
    children.find(
      (el): el is HTMLElement =>
        el instanceof HTMLElement &&
        el.getAttribute("role") === "group" &&
        el.getAttribute("aria-label") === `Actions for ${name}`,
    ) ?? null;
  return {
    heading,
    level: Number(heading.tagName.slice(1)),
    status,
    facts: factRows.map(labelText),
    fact: (label) => {
      const row = factRows.find((r) => labelText(r) === label);
      const value = row?.querySelector("dd");
      if (!(value instanceof HTMLElement)) {
        throw new Error(`no fact "${label}" on the card "${name}"`);
      }
      return value;
    },
    more: moreRows.map(labelText),
    actions,
    action: (control) => {
      if (!actions) {
        throw new Error(`the card "${name}" has no "Actions for" group`);
      }
      return (
        within(actions).queryByRole("button", { name: control }) ??
        within(actions).getByRole("link", { name: control })
      );
    },
  };
}

/* ---------- Finding cards ---------- */

const HEADINGS = "h1, h2, h3, h4, h5, h6";

const levelOf = (heading: Element) => Number(heading.tagName.slice(1));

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
    .map((item) => cardParts(item).heading.textContent ?? "");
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
    .find((item) => cardParts(item).heading.textContent === heading);
  if (!found) throw new Error(`no card headed "${heading}"`);
  return found;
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
  const titles = items.map((item) => cardParts(item).heading.textContent ?? "");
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

/**
 * The heading before the list, in page order, outside it. A card heading
 * sits one level under it, so the outline neither skips a level (h1 then h3)
 * nor puts a card beside the heading it belongs under (an h3 card after an
 * h3 title).
 */
function assertNestsUnderListTitle(list: HTMLElement, heading: HTMLElement) {
  const before = [...document.querySelectorAll<HTMLElement>(HEADINGS)].filter(
    (candidate) =>
      !list.contains(candidate) &&
      Boolean(
        candidate.compareDocumentPosition(list) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
  );
  const title = before.at(-1);
  if (!title) {
    throw new Error(`no heading before the card "${heading.textContent}"`);
  }
  if (levelOf(heading) !== levelOf(title) + 1) {
    throw new Error(
      `card heading "${heading.textContent}" is h${levelOf(heading)} under h${levelOf(title)} "${title.textContent}"`,
    );
  }
}

type StackedCard = {
  /** The card's list item. */
  card: HTMLElement;
  heading: HTMLElement;
  /** The status box beside the heading, never a pill under More details. */
  status: () => HTMLElement;
  /** The card's action group, named for the record. */
  actions: () => HTMLElement;
  /** A fact's value on the card's face, never one under More details. */
  fact: (columnKey: string) => HTMLElement;
};

/**
 * One stacked card below 768px (#5707 S12), found by its whole heading, with
 * each part where the kit draws it, by column key. Reading the part through
 * `status()`, `actions()` or `fact()` goes red when a page edit moves it under
 * More details. The heading must be the whole title and nest one level under
 * the list's title.
 */
export function stackedCard(list: HTMLElement, title: string): StackedCard {
  const heading = within(list).getByRole("heading", { name: title });
  const card = heading.closest("li");
  if (!card || !list.contains(card)) {
    throw new Error(`"${title}" is not a card heading`);
  }
  assertNestsUnderListTitle(list, heading);
  return {
    card,
    heading,
    status: () => {
      const box = heading.parentElement?.querySelector<HTMLElement>(
        ":scope > [data-column-key]",
      );
      if (!box) throw new Error(`card "${title}" draws no status in its head`);
      return box;
    },
    actions: () =>
      within(card).getByRole("group", { name: `Actions for ${title}` }),
    fact: (columnKey) => {
      const value = card.querySelector<HTMLElement>(
        `:scope > dl > [data-column-key="${columnKey}"] > dd`,
      );
      if (!value) {
        throw new Error(`card "${title}" shows no "${columnKey}" fact`);
      }
      return value;
    },
  };
}

/* ---------- Pinning where each part sits ---------- */

/** What `expectCardParts` pins; a part left out is not checked. */
export type ExpectedCardParts = {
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
export function expectCardParts(
  card: HTMLElement,
  expected: ExpectedCardParts,
): void {
  const parts = cardParts(card);
  const title = parts.heading.textContent ?? "";
  if (expected.status !== undefined) {
    expect(
      parts.status,
      `${title}: a status pill beside the heading`,
    ).toBeTruthy();
    expect(
      within(parts.status as HTMLElement).getByText(expected.status),
    ).toBeTruthy();
  }
  if (expected.facts !== undefined) {
    expect(parts.facts, `${title}: the facts up front`).toEqual(expected.facts);
  }
  if (expected.folded !== undefined) {
    expect(parts.more, `${title}: the parts under More details`).toEqual(
      expected.folded,
    );
    if (expected.folded.length === 0) {
      expect(card.querySelector("details")).toBeNull();
    }
  }
  if (expected.action !== undefined) {
    const group = within(card).getByRole("group", {
      name: `Actions for ${title}`,
    });
    expectShown(group);
    const found = [
      ...within(group).queryAllByRole("button", { name: expected.action }),
      ...within(group).queryAllByRole("link", { name: expected.action }),
    ];
    expect(found.length, `${title}: the action ${expected.action}`).toBe(1);
  }
}
