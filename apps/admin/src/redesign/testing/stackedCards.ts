/**
 * Test helpers for the S12 pages (#5707): put the window at a width, so a page
 * that opted into the kit DataTable's `stacked` mode draws its cards (below
 * 768px) or its table (768px and up), and read a card by its parts.
 *
 * Call `stubPhoneWidth(390)` at the start of a test and `unstubPhoneWidth()`
 * in `afterEach`. The unstub restores `matchMedia` only, so a global another
 * part of the test file stubbed stays stubbed.
 */
import { within } from "@testing-library/react";

/** Unset: no stub in place. `undefined` inside: there was no matchMedia. */
let saved: { descriptor: PropertyDescriptor | undefined } | null = null;

export function stubPhoneWidth(width: number): void {
  if (saved === null) {
    saved = {
      descriptor: Object.getOwnPropertyDescriptor(globalThis, "matchMedia"),
    };
  }
  // happy-dom has no layout, so the table's one media query is answered
  // here; any other query reads "no match".
  const matchMedia = (media: string) => {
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
  };
  Object.defineProperty(globalThis, "matchMedia", {
    value: matchMedia,
    writable: true,
    configurable: true,
    enumerable: true,
  });
}

export function unstubPhoneWidth(): void {
  if (saved === null) return;
  const { descriptor } = saved;
  saved = null;
  if (descriptor) {
    Object.defineProperty(globalThis, "matchMedia", descriptor);
  } else {
    Reflect.deleteProperty(globalThis, "matchMedia");
  }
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
