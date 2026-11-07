import { within } from "@testing-library/react";

const HEADINGS = "h1, h2, h3, h4, h5, h6";

const levelOf = (heading: Element) => Number(heading.tagName.slice(1));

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

/**
 * One stacked card below 768px (#5707 S12), found by its whole heading, with
 * each part where the kit draws it. `textContent` and `getByText` also find a
 * pill or a button inside the closed More details, so a page edit that moved
 * the part there stayed green (PR #5758 review round 1, M1). Reading the part
 * through `status()`, `actions()` or `fact()` goes red instead. The heading
 * must be the whole title and nest one level under the list's title.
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

/* ---------- Reading every card of a list (#5707 S12, PR #5762) ---------- */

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
 * One card read by the slot each part sits in, never by text found anywhere
 * in the card. The kit draws every column the card does not name under the
 * closed More details with the same header, so `within(card).getByText(...)`
 * still passes when a fact, the status or the action drops out of its slot.
 */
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

function labelsOf(dl: Element | undefined): HTMLElement[] {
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
  const factRows = labelsOf(children.find((el) => el.tagName === "DL"));
  const details = children.find((el) => el.tagName === "DETAILS");
  const moreRows = labelsOf(details?.querySelector("dl") ?? undefined);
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
