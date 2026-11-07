// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import { stubPhoneWidth, unstubPhoneWidth } from "./narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "./stackedCard";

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
