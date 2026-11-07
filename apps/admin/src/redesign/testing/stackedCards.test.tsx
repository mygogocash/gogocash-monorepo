// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import { stubPhoneWidth, unstubPhoneWidth } from "./narrowViewport";
import {
  cardHeadings,
  cardNamed,
  cardParts,
  expectCardParts,
  expectCards,
  expectOnCardFace,
  expectShown,
  moreDetailsColumns,
  stackedCard,
  stubViewport,
} from "./stackedCards";

type Row = { id: string; status: string; a: string; b: string; c: string };

const W = "minmax(0, 1fr)";

const COLUMNS: DataTableColumn<Row>[] = [
  {
    key: "a",
    header: "Alpha",
    width: W,
    cell: (row) => <TextCell>{row.a}</TextCell>,
  },
  {
    key: "status",
    header: "Status",
    width: W,
    cell: (row) => <TextCell>{row.status}</TextCell>,
  },
  {
    key: "b",
    header: "Bravo",
    width: W,
    cell: (row) => <TextCell>{row.b}</TextCell>,
  },
  {
    key: "c",
    header: "Charlie",
    width: W,
    cell: (row) => <TextCell>{row.c}</TextCell>,
  },
  {
    key: "action",
    header: "Action",
    width: W,
    cell: (row) => <button type="button">{`Open ${row.id}`}</button>,
  },
];

const ROWS: Row[] = [
  { id: "r1", status: "Pending", a: "a1", b: "b1", c: "c1" },
  { id: "r2", status: "Paid", a: "a2", b: "b2", c: "c2" },
];

function renderList(stacked: DataTableStacked<Row>) {
  return render(
    <DataTable
      title="Things"
      columns={COLUMNS}
      rows={ROWS}
      rowKey={(row) => row.id}
      stacked={stacked}
    />,
  );
}

afterEach(() => {
  cleanup();
  unstubPhoneWidth();
  vi.unstubAllGlobals();
});

describe("stackedCard: the phone width stub (#5707 S12)", () => {
  it("answers the kit's min-width query from the width, and reads any other query as no match", () => {
    stubPhoneWidth(390);
    expect(window.matchMedia("(min-width: 768px)").matches).toBe(false);
    expect(window.matchMedia("(min-width: 320px)").matches).toBe(true);
    expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(
      false,
    );
    stubPhoneWidth(768);
    expect(window.matchMedia("(min-width: 768px)").matches).toBe(true);
  });

  it("unstub restores matchMedia only: a global the test file stubbed itself stays stubbed", () => {
    const before = window.matchMedia;
    vi.stubGlobal("gogocashOtherStub", "kept");
    stubPhoneWidth(390);
    stubPhoneWidth(1280);
    unstubPhoneWidth();
    expect(window.matchMedia).toBe(before);
    expect((globalThis as Record<string, unknown>).gogocashOtherStub).toBe(
      "kept",
    );
  });

  it("unstub with no stub in place changes nothing", () => {
    const before = window.matchMedia;
    unstubPhoneWidth();
    expect(window.matchMedia).toBe(before);
  });
});

describe("stackedCard: cardParts reads each part from its own slot (#5707 S12)", () => {
  it("reads the heading and its level, the status beside it, the facts in order, More details and the action group", () => {
    stubPhoneWidth(390);
    const { container } = renderList({
      title: (row) => `Thing ${row.id}`,
      status: "status",
      facts: ["b", "a"],
      action: "action",
      headingLevel: 2,
    });
    expect(cardHeadings(container, "Things")).toEqual(["Thing r1", "Thing r2"]);
    const parts = cardParts(cardNamed(container, "Things", "Thing r1"));
    expect(parts.level).toBe(2);
    expect(parts.status?.textContent).toBe("Pending");
    expect(parts.facts).toEqual(["Bravo", "Alpha"]);
    expect(parts.fact("Bravo").textContent).toBe("b1");
    expect(parts.more).toEqual(["Charlie"]);
    expect(parts.actions?.textContent).toBe("Open r1");
    expect(parts.action("Open r1").tagName).toBe("BUTTON");
  });

  it("a part the card does not name is not found in its slot, though its words are still in the card under More details", () => {
    stubPhoneWidth(390);
    const { container } = renderList({
      title: (row) => `Thing ${row.id}`,
      facts: ["a", "b"],
    });
    const card = cardNamed(container, "Things", "Thing r1");
    const parts = cardParts(card);
    expect(parts.level).toBe(3);
    expect(parts.status).toBeNull();
    expect(parts.actions).toBeNull();
    expect(parts.more).toEqual(["Status", "Charlie", "Action"]);
    expect(() => parts.fact("Charlie")).toThrow(/no fact "Charlie"/);
    expect(() => parts.action("Open r1")).toThrow(
      'the card "Thing r1" has no "Actions for" group',
    );
    // The trap the helper exists for: the words are still in the card.
    expect(card.textContent).toContain("Pending");
    expect(card.textContent).toContain("Open r1");
  });

  it("action() finds a control only inside the Actions for group, never one under More details", () => {
    stubPhoneWidth(390);
    const { container } = render(
      <DataTable
        title="Things"
        columns={[
          ...COLUMNS,
          {
            key: "edit",
            header: "Edit",
            width: W,
            cell: (row) => <button type="button">{`Edit ${row.id}`}</button>,
          },
        ]}
        rows={ROWS}
        rowKey={(row) => row.id}
        stacked={{
          title: (row) => `Thing ${row.id}`,
          facts: ["a", "b"],
          action: "action",
        }}
      />,
    );
    const parts = cardParts(cardNamed(container, "Things", "Thing r1"));
    expect(parts.action("Open r1").textContent).toBe("Open r1");
    expect(parts.more).toContain("Edit");
    expect(() => parts.action("Edit r1")).toThrow();
  });

  it("cardNamed throws for a heading no card has", () => {
    stubPhoneWidth(390);
    const { container } = renderList({
      title: (row) => `Thing ${row.id}`,
      facts: ["a", "b"],
    });
    expect(() => cardNamed(container, "Things", "Thing r9")).toThrow(
      'no card headed "Thing r9"',
    );
  });
});

describe("stackedCards: the merged set pins where each part sits (#5707 S12)", () => {
  const STACKED: DataTableStacked<Row> = {
    title: (row) => `Thing ${row.id}`,
    status: "status",
    facts: ["a", "b"],
    action: "action",
  };

  it("expectCardParts passes for the parts as drawn, with the status, facts, folded labels and action", () => {
    stubPhoneWidth(390);
    renderList(STACKED);
    const items = expectCards("Things", "Thing r1");
    expect(items).toHaveLength(2);
    expectCardParts(items[0], {
      status: "Pending",
      facts: ["Alpha", "Bravo"],
      folded: ["Charlie"],
      action: "Open r1",
    });
  });

  it("expectCardParts fails for a swapped fact, a wrong status, a wrong folded list and an action that is not there", () => {
    stubPhoneWidth(390);
    renderList(STACKED);
    const [card] = expectCards("Things", "Thing r1");
    expect(() =>
      expectCardParts(card, { facts: ["Bravo", "Alpha"] }),
    ).toThrow();
    expect(() => expectCardParts(card, { status: "Paid" })).toThrow();
    expect(() => expectCardParts(card, { folded: [] })).toThrow();
    expect(() => expectCardParts(card, { action: "Open r2" })).toThrow();
  });

  it("expectCardParts fails for a status or an action folded under More details, though the words are still in the card", () => {
    stubPhoneWidth(390);
    renderList({ title: STACKED.title, facts: ["a", "b"] });
    const [card] = expectCards("Things", "Thing r1");
    expect(card.textContent).toContain("Pending");
    expect(() => expectCardParts(card, { status: "Pending" })).toThrow();
    expect(() => expectCardParts(card, { action: "Open r1" })).toThrow();
    expect(() =>
      expectCardParts(card, { folded: ["Status", "Charlie", "Action"] }),
    ).not.toThrow();
  });

  it("expectCardParts fails for an action group drawn under More details", () => {
    stubPhoneWidth(390);
    render(
      <DataTable
        title="Things"
        columns={[
          ...COLUMNS.filter((column) => column.key !== "action"),
          {
            key: "folded",
            header: "Folded",
            width: W,
            cell: (row) => (
              <div role="group" aria-label={`Actions for Thing ${row.id}`}>
                <button type="button">{`Open ${row.id}`}</button>
              </div>
            ),
          },
        ]}
        rows={ROWS}
        rowKey={(row) => row.id}
        stacked={{ title: STACKED.title, facts: ["a", "b"] }}
      />,
    );
    const [card] = expectCards("Things", "Thing r1");
    expect(card.querySelector("details [role=group]")).not.toBeNull();
    expect(() => expectCardParts(card, { action: "Open r1" })).toThrow();
  });

  it("expectCards fails for a heading at the wrong level and for a first title that is not the first card's", () => {
    stubPhoneWidth(390);
    renderList(STACKED);
    expect(() => expectCards("Things", "Thing r1", 2)).toThrow();
    expect(() => expectCards("Things", "Thing r2")).toThrow();
    expect(expectCards("Things", "Thing r1")).toHaveLength(2);
  });

  it("expectCards passes when the kit numbers repeated titles, so two cards stay apart", () => {
    stubPhoneWidth(390);
    renderList({ ...STACKED, title: () => "Same" });
    // The kit draws "Same (1)" and "Same (2)", never two "Same" cards.
    expect(() => expectCards("Things", "Same")).toThrow();
    expect(expectCards("Things", "Same (1)")).toHaveLength(2);
  });

  it("expectCards fails for two cards with one heading, which no card list may draw (#5789 review r1, L2)", () => {
    // The kit cannot draw this; a page that builds its own list could.
    render(
      <>
        <h2>Things</h2>
        <ul aria-label="Things">
          <li>
            <div>
              <h3>Same</h3>
            </div>
          </li>
          <li>
            <div>
              <h3>Same</h3>
            </div>
          </li>
        </ul>
      </>,
    );
    expect(() => expectCards("Things", "Same")).toThrow(
      /card headings shared by two rows/,
    );
  });

  it("expectCards fails when a table of that name is drawn beside the cards (#5789 review r1, L2)", () => {
    stubPhoneWidth(390);
    render(
      <>
        <DataTable
          title="Things"
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(row) => row.id}
          stacked={STACKED}
        />
        {/* Not opted in, so it stays a table at any width. */}
        <DataTable
          title="Things"
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(row) => row.id}
        />
      </>,
    );
    expect(screen.getAllByRole("list", { name: "Things" })).toHaveLength(1);
    expect(screen.getByRole("table", { name: "Things" })).toBeTruthy();
    expect(() => expectCards("Things", "Thing r1")).toThrow();
  });

  it("expectCardParts reads the status words from the status slot only, never from under More details (#5789 review r1, L2)", () => {
    stubPhoneWidth(390);
    renderList(STACKED);
    const [card] = expectCards("Things", "Thing r1");
    // "c1" is in the card, under More details (Charlie), but the status slot
    // shows "Pending": a page whose status slot draws the wrong pill fails.
    expect(card.querySelector("details")?.textContent).toContain("c1");
    expect(() => expectCardParts(card, { status: "c1" })).toThrow();
    expect(() => expectCardParts(card, { status: "Pending" })).not.toThrow();
  });

  it("expectCardParts pins the folded labels' order and content, not only whether More details is there (#5789 review r1, L2)", () => {
    stubPhoneWidth(390);
    renderList({ title: STACKED.title, facts: ["a", "b"], action: "action" });
    const [card] = expectCards("Things", "Thing r1");
    expect(() =>
      expectCardParts(card, { folded: ["Status", "Charlie"] }),
    ).not.toThrow();
    expect(() =>
      expectCardParts(card, { folded: ["Charlie", "Status"] }),
    ).toThrow();
    expect(() => expectCardParts(card, { folded: ["Status"] })).toThrow();
    expect(() =>
      expectCardParts(card, { folded: ["Status", "Charlie", "Action"] }),
    ).toThrow();
  });

  it("expectOnCardFace and moreDetailsColumns tell the face from More details", () => {
    stubPhoneWidth(390);
    renderList(STACKED);
    const [card] = expectCards("Things", "Thing r1");
    expectOnCardFace(card, {
      a: "a1",
      b: /b1/,
      status: "Pending",
      action: true,
    });
    expect(() => expectOnCardFace(card, { c: "c1" })).toThrow();
    expect(() => expectOnCardFace(card, { a: "other" })).toThrow();
    expect(moreDetailsColumns(card)).toEqual(["c"]);
  });

  it("expectShown refuses a part inside a closed disclosure", () => {
    stubPhoneWidth(390);
    renderList(STACKED);
    const [card] = expectCards("Things", "Thing r1");
    const folded = card.querySelector<HTMLElement>("details dd");
    expect(() => expectShown(folded as HTMLElement)).toThrow();
    expect(expectShown(cardParts(card).fact("Alpha"))).toBeTruthy();
  });

  it("stackedCard reads the status, actions and facts by column key and refuses a heading that does not nest", () => {
    stubPhoneWidth(390);
    const { container } = render(
      <div>
        <h1>Page</h1>
        <DataTable
          title="Things"
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(row) => row.id}
          stacked={{ ...STACKED, headingLevel: 2 }}
        />
      </div>,
    );
    const list = screen.getByRole("list", { name: "Things" });
    const card = stackedCard(list, "Thing r1");
    expect(card.status().textContent).toBe("Pending");
    expect(card.actions().textContent).toBe("Open r1");
    expect(card.fact("a").textContent).toBe("a1");
    expect(() => card.fact("c")).toThrow(/shows no "c" fact/);
    expect(() => stackedCard(list, "Thing r9")).toThrow();
    expect(container.querySelector("h1")).not.toBeNull();
  });

  it("stackedCard refuses a card heading that skips a level under the list's title", () => {
    stubPhoneWidth(390);
    render(
      <div>
        <h1>Page</h1>
        <DataTable
          title="Things"
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(row) => row.id}
          stacked={{ ...STACKED, headingLevel: 3 }}
        />
      </div>,
    );
    const list = screen.getByRole("list", { name: "Things" });
    expect(() => stackedCard(list, "Thing r1")).toThrow(/is h3 under h1/);
  });

  it("stubViewport answers the 768px query and refuses any other", () => {
    stubViewport(390);
    expect(window.matchMedia("(min-width: 768px)").matches).toBe(false);
    stubViewport(768);
    expect(window.matchMedia("(min-width: 768px)").matches).toBe(true);
    expect(() => window.matchMedia("(min-width: 320px)")).toThrow(
      /unexpected media query/,
    );
  });
});
