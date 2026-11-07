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
