// @vitest-environment happy-dom
/**
 * The kit DataTable's column options from the UX/UI review (#5707, 7 Nov
 * 2026, P1-1 and P2-9): the row's name and action columns pinned while the
 * table scrolls sideways, a `money` column type, low-priority columns that
 * hide below 1440px, a least width taken from the columns instead of a forced
 * one, a sticky header inside the scroll region, and normal word breaking.
 *
 * happy-dom lays nothing out, so the scroller answers with the width the test
 * gives it and the table's own minimum width, as in DataTable.scroll.test.tsx.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Button from "./Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "./DataTable";
import MemberCell from "./MemberCell";

type Claim = {
  id: string;
  member: { name: string; id: string };
  shop: string;
  market: string | null;
  amount: string;
};

const claims: Claim[] = [
  {
    id: "c1",
    member: { name: "Somchai Jaidee", id: "66f1c2a9e4b07d3a1c5e8f20" },
    shop: "Shopee Thailand",
    market: null,
    amount: "1,290.00 THB",
  },
  {
    id: "c2",
    member: { name: "Mali Thongdee", id: "66f1c2a9e4b07d3a1c5e8f21" },
    shop: "AccessTrade Thailand",
    market: "TH",
    amount: "1,150.00 THB",
  },
];

/** Every width gives a px least size: 192 + 120 + 64 + 110 + 96 = 582. */
const columns: DataTableColumn<Claim>[] = [
  {
    key: "member",
    header: "Member",
    width: "minmax(192px, 1.4fr)",
    pin: "start",
    cell: (row) => <MemberCell name={row.member.name} id={row.member.id} />,
  },
  {
    key: "shop",
    header: "Shop",
    width: "minmax(120px, 1fr)",
    cell: (row) => <TextCell strong>{row.shop}</TextCell>,
  },
  {
    key: "market",
    header: "Market",
    width: "64px",
    priority: "low",
    cell: (row) => <span>{row.market ?? "—"}</span>,
  },
  {
    key: "amount",
    header: "Amount",
    width: "110px",
    type: "money",
    cell: (row) => (
      <TextCell strong sub="Cashback">
        {row.amount}
      </TextCell>
    ),
  },
  {
    key: "action",
    header: "Action",
    hideHeader: true,
    width: "96px",
    align: "end",
    pin: "end",
    cell: (row) => (
      <Button size="sm" aria-label={`Review ${row.member.name}`}>
        Review
      </Button>
    ),
  },
];

type TableProps = Parameters<typeof DataTable<Claim>>[0];

function tableElement(props: Partial<TableProps> = {}) {
  return (
    <DataTable
      title="Claims"
      columns={columns}
      rows={claims}
      rowKey={(row) => row.id}
      {...props}
    />
  );
}

function renderTable(props: Partial<TableProps> = {}) {
  return render(tableElement(props));
}

const frame = { width: 1200, height: 0, scrollHeight: 0, pinStart: 0 };

function layOut() {
  const isScroller = (node: Element) =>
    node.firstElementChild?.localName === "table";
  const tableWidth = (node: Element) => {
    const table = node.firstElementChild as HTMLElement;
    return Number.parseFloat(table.style.minWidth) || 0;
  };
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
    function (this: Element) {
      return isScroller(this) ? Math.max(tableWidth(this), frame.width) : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return isScroller(this) ? frame.width : 0;
    },
  );
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    function (this: Element) {
      return isScroller(this) ? frame.scrollHeight : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return isScroller(this) ? frame.height : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      const pin = this.dataset.pin;
      if (this.getAttribute("role") !== "columnheader") return 0;
      return pin === "start" ? frame.pinStart : pin === "end" ? 96 : 0;
    },
  );
}

let resize: () => void = () => {};

beforeEach(() => {
  frame.width = 1200;
  frame.height = 0;
  frame.scrollHeight = 0;
  frame.pinStart = 0;
  resize = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  layOut();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const classes = (el: Element | null | undefined) =>
  (el?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);

const table = () => screen.getByRole("table", { name: "Claims" });
const scroller = () => table().parentElement as HTMLElement;
const headerRow = () => within(table()).getAllByRole("row")[0];
const bodyRows = () => within(table()).getAllByRole("row").slice(1);
const header = (name: string) =>
  within(headerRow())
    .getAllByRole("columnheader")
    .find((th) => th.textContent === name) as HTMLElement;
const cellOf = (row: HTMLElement, key: string) =>
  row.querySelector<HTMLElement>(`[data-column-key="${key}"]`);
const fade = (side: "start" | "end") =>
  scroller().querySelector(`[data-edge-fade="${side}"]`);

function scrollTo(left: number) {
  const el = scroller();
  el.scrollLeft = left;
  fireEvent.scroll(el);
}

describe("redesign DataTable pinned columns (#5707 P1-1)", () => {
  it("given pin start and pin end > then the name column sticks to the left and the action column to the right, header and every row", () => {
    renderTable();
    const start = [
      header("Member"),
      ...bodyRows().map((r) => cellOf(r, "member")),
    ];
    const end = [
      header("Action"),
      ...bodyRows().map((r) => cellOf(r, "action")),
    ];
    for (const el of start) {
      expect(el?.dataset.pin).toBe("start");
      expect(classes(el)).toEqual(
        expect.arrayContaining(["sticky", "left-0", "z-1"]),
      );
      expect(classes(el)).not.toContain("right-0");
    }
    for (const el of end) {
      expect(el?.dataset.pin).toBe("end");
      expect(classes(el)).toEqual(
        expect.arrayContaining(["sticky", "right-0", "z-1"]),
      );
      expect(classes(el)).not.toContain("left-0");
    }
    // A column that is not pinned scrolls with the table.
    for (const key of ["shop", "market", "amount"]) {
      const el = cellOf(bodyRows()[0], key);
      expect(el?.hasAttribute("data-pin")).toBe(false);
      expect(classes(el)).not.toContain("sticky");
    }
  });

  it("given a pinned cell > then it covers what scrolls under it with its own row's ground, in both themes", () => {
    renderTable({ selectedKey: "c2" });
    // The header's subtle ground, the frame's surface, the selected tint:
    // tokens, so the dark values arrive.
    expect(classes(header("Member"))).toContain("bg-ggc-subtle");
    expect(classes(header("Action"))).toContain("bg-ggc-subtle");
    const [first, second] = bodyRows();
    expect(classes(cellOf(first, "member"))).toContain("bg-ggc-surface");
    expect(classes(cellOf(first, "action"))).toContain("bg-ggc-surface");
    expect(classes(cellOf(second, "member"))).toContain("bg-ggc-accent-tint");
    expect(classes(cellOf(second, "action"))).toContain("bg-ggc-accent-tint");
    expect(classes(cellOf(second, "member"))).not.toContain("bg-ggc-surface");
  });

  it("given the first and last columns pinned > then each pinned cell reaches over the row's 16px side and the 12px gap, so nothing peeks past it", () => {
    renderTable();
    const member = cellOf(bodyRows()[0], "member");
    const action = cellOf(bodyRows()[0], "action");
    expect(classes(member)).toEqual(
      expect.arrayContaining(["-ml-4", "pl-4", "-mr-3", "pr-3"]),
    );
    expect(classes(action)).toEqual(
      expect.arrayContaining(["-mr-4", "pr-4", "-ml-3", "pl-3"]),
    );
    expect(classes(header("Member"))).toEqual(
      expect.arrayContaining(["-ml-4", "pl-4", "-mr-3", "pr-3"]),
    );
  });

  it("given a pin in the middle of the row > then it reaches over the gap on both sides only", () => {
    const middle = columns.map((c) =>
      c.key === "member"
        ? { ...c, pin: undefined }
        : c.key === "shop"
          ? { ...c, pin: "start" as const }
          : c,
    );
    renderTable({ columns: middle });
    const shop = cellOf(bodyRows()[0], "shop");
    expect(classes(shop)).toEqual(
      expect.arrayContaining(["-ml-3", "pl-3", "-mr-3", "pr-3"]),
    );
    expect(classes(shop)).not.toContain("-ml-4");
  });

  it("given the table fits > then no divider shadow is drawn", () => {
    renderTable();
    for (const el of [header("Member"), header("Action")]) {
      expect(classes(el).filter((t) => t.startsWith("shadow"))).toEqual([]);
    }
  });

  it("given the table is cut off on the right > then only the action column draws its divider shadow; scrolled right, the name column draws its own", () => {
    frame.width = 400;
    renderTable();
    // At the left end only the right side is cut off.
    expect(classes(header("Action"))).toContain("shadow-ggc-pin-end");
    expect(classes(cellOf(bodyRows()[0], "action"))).toContain(
      "shadow-ggc-pin-end",
    );
    expect(classes(header("Member"))).not.toContain("shadow-ggc-pin-start");
    scrollTo(100);
    expect(classes(header("Member"))).toContain("shadow-ggc-pin-start");
    expect(classes(cellOf(bodyRows()[1], "member"))).toContain(
      "shadow-ggc-pin-start",
    );
    expect(classes(header("Action"))).toContain("shadow-ggc-pin-end");
    // At the right end only the left side is cut off.
    const max = table().style.minWidth
      ? Number.parseFloat(table().style.minWidth) - frame.width
      : 0;
    scrollTo(max);
    expect(classes(header("Action"))).not.toContain("shadow-ggc-pin-end");
    expect(classes(header("Member"))).toContain("shadow-ggc-pin-start");
  });

  it("given a pinned side > then its divider shadow replaces that side's fade; an unpinned side keeps the S9 fade", () => {
    frame.width = 400;
    renderTable();
    scrollTo(100);
    expect(fade("start")).toBeNull();
    expect(fade("end")).toBeNull();
    cleanup();
    const noEnd = columns.map((c) =>
      c.key === "action" ? { ...c, pin: undefined } : c,
    );
    renderTable({ columns: noEnd });
    scrollTo(100);
    expect(fade("start")).toBeNull();
    expect(fade("end")).not.toBeNull();
  });

  it("given pinned columns > then a control the keyboard reaches scrolls clear of them (scroll padding the pinned widths)", () => {
    frame.width = 400;
    frame.pinStart = 220;
    renderTable();
    expect(scroller().style.scrollPaddingLeft).toBe("220px");
    expect(scroller().style.scrollPaddingRight).toBe("96px");
    // A wider window widens a flexible pinned track: read again on resize.
    frame.pinStart = 260;
    act(() => resize());
    expect(scroller().style.scrollPaddingLeft).toBe("260px");
  });

  it("given no pinned column > then the scroller keeps no scroll padding", () => {
    renderTable({
      columns: columns.map((c) => ({ ...c, pin: undefined })),
    });
    expect(scroller().style.scrollPaddingLeft).toBe("");
    expect(scroller().style.scrollPaddingRight).toBe("");
  });

  it("given two columns pinned to one side, or a pinned column of low priority > then it says which page bug it is", () => {
    const silence = vi.spyOn(console, "error").mockImplementation(() => {});
    const twoStarts = columns.map((c) =>
      c.key === "shop" ? { ...c, pin: "start" as const } : c,
    );
    expect(() => renderTable({ columns: twoStarts })).toThrow(
      'DataTable: columns "member" and "shop" are both pinned start',
    );
    const lowPin = columns.map((c) =>
      c.key === "member" ? { ...c, priority: "low" as const } : c,
    );
    expect(() => renderTable({ columns: lowPin })).toThrow(
      'DataTable: column "member" is pinned, so it cannot hide below 1440px',
    );
    silence.mockRestore();
  });
});

describe("redesign DataTable money columns (#5707 P2-9)", () => {
  it("given type money > then its header and cell sit at the right in tabular digits", () => {
    renderTable();
    expect(classes(header("Amount"))).toContain("text-right");
    const cell = cellOf(bodyRows()[0], "amount");
    expect(classes(cell)).toEqual(
      expect.arrayContaining([
        "flex",
        "flex-col",
        "items-end",
        "text-right",
        "tabular-nums",
        // The amount's own lines (a TextCell) line up at the right as well.
        "[&>*]:items-end",
      ]),
    );
    expect(classes(cell)).not.toContain("items-start");
    // Other text columns stay at the left.
    expect(classes(header("Shop"))).toContain("text-left");
    expect(classes(cellOf(bodyRows()[0], "shop"))).toContain("items-start");
  });

  it("given a money column on a phone card > then the card draws it as any other fact (cards unchanged)", () => {
    const stacked: DataTableStacked<Claim> = {
      title: (row) => `Claim by ${row.member.name}`,
      facts: ["shop", "amount"],
      action: "action",
    };
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    renderTable({ stacked });
    const card = screen.getAllByRole("listitem")[0];
    const amount = card.querySelector<HTMLElement>(
      '[data-column-key="amount"] dd',
    );
    const shop = card.querySelector<HTMLElement>('[data-column-key="shop"] dd');
    expect(classes(amount).sort()).toEqual(classes(shop).sort());
  });
});

describe("redesign DataTable low-priority columns (#5707 P1-1)", () => {
  it("given priority low > then its header and cells hide below 1440px", () => {
    renderTable();
    expect(classes(header("Market"))).toContain("max-[1440px]:hidden");
    for (const row of bodyRows()) {
      expect(classes(cellOf(row, "market"))).toContain("max-[1440px]:hidden");
    }
    expect(classes(header("Shop"))).not.toContain("max-[1440px]:hidden");
  });

  it("given priority low > then below 1440px the rows lay out without its track, and from 1440px with it", () => {
    renderTable();
    for (const row of within(table()).getAllByRole("row")) {
      expect(row.style.gridTemplateColumns).toBe(
        "minmax(192px, 1.4fr) minmax(120px, 1fr) 110px 96px",
      );
      expect(row.style.getPropertyValue("--ggc-tracks-wide")).toBe(
        "minmax(192px, 1.4fr) minmax(120px, 1fr) 64px 110px 96px",
      );
      expect(classes(row)).toContain(
        "min-[1440px]:[grid-template-columns:var(--ggc-tracks-wide)]!",
      );
    }
  });

  it("given priority low > then the table's least width leaves it out below 1440px and counts it from 1440px", () => {
    renderTable();
    // 16px sides, three 12px gaps, 192 + 120 + 110 + 96.
    expect(table().style.minWidth).toBe(`${32 + 3 * 12 + 518}px`);
    // …and from 1440px four gaps and the 64px Market as well.
    expect(table().style.getPropertyValue("--ggc-table-min-wide")).toBe(
      `${32 + 4 * 12 + 582}px`,
    );
    expect(classes(table())).toContain(
      "min-[1440px]:min-w-(--ggc-table-min-wide)!",
    );
  });

  it("given no low-priority column > then the rows and the table keep one layout at every width", () => {
    renderTable({
      columns: columns.map((c) => ({ ...c, priority: undefined })),
    });
    const row = headerRow();
    expect(row.style.getPropertyValue("--ggc-tracks-wide")).toBe("");
    expect(classes(row).some((t) => t.startsWith("min-[1440px]"))).toBe(false);
    expect(table().style.getPropertyValue("--ggc-table-min-wide")).toBe("");
    expect(table().style.minWidth).toBe(`${32 + 4 * 12 + 582}px`);
  });

  it("given a low-priority column on a phone card > then the card still holds it under More details (cards unchanged)", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    renderTable({
      stacked: {
        title: (row) => `Claim by ${row.member.name}`,
        facts: ["shop", "amount"],
        action: "action",
      },
    });
    const card = screen.getAllByRole("listitem")[0];
    const more = card.querySelector("details");
    expect(more?.querySelector('[data-column-key="market"]')).not.toBeNull();
    expect(
      classes(more?.querySelector('[data-column-key="market"]')),
    ).not.toContain("max-[1440px]:hidden");
  });
});

describe("redesign DataTable least width (#5707 P1-1)", () => {
  it("given every column gives a px least size and no minWidth > then the table's least width is the columns' own, not a forced 1000", () => {
    renderTable({
      columns: columns.map((c) => ({ ...c, priority: undefined })),
    });
    expect(table().style.minWidth).toBe("662px");
  });

  it("given a column that may shrink to nothing (minmax(0, 1fr)) > then the table keeps the 1000px it always had", () => {
    renderTable({
      columns: columns.map((c) =>
        c.key === "shop" ? { ...c, width: "minmax(0, 1fr)" } : c,
      ),
    });
    expect(table().style.minWidth).toBe("1000px");
    expect(table().style.getPropertyValue("--ggc-table-min-wide")).toBe("");
  });

  it("given a least size of 0px, or a plain fr track > then it is no least size either, and the table keeps 1000px", () => {
    for (const width of ["minmax(0px, 1fr)", "1fr", "minmax(10rem, 1fr)"]) {
      const { unmount } = renderTable({
        columns: columns.map((c) => (c.key === "shop" ? { ...c, width } : c)),
      });
      expect(table().style.minWidth, width).toBe("1000px");
      unmount();
    }
  });

  it("given a page's own minWidth > then it wins at every width", () => {
    renderTable({ minWidth: 960 });
    expect(table().style.minWidth).toBe("960px");
    expect(table().style.getPropertyValue("--ggc-table-min-wide")).toBe("");
  });
});

describe("redesign DataTable sticky header (#5707 P2-9)", () => {
  it("given a long list > then the header sticks to the top of the scroll region, above the pinned cells", () => {
    renderTable();
    const thead = table().querySelector("thead");
    expect(classes(thead)).toEqual(
      expect.arrayContaining(["sticky", "top-0", "z-2"]),
    );
  });

  it("given the scroll region > then it is never taller than the window under the top bar, so the header has room to stick", () => {
    renderTable();
    expect(classes(scroller())).toContain(
      "max-h-[calc(100dvh-var(--admin-header-bottom,0px)-var(--admin-dock-height,0px)-1rem)]",
    );
  });

  it("given rows taller than the region but a table that fits sideways > then the region is a tab stop the keys can scroll, named for it", () => {
    frame.height = 500;
    frame.scrollHeight = 900;
    renderTable();
    const region = screen.getByRole("region", {
      name: "Claims, scrolls up and down",
    });
    expect(region).toBe(scroller());
    expect(region.getAttribute("tabindex")).toBe("0");
  });

  it("given rows taller than the region and a table cut off sideways > then the S9 name and keys stay as they were", () => {
    frame.width = 400;
    frame.height = 500;
    frame.scrollHeight = 900;
    renderTable();
    const region = screen.getByRole("region", {
      name: "Claims, scrolls sideways",
    });
    fireEvent.keyDown(region, { key: "End" });
    expect(region.scrollLeft).toBeGreaterThan(0);
  });

  it("given the fades > then they paint above the sticky header and the pinned cells", () => {
    frame.width = 400;
    renderTable({
      columns: columns.map((c) => ({ ...c, pin: undefined })),
    });
    scrollTo(100);
    expect(classes(fade("start"))).toContain("z-3");
    expect(classes(fade("end"))).toContain("z-3");
  });
});

describe("redesign DataTable word breaking (#5707 P2-9)", () => {
  it("given a long shop name > then TextCell breaks between words, and inside a word only when the word alone is wider than its column", () => {
    renderTable();
    const shop = within(cellOf(bodyRows()[1], "shop") as HTMLElement).getByText(
      "AccessTrade Thailand",
    );
    expect(classes(shop)).toContain("break-words");
    expect(classes(shop)).not.toContain("[overflow-wrap:anywhere]");
    const sub = within(
      cellOf(bodyRows()[0], "amount") as HTMLElement,
    ).getByText("Cashback");
    expect(classes(sub)).toContain("break-words");
    expect(classes(sub)).not.toContain("[overflow-wrap:anywhere]");
  });

  it("given a member name > then MemberCell breaks it between words too", () => {
    renderTable();
    const name = within(
      cellOf(bodyRows()[0], "member") as HTMLElement,
    ).getByText("Somchai Jaidee");
    expect(classes(name)).toContain("break-words");
    expect(classes(name)).not.toContain("[overflow-wrap:anywhere]");
  });
});
