// @vitest-environment happy-dom
/**
 * #5707 S11: the kit DataTable's stacked-card mode below 768px. A page opts
 * in with `stacked`; each row then becomes a card (a list item with a
 * heading, its status pill, two to four chosen facts and its primary action),
 * and the table comes back from 768px. One mode is drawn at a time.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatMoney } from "../format";
import Button from "./Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "./DataTable";
import DateTimeCell from "./DateTimeCell";
import MemberCell from "./MemberCell";
import StatusPill from "./StatusPill";

/**
 * A window whose width the test sets. happy-dom's own `matchMedia` cannot
 * stand in: its change listener starts from "no match" whatever the width, so
 * a window that narrows from a desktop never hears the change. This one
 * answers only the table's own query, so a changed breakpoint fails here.
 */
type Listener = () => void;
let viewportWidth = 1024;
const liveQueries = new Set<{
  notify: () => void;
  listenerCount: () => number;
}>();

/** Change listeners still attached to any query the table asked for. */
const listening = () =>
  [...liveQueries].reduce((sum, query) => sum + query.listenerCount(), 0);

function fakeMatchMedia(media: string) {
  // The row kit asks this on every table. It is not the width query the
  // listener leak counts, so it stays out of `liveQueries`.
  if (media === "(prefers-reduced-motion)") {
    return {
      media,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      notify: () => {},
      listenerCount: () => 0,
    };
  }
  const found = /^\(min-width: (\d+)px\)$/.exec(media);
  if (!found || found[1] !== "768") {
    throw new Error(`unexpected media query ${media}`);
  }
  const min = Number(found[1]);
  const listeners = new Set<Listener>();
  let last = viewportWidth >= min;
  const query = {
    media,
    get matches() {
      return viewportWidth >= min;
    },
    addEventListener: (_type: "change", listener: Listener) => {
      last = viewportWidth >= min;
      listeners.add(listener);
    },
    removeEventListener: (_type: "change", listener: Listener) => {
      listeners.delete(listener);
    },
    notify: () => {
      const now = viewportWidth >= min;
      if (now === last) return;
      last = now;
      listeners.forEach((listener) => listener());
    },
    listenerCount: () => listeners.size,
  };
  liveQueries.add(query);
  return query;
}

function setViewport(width: number) {
  act(() => {
    viewportWidth = width;
    liveQueries.forEach((query) => query.notify());
  });
}

beforeEach(() => {
  viewportWidth = 1024;
  vi.stubGlobal("matchMedia", fakeMatchMedia);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  liveQueries.clear();
});

type Claim = {
  id: string;
  filed: Date;
  member: { name: string; id: string };
  brand: string;
  orderId: string;
  amount: number;
  status: "New" | "Submitted";
};

// Local noon, so every zone reads the same day.
const claims: Claim[] = [
  {
    id: "c1",
    filed: new Date(2026, 9, 14, 12, 41),
    member: { name: "somchai.p", id: "66f1c2a9e4b07d3a1c5e8f20" },
    brand: "Shopee TH",
    orderId: "1234567890120001",
    amount: 1290,
    status: "New",
  },
  {
    id: "c2",
    filed: new Date(2026, 9, 13, 12, 2),
    member: { name: "mali.t", id: "66f1c2a9e4b07d3a1c5e8f21" },
    brand: "Lazada TH",
    orderId: "1234567890120002",
    amount: 1150,
    status: "Submitted",
  },
];

function columnsFor(onOpen: (id: string) => void): DataTableColumn<Claim>[] {
  return [
    {
      key: "filed",
      header: "Filed",
      width: "96px",
      cell: (row) => <DateTimeCell value={row.filed} />,
    },
    {
      key: "member",
      header: "Member",
      width: "204px",
      cell: (row) => <MemberCell name={row.member.name} id={row.member.id} />,
    },
    {
      key: "brand",
      header: "Brand and order",
      width: "minmax(0, 1.4fr)",
      cell: (row) => (
        <TextCell
          strong
          id={{ value: row.orderId, copyLabel: `Copy order ID ${row.orderId}` }}
        >
          {row.brand}
        </TextCell>
      ),
    },
    {
      key: "amount",
      header: "Sale amount",
      width: "110px",
      cell: (row) => <TextCell strong>{formatMoney(row.amount)}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(0, 1fr)",
      cell: (row) => <StatusPill status={row.status} />,
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "84px",
      cell: (row) => (
        <Button
          size="sm"
          variant={row.status === "New" ? "primary" : "secondary"}
          aria-label={`${row.status === "New" ? "Review" : "View"} claim for order ${row.orderId}`}
          onClick={() => onOpen(row.id)}
        >
          {row.status === "New" ? "Review" : "View"}
        </Button>
      ),
    },
  ];
}

/** A brand repeats on a queue; the order ID tells two of its claims apart. */
const claimTitle = (row: Claim) => `${row.brand} order ${row.orderId}`;

const stacked: DataTableStacked<Claim> = {
  title: claimTitle,
  status: "status",
  facts: ["filed", "member", "amount"],
  action: "action",
};

type TableProps = Parameters<typeof DataTable<Claim>>[0];

function tableElement(props: Partial<TableProps> = {}, onOpen = vi.fn()) {
  return (
    <DataTable
      title="Claims"
      columns={columnsFor(onOpen)}
      rows={claims}
      rowKey={(row) => row.id}
      {...props}
    />
  );
}

function renderTable(props: Partial<TableProps> = {}, onOpen = vi.fn()) {
  return render(tableElement(props, onOpen));
}

/** The table's columns with one column's cell replaced. */
function withCell(
  key: string,
  cell: DataTableColumn<Claim>["cell"],
): DataTableColumn<Claim>[] {
  return columnsFor(vi.fn()).map((column) =>
    column.key === key ? { ...column, cell } : column,
  );
}

/** Class tokens, so a glued or a missing token fails, not a substring. */
const classes = (el: Element | null | undefined) =>
  (el?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);

/** Card-mode controls, the pager's too, scroll clear of the phone dock. */
const DOCK_CLEAR = "[&_*]:scroll-mb-[calc(var(--admin-dock-height,0px)+1rem)]";

describe("redesign DataTable stacked cards below 768px (#5707 S11)", () => {
  it("given stacked at 390px > then each row is a list item with a heading, in row order, and no table is drawn", () => {
    setViewport(390);
    renderTable({ stacked });
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", { name: "Claims" });
    // Explicit: Safari's VoiceOver drops the list role under list-style none.
    expect(list.getAttribute("role")).toBe("list");
    expect(classes(list)).toEqual(
      expect.arrayContaining(["list-none", "m-0", "p-0"]),
    );
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(
      items.map(
        (item) => within(item).getByRole("heading", { level: 3 }).textContent,
      ),
    ).toEqual([
      "Shopee TH order 1234567890120001",
      "Lazada TH order 1234567890120002",
    ]);
  });

  it("given a card > then it shows the status pill, the chosen facts under their column headers in order, and the row's action", () => {
    setViewport(390);
    renderTable({ stacked });
    const [first] = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(within(first).getByText("New")).toBeTruthy();
    // The card's own facts: the first list, before More details.
    const facts = within(first.querySelector("dl") as HTMLElement);
    expect(facts.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Filed",
      "Member",
      "Sale amount",
    ]);
    const values = facts.getAllByRole("definition");
    expect(within(values[0]).getByText("14/10/2026")).toBeTruthy();
    expect(within(values[0]).getByText("12:41")).toBeTruthy();
    expect(
      within(values[1]).getByRole("button", {
        name: "Copy user ID of somchai.p",
      }),
    ).toBeTruthy();
    expect(within(values[2]).getByText("1,290.00 THB")).toBeTruthy();
    const actions = within(first).getByRole("group", {
      name: "Actions for Shopee TH order 1234567890120001",
    });
    expect(
      within(actions).getByRole("button", {
        name: "Review claim for order 1234567890120001",
      }),
    ).toBeTruthy();
  });

  it("given columns the card does not name > then they sit under a closed More details, in table order, with their own cells", () => {
    setViewport(390);
    renderTable({ stacked });
    const [first] = screen.getAllByRole("listitem");
    const details = first.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    const summary = details?.querySelector("summary");
    expect(summary?.textContent).toBe(
      "More details for Shopee TH order 1234567890120001",
    );
    expect(summary?.className).toContain("min-h-11");
    const more = within(details as HTMLElement);
    expect(more.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Brand and order",
    ]);
    expect(
      more.getByRole("button", { name: "Copy order ID 1234567890120001" }),
    ).toBeTruthy();
  });

  it("given any card > then every column of the table is on it exactly once: same data, same actions", () => {
    setViewport(390);
    renderTable({
      stacked: { title: claimTitle, facts: ["filed", "amount"] },
    });
    for (const item of screen.getAllByRole("listitem")) {
      const keys = Array.from(
        item.querySelectorAll<HTMLElement>("[data-column-key]"),
      ).map((el) => el.dataset.columnKey);
      expect([...keys].sort()).toEqual(
        ["action", "amount", "brand", "filed", "member", "status"].sort(),
      );
    }
  });

  it("given a fact > then its value drops under the label when both do not fit, so a long ID never pushes the card sideways", () => {
    setViewport(390);
    renderTable({ stacked });
    const [first] = screen.getAllByRole("listitem");
    const facts = first.querySelector("dl") as HTMLElement;
    const row = within(facts).getAllByRole("term")[1].parentElement;
    expect(row?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["flex", "flex-wrap", "min-w-0"]),
    );
    const value = within(facts).getAllByRole("definition")[1];
    expect(value.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["grow", "basis-50", "min-w-0"]),
    );
    // The status pill can take half the head at most; the heading wraps.
    const status = first.querySelector('[data-column-key="status"]');
    expect(status?.className).toContain("max-w-[50%]");
    expect(status?.className).not.toContain("shrink-0");
  });

  it("given every column named on the card > then there is no More details", () => {
    setViewport(390);
    renderTable({
      stacked: { ...stacked, facts: ["filed", "member", "brand", "amount"] },
    });
    expect(screen.getAllByRole("listitem")[0].querySelector("details")).toBe(
      null,
    );
  });

  it("given a card's action > then it runs the same handler for the same row as the table's", () => {
    const onOpen = vi.fn();
    setViewport(390);
    renderTable({ stacked }, onOpen);
    fireEvent.click(
      screen.getByRole("button", {
        name: "View claim for order 1234567890120002",
      }),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("c2");
  });

  it("given stacked at 1280px > then only the table is drawn, unchanged", () => {
    setViewport(1280);
    renderTable({ stacked });
    expect(screen.queryByRole("list")).toBeNull();
    const table = screen.getByRole("table", { name: "Claims" });
    expect(table.style.minWidth).toBe("1000px");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    // The dock's scroll margin is the cards' alone; the table keeps main's.
    // (The table's scroll region reads the dock height for its own height.)
    expect(table.closest('[class*="scroll-mb-"]')).toBeNull();
  });

  it("given the 768px line > then 767px draws cards and 768px draws the table", () => {
    setViewport(767);
    renderTable({ stacked });
    expect(screen.getByRole("list", { name: "Claims" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    setViewport(768);
    expect(screen.getByRole("table", { name: "Claims" })).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("given the window narrows and widens > then the mode follows it, one at a time", () => {
    setViewport(1280);
    renderTable({ stacked });
    expect(screen.getByRole("table")).toBeTruthy();
    setViewport(390);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    setViewport(1280);
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("given a table that does not opt in > then at 390px it keeps its minimum width and scrolls sideways", () => {
    setViewport(390);
    renderTable();
    expect(screen.queryByRole("list")).toBeNull();
    const table = screen.getByRole("table", { name: "Claims" });
    expect(table.style.minWidth).toBe("1000px");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
  });

  it("given the server draws the page > then it sends the table, so a phone swaps to cards after hydration", () => {
    const html = renderToString(
      <DataTable
        title="Claims"
        columns={columnsFor(vi.fn())}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    expect(html).toContain('role="table"');
    expect(html).not.toContain('role="list"');
  });

  it("given no matchMedia > then the table is drawn, even on a narrow window", () => {
    setViewport(390);
    vi.stubGlobal("matchMedia", undefined);
    renderTable({ stacked });
    expect(screen.getByRole("table", { name: "Claims" })).toBeTruthy();
  });

  it("given a selected row > then its card is tinted with aria-current; the rest stay on surface", () => {
    setViewport(390);
    renderTable({ stacked, selectedKey: "c2" });
    const [first, second] = screen.getAllByRole("listitem");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(second.className).toContain("bg-ggc-accent-tint");
    expect(first.getAttribute("aria-current")).toBeNull();
    expect(first.className).toContain("bg-ggc-surface");
    expect(first.className).not.toContain("bg-ggc-accent-tint");
    expect(first.className).toContain("hover:bg-ggc-subtle");
    expect(first.className).toContain("transition-ggc duration-ggc-micro");
    expect(second.className).not.toContain("hover:bg-ggc-subtle");
    expect(second.className).toContain("transition-ggc duration-ggc-micro");
  });

  it("given rows just given > then their cards keep the tint without aria-current", () => {
    setViewport(390);
    renderTable({ stacked, isHighlighted: (row) => row.id === "c1" });
    const [first] = screen.getAllByRole("listitem");
    expect(first.className).toContain("bg-ggc-accent-tint");
    expect(first.getAttribute("aria-current")).toBeNull();
  });

  it("given headingLevel 4 > then every card heading is an h4", () => {
    setViewport(390);
    renderTable({ stacked: { ...stacked, headingLevel: 4 } });
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(2);
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
  });

  it("given a card heading > then a script can focus it (tabIndex -1) but Tab never stops on it", () => {
    setViewport(390);
    renderTable({ stacked });
    for (const heading of screen.getAllByRole("heading", { level: 3 })) {
      // happy-dom focuses a heading without one; a browser does not.
      expect(heading.getAttribute("tabindex")).toBe("-1");
      expect(heading.tabIndex).toBe(-1);
      expect(heading.hasAttribute("data-row-anchor")).toBe(true);
    }
  });

  it("given a card with no status or action named > then the heading stands alone and both columns wait under More details", () => {
    setViewport(390);
    renderTable({
      stacked: { title: claimTitle, facts: ["filed", "amount"] },
    });
    const [first] = screen.getAllByRole("listitem");
    const heading = within(first).getByRole("heading");
    expect(heading.parentElement?.children).toHaveLength(1);
    expect(
      within(first).queryByRole("group", { name: /^Actions for/ }),
    ).toBeNull();
    const details = first.querySelector("details") as HTMLElement;
    expect(within(details).getByText("New")).toBeTruthy();
    expect(
      within(details).getByRole("button", {
        name: "Review claim for order 1234567890120001",
      }),
    ).toBeTruthy();
  });

  it("given a key no column has > then it throws at every width, naming the key", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setViewport(1280);
    expect(() =>
      renderTable({
        stacked: { ...stacked, facts: ["filed", "amout"] },
      }),
    ).toThrow(/"amout"/);
    setViewport(390);
    expect(() =>
      renderTable({ stacked: { ...stacked, action: "actions" } }),
    ).toThrow(/"actions"/);
  });

  it("given fewer than 2 or more than 4 facts > then it throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      renderTable({
        stacked: { ...stacked, facts: ["filed"] as never },
      }),
    ).toThrow(/1 facts; a card shows 2 to 4/);
    expect(() =>
      renderTable({
        stacked: {
          title: claimTitle,
          facts: ["filed", "member", "brand", "amount", "status"] as never,
        },
      }),
    ).toThrow(/5 facts; a card shows 2 to 4/);
  });

  it("given a column used twice on the card > then it throws, naming the column", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      renderTable({
        stacked: { ...stacked, facts: ["filed", "status"] },
      }),
    ).toThrow(/"status"/);
  });

  it("given a titleColumn > then that column is left off the card, and no More details only repeats the heading (#5707 S12)", () => {
    setViewport(390);
    renderTable({
      stacked: {
        title: (row) => row.brand,
        titleColumn: "brand",
        status: "status",
        facts: ["filed", "member", "amount"],
        action: "action",
      },
    });
    const [first] = screen.getAllByRole("listitem");
    expect(within(first).getByRole("heading").textContent).toBe("Shopee TH");
    expect(first.querySelector('[data-column-key="brand"]')).toBeNull();
    expect(first.querySelector("details")).toBeNull();
    // The table keeps the column.
    setViewport(1280);
    expect(
      screen.getByRole("columnheader", { name: "Brand and order" }),
    ).toBeTruthy();
  });

  it("given a titleColumn no column has, or one the card also names > then it throws, naming it", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      renderTable({ stacked: { ...stacked, titleColumn: "brnd" } }),
    ).toThrow(/"brnd"/);
    expect(() =>
      renderTable({ stacked: { ...stacked, titleColumn: "status" } }),
    ).toThrow(/"status" is used twice/);
  });

  it("given two rows with one title and a tieBreak > then only those two cards add it, and their action groups and More details differ (#5707 S12)", () => {
    setViewport(390);
    const rows: Claim[] = [
      claims[0],
      { ...claims[0], id: "c3", orderId: "1234567890120003" },
      claims[1],
    ];
    renderTable({
      rows,
      stacked: {
        ...stacked,
        title: (row) => row.brand,
        tieBreak: (row) => `order ${row.orderId}`,
      },
    });
    const names = screen
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(names).toEqual([
      "Shopee TH, order 1234567890120001",
      "Shopee TH, order 1234567890120003",
      "Lazada TH",
    ]);
    expect(
      screen.getByRole("group", {
        name: "Actions for Shopee TH, order 1234567890120003",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("for Shopee TH, order 1234567890120001", {
        exact: false,
      }),
    ).toBeTruthy();
  });

  it("given titles still shared, with no tieBreak or after it > then each of those cards is numbered in list order, so no two cards share a name", () => {
    setViewport(390);
    const rows: Claim[] = [
      claims[0],
      { ...claims[0], id: "c3" },
      claims[1],
      { ...claims[0], id: "c4" },
    ];
    renderTable({ rows, stacked: { ...stacked, title: (row) => row.brand } });
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Shopee TH (1)", "Shopee TH (2)", "Lazada TH", "Shopee TH (3)"]);
    cleanup();
    renderTable({
      rows,
      stacked: {
        ...stacked,
        title: (row) => row.brand,
        // c1, c3 and c4 share one order ID, so the tie-break is shared too.
        tieBreak: (row) => `order ${row.orderId}`,
      },
    });
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "Shopee TH, order 1234567890120001 (1)",
      "Shopee TH, order 1234567890120001 (2)",
      "Lazada TH",
      "Shopee TH, order 1234567890120001 (3)",
    ]);
  });

  it("given unique titles > then no card adds a tieBreak or a number", () => {
    setViewport(390);
    const tieBreak = vi.fn(() => "never");
    renderTable({ stacked: { ...stacked, tieBreak } });
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "Shopee TH order 1234567890120001",
      "Lazada TH order 1234567890120002",
    ]);
    expect(tieBreak).not.toHaveBeenCalled();
  });

  it("given the pager below > then the cards keep it, with the same range and moves, at 44px", () => {
    const onPageChange = vi.fn();
    setViewport(390);
    renderTable({
      stacked,
      pager: { page: 1, pageSize: 10, total: 32, onPageChange },
    });
    const pager = screen.getByRole("navigation", { name: "Claims pages" });
    expect(
      within(pager).getByText("Showing 1 to 10 of 32 results"),
    ).toBeTruthy();
    const next = within(pager).getByRole("button", { name: "Next" });
    fireEvent.click(next);
    expect(onPageChange).toHaveBeenCalledWith(2);
    expect(next.className).toContain("min-h-11");
    expect(within(pager).getByLabelText("Show").className).toContain(
      "min-h-11",
    );
  });

  it("given the pager inside > then the cards keep the board's pager in a frame of its own", () => {
    const onPageChange = vi.fn();
    setViewport(390);
    renderTable({
      stacked,
      pagerPlacement: "inside",
      pager: { page: 2, pageSize: 10, total: 32, onPageChange },
    });
    const pager = screen.getByRole("navigation", { name: "Claims pages" });
    expect(
      within(pager).getByText("Showing 11 to 20 of 32 results"),
    ).toBeTruthy();
    // The board's pager has the page-size choice too (#5707 item 22).
    expect(within(pager).getByLabelText("Show").className).toContain(
      "min-h-11",
    );
    // Its own frame draws the line, so the pager drops the row's top line.
    expect(classes(pager).sort()).toEqual(
      [
        "text-ggc-ink-muted",
        "flex",
        "flex-wrap",
        "items-center",
        "gap-3",
        "px-4",
        "py-3",
      ].sort(),
    );
    expect(classes(pager.parentElement)).toEqual(
      expect.arrayContaining(["border", "border-ggc-line", "overflow-clip"]),
    );
    for (const name of ["Previous", "Next"]) {
      expect(classes(within(pager).getByRole("button", { name }))).toEqual(
        expect.arrayContaining(["min-h-11", "h-9"]),
      );
    }
    fireEvent.click(within(pager).getByRole("button", { name: "Previous" }));
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  it("given the table's pagers > then they keep their 36px controls (D1)", () => {
    setViewport(1280);
    for (const pagerPlacement of ["below", "inside"] as const) {
      const { unmount } = renderTable({
        stacked,
        pagerPlacement,
        pager: { page: 2, pageSize: 10, total: 32, onPageChange: vi.fn() },
      });
      for (const name of ["Previous", "Next"]) {
        const step = screen.getByRole("button", { name });
        expect(classes(step)).toContain("h-9");
        expect(classes(step)).not.toContain("min-h-11");
      }
      unmount();
    }
  });

  it("given a card's actions > then they are 44px touch targets and stay clear of the phone dock when focused", () => {
    setViewport(390);
    renderTable({ stacked });
    const [first] = screen.getAllByRole("listitem");
    const actions = within(first).getByRole("group", {
      name: "Actions for Shopee TH order 1234567890120001",
    });
    expect(classes(actions)).toEqual(
      expect.arrayContaining([
        "[&_button]:min-h-11",
        "[&_a]:min-h-11",
        // An icon-only button (a 32px More) is 44px wide too (#5758 L3).
        "[&_button]:min-w-11",
        "[&_a]:min-w-11",
        // A select too (the Reason type box, #5707 review round 1, L6).
        "[&_select]:min-h-11",
      ]),
    );
    // A pill in the group (Roles' "Built in") is not stretched into a bar.
    expect(classes(actions)).not.toContain("[&>*]:flex-auto");
    const clear = screen
      .getByRole("list", { name: "Claims" })
      .closest<HTMLElement>('[class*="--admin-dock-height"]');
    expect(classes(clear)).toContain(DOCK_CLEAR);
    expect(clear?.contains(actions)).toBe(true);
  });

  it("given a fact that holds a field > then its input, select and textarea are 44px touch targets on the card, and a checkbox is not stretched", () => {
    setViewport(390);
    const fieldCell: DataTableColumn<Claim>["cell"] = (row) => (
      <>
        <input aria-label={`Amount for ${row.orderId}`} className="h-9" />
        <select aria-label={`Currency for ${row.orderId}`} className="h-9">
          <option>THB</option>
        </select>
      </>
    );
    renderTable({ stacked, columns: withCell("amount", fieldCell) });
    const [first] = screen.getAllByRole("listitem");
    const value = within(first)
      .getByRole("textbox", { name: "Amount for 1234567890120001" })
      .closest("dd");
    expect(value).not.toBeNull();
    expect(
      within(value as HTMLElement).getByRole("combobox", {
        name: "Currency for 1234567890120001",
      }),
    ).toBeTruthy();
    expect(classes(value)).toEqual(
      expect.arrayContaining([
        "[&_input:not([type=checkbox]):not([type=radio])]:min-h-11",
        "[&_select]:min-h-11",
        "[&_textarea]:min-h-11",
      ]),
    );
    expect(classes(value)).not.toContain("[&_input]:min-h-11");
  });

  it("given the cards' pager, below or inside > then it scrolls clear of the phone dock like the cards", () => {
    setViewport(390);
    for (const pagerPlacement of ["below", "inside"] as const) {
      const { unmount } = renderTable({
        stacked,
        pagerPlacement,
        pager: { page: 2, pageSize: 10, total: 32, onPageChange: vi.fn() },
      });
      const pager = screen.getByRole("navigation", { name: "Claims pages" });
      const list = screen.getByRole("list", { name: "Claims" });
      const clear = pager.closest<HTMLElement>(
        '[class*="--admin-dock-height"]',
      );
      // One rule on the cards' root covers the list and the pager.
      expect(classes(clear)).toContain(DOCK_CLEAR);
      expect(clear?.contains(list)).toBe(true);
      unmount();
    }
  });

  it("given a viewer who may not act (the action cell draws nothing) > then no card has an empty action group", () => {
    setViewport(390);
    const columns = columnsFor(vi.fn()).map((column) =>
      column.key === "action" ? { ...column, cell: () => null } : column,
    );
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    for (const item of items) {
      // A details element is a group too, so look for the named one.
      expect(
        within(item).queryByRole("group", { name: /^Actions for/ }),
      ).toBeNull();
      expect(item.querySelector('[role="group"]')).toBeNull();
      expect(item.querySelector('[data-column-key="action"]')).toBeNull();
      // The rest of the card is still drawn.
      const facts = item.querySelector("dl") as HTMLElement;
      expect(within(facts).getAllByRole("term")).toHaveLength(3);
    }
  });

  it("given cells that draw nothing (false, a list of nothing, an empty string) > then the card gives them no row, and no More details when none is left", () => {
    setViewport(390);
    const empty: Record<string, ReactNode> = {
      member: false,
      brand: [null, undefined, true],
      action: "",
    };
    const columns = columnsFor(vi.fn()).map((column) =>
      column.key in empty
        ? { ...column, cell: () => empty[column.key] }
        : column,
    );
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        // Member is a fact; brand and action wait under More details.
        stacked={{
          title: claimTitle,
          status: "status",
          facts: ["filed", "member", "amount"],
        }}
      />,
    );
    const [first] = screen.getAllByRole("listitem");
    expect(
      within(first)
        .getAllByRole("term")
        .map((term) => term.textContent),
    ).toEqual(["Filed", "Sale amount"]);
    expect(first.querySelector('[data-column-key="member"]')).toBeNull();
    expect(first.querySelector("details")).toBeNull();
  });

  it("given every fact draws nothing > then the card draws no empty list under its heading", () => {
    setViewport(390);
    const columns = columnsFor(vi.fn()).map((column) =>
      column.key === "filed" || column.key === "amount"
        ? { ...column, cell: () => null }
        : column,
    );
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    const [first] = screen.getAllByRole("listitem");
    const lists = Array.from(first.querySelectorAll("dl"));
    // Member is still a fact; only the two empty ones are gone.
    expect(lists).toHaveLength(2);
    expect(
      within(lists[0])
        .getAllByRole("term")
        .map((term) => term.textContent),
    ).toEqual(["Member"]);
    const memberGone = columnsFor(vi.fn()).map((column) =>
      ["filed", "member", "amount"].includes(column.key)
        ? { ...column, cell: () => null }
        : column,
    );
    cleanup();
    render(
      <DataTable
        title="Claims"
        columns={memberGone}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    const [card] = screen.getAllByRole("listitem");
    // The only list left is the one under More details.
    expect(
      Array.from(card.querySelectorAll("dl")).map((dl) =>
        Boolean(dl.closest("details")),
      ),
    ).toEqual([true]);
  });

  it("given one column under More details draws nothing > then More details keeps only the columns that draw something", () => {
    setViewport(390);
    const columns = columnsFor(vi.fn()).map((column) =>
      column.key === "action" ? { ...column, cell: () => null } : column,
    );
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={{ title: claimTitle, facts: ["filed", "amount"] }}
      />,
    );
    const details = screen
      .getAllByRole("listitem")[0]
      .querySelector("details") as HTMLElement;
    expect(
      within(details)
        .getAllByRole("term")
        .map((term) => term.textContent),
    ).toEqual(["Member", "Brand and order", "Status"]);
  });

  it("given a status cell that draws nothing > then the heading stands alone", () => {
    setViewport(390);
    const columns = columnsFor(vi.fn()).map((column) =>
      column.key === "status" ? { ...column, cell: () => null } : column,
    );
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    const [first] = screen.getAllByRole("listitem");
    expect(
      within(first).getByRole("heading").parentElement?.children,
    ).toHaveLength(1);
  });

  it("given a card > then the card, its heading, its chevron and its action group carry their exact layout tokens", () => {
    setViewport(390);
    renderTable({ stacked });
    const [first] = screen.getAllByRole("listitem");
    expect(classes(first).sort()).toEqual(
      [
        "border-ggc-line",
        "rounded-ggc-xl",
        "flex",
        "min-w-0",
        "flex-col",
        "gap-3",
        "border",
        "p-4",
        "bg-ggc-surface",
        // Colour only, on the micro utility (#5709 M3).
        "transition-ggc",
        "duration-ggc-micro",
        "hover:bg-ggc-subtle",
        // The row fades in. Opacity only, so the layout tokens above stay put.
        "ggc-content-in",
      ].sort(),
    );
    // A long title with no spaces wraps inside the card.
    expect(classes(within(first).getByRole("heading")).sort()).toEqual(
      [
        "text-ggc-body",
        "text-ggc-ink",
        "m-0",
        "min-w-0",
        "font-bold",
        "[overflow-wrap:anywhere]",
        "focus-visible:outline-2",
        "focus-visible:outline-offset-2",
        "focus-visible:outline-ggc-focus",
      ].sort(),
    );
    expect(
      classes(first.querySelector("summary svg")).includes(
        "group-open:rotate-180",
      ),
    ).toBe(true);
    // Each action spans the card's width; an empty group is hidden.
    const actions = within(first).getByRole("group", {
      name: "Actions for Shopee TH order 1234567890120001",
    });
    expect(classes(actions).sort()).toEqual(
      [
        "flex",
        "min-w-0",
        "flex-wrap",
        "items-center",
        "gap-2",
        "[&_a]:min-h-11",
        "[&_a]:min-w-11",
        "[&_button]:min-h-11",
        "[&_button]:min-w-11",
        "[&_select]:min-h-11",
        // Only a button or a link grows; a status pill keeps its size (#5707).
        "[&>button]:flex-auto",
        "[&>a]:flex-auto",
        "empty:hidden",
      ].sort(),
    );
  });

  it("given cell components that draw nothing for a viewer > then the empty action group, status and fact row are hidden, not left as empty parts", () => {
    setViewport(390);
    const Nothing = (): ReactNode => null;
    const columns = columnsFor(vi.fn()).map((column) =>
      ["action", "status", "member"].includes(column.key)
        ? { ...column, cell: () => <Nothing /> }
        : column,
    );
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    for (const item of screen.getAllByRole("listitem")) {
      // The cell function returned an element, so the card cannot know it
      // draws nothing until the browser lays it out: CSS hides the empty part.
      const group = item.querySelector<HTMLElement>(
        '[data-column-key="action"]',
      );
      expect(group?.getAttribute("role")).toBe("group");
      expect(group?.matches(":empty")).toBe(true);
      expect(classes(group)).toContain("empty:hidden");
      const status = item.querySelector<HTMLElement>(
        '[data-column-key="status"]',
      );
      expect(status?.matches(":empty")).toBe(true);
      expect(classes(status)).toContain("empty:hidden");
      const member = item.querySelector<HTMLElement>(
        '[data-column-key="member"]',
      );
      expect(member?.querySelector(":scope > dd")?.matches(":empty")).toBe(
        true,
      );
      expect(classes(member)).toContain("has-[>dd:empty]:hidden");
    }
  });

  it("given reduced motion > then a card may ease its colour and it never moves", () => {
    setViewport(390);
    renderTable({ stacked, selectedKey: "c1" });
    const list = screen.getByRole("list");
    for (const el of [list, ...list.querySelectorAll("*")]) {
      const tokens = String(el.getAttribute("class") ?? "").split(/\s+/);
      for (const token of tokens) {
        expect(token).not.toMatch(/^animate-/);
        expect(token).not.toMatch(
          /transition-(?:all|transform|discrete|width|height)/,
        );
        // The press token's release time falls to micro under reduced
        // motion too (globals.css), so a card still never moves.
        if (token.startsWith("duration-")) {
          expect(["duration-ggc-micro", "duration-ggc-release"]).toContain(
            token,
          );
        }
        if (token.startsWith("transition")) {
          expect(token).toBe("transition-ggc");
        }
      }
    }
  });
});

describe("redesign DataTable stacked cards: focus across a mode change (#5707 S11)", () => {
  it("given focus on a row's action > when the window narrows > then focus moves to the same row's action on its card", () => {
    setViewport(1280);
    renderTable({ stacked });
    screen
      .getByRole("button", { name: "View claim for order 1234567890120002" })
      .focus();
    setViewport(390);
    const active = document.activeElement as HTMLElement;
    expect(active).not.toBe(document.body);
    expect(active.getAttribute("aria-label")).toBe(
      "View claim for order 1234567890120002",
    );
    expect(active.closest("li")).toBe(screen.getAllByRole("listitem")[1]);
  });

  it("given focus in a column the card keeps under More details > when the window narrows > then it opens and focus lands on the same control", () => {
    setViewport(1280);
    renderTable({ stacked });
    screen
      .getByRole("button", { name: "Copy order ID 1234567890120002" })
      .focus();
    setViewport(390);
    const second = screen.getAllByRole("listitem")[1];
    const details = second.querySelector("details");
    expect(details?.open).toBe(true);
    expect(
      screen.getAllByRole("listitem")[0].querySelector("details")?.open,
    ).toBe(false);
    const active = document.activeElement as HTMLElement;
    expect(active.getAttribute("aria-label")).toBe(
      "Copy order ID 1234567890120002",
    );
    expect(details?.contains(active)).toBe(true);
  });

  it("given a row with no control > when focus crosses both ways > then it lands on the row, then on the card heading, never the page", () => {
    // Only text columns: neither the row nor the card has a control.
    const plain = columnsFor(vi.fn()).filter((column) =>
      ["filed", "amount", "status"].includes(column.key),
    );
    setViewport(390);
    render(
      <DataTable
        title="Claims"
        columns={plain}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={{ title: claimTitle, facts: ["filed", "amount"] }}
      />,
    );
    within(screen.getAllByRole("listitem")[1]).getByRole("heading").focus();
    setViewport(1280);
    const row = screen.getAllByRole("row")[2];
    expect(document.activeElement).toBe(row);
    // A browser focuses a row only with a tabindex; it is for this move only.
    expect(row.getAttribute("tabindex")).toBe("-1");
    setViewport(390);
    expect(document.activeElement).toBe(
      within(screen.getAllByRole("listitem")[1]).getByRole("heading"),
    );
  });

  it("given focus on a table row itself, whose card has controls > when the window narrows > then focus lands on the card heading, not its first control", () => {
    setViewport(1280);
    renderTable({ stacked });
    const row = screen.getAllByRole("row")[2];
    row.tabIndex = -1;
    row.focus();
    expect(document.activeElement).toBe(row);
    setViewport(390);
    const second = screen.getAllByRole("listitem")[1];
    expect(document.activeElement).toBe(
      within(second).getByRole("heading", { level: 3 }),
    );
  });

  it("given focus on a part of a cell that is not a control > when the window narrows > then focus lands on the card heading", () => {
    setViewport(1280);
    const columns = columnsFor(vi.fn()).map((column) =>
      column.key === "amount"
        ? {
            ...column,
            cell: (row: Claim) => (
              <span tabIndex={-1} data-testid={`amount-${row.id}`}>
                {formatMoney(row.amount)}
              </span>
            ),
          }
        : column,
    );
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    screen.getByTestId("amount-c2").focus();
    setViewport(390);
    expect(document.activeElement).toBe(
      within(screen.getAllByRole("listitem")[1]).getByRole("heading", {
        level: 3,
      }),
    );
  });

  it("given a table row > then it shows the focus ring a swap's focus needs", () => {
    setViewport(1280);
    renderTable({ stacked });
    for (const row of screen.getAllByRole("row").slice(1)) {
      expect(classes(row)).toEqual(
        expect.arrayContaining([
          "focus-visible:outline-2",
          "focus-visible:-outline-offset-2",
          "focus-visible:outline-ggc-focus",
        ]),
      );
    }
  });

  it("given the row took focus for the swap > when focus leaves it > then a later Tab never stops on the row", () => {
    const plain = columnsFor(vi.fn()).filter((column) =>
      ["filed", "amount", "status"].includes(column.key),
    );
    setViewport(390);
    render(
      <>
        <DataTable
          title="Claims"
          columns={plain}
          rows={claims}
          rowKey={(row) => row.id}
          stacked={{ title: claimTitle, facts: ["filed", "amount"] }}
        />
        <button type="button">After</button>
      </>,
    );
    within(screen.getAllByRole("listitem")[0]).getByRole("heading").focus();
    setViewport(1280);
    const row = screen.getAllByRole("row")[1];
    expect(document.activeElement).toBe(row);
    act(() => {
      screen.getByRole("button", { name: "After" }).focus();
    });
    expect(row.hasAttribute("tabindex")).toBe(false);
  });

  it("given focus on a card heading, whose row has controls > when the window widens > then focus lands on the table row itself, not its first control", () => {
    setViewport(390);
    renderTable({ stacked });
    within(screen.getAllByRole("listitem")[1])
      .getByRole("heading", { level: 3 })
      .focus();
    setViewport(1280);
    const row = screen.getAllByRole("row")[2];
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("tabindex")).toBe("-1");
  });

  it("given focus on a card's More details > when the window widens and narrows again > then focus goes to the row, then the heading, and More details stays closed", () => {
    setViewport(390);
    // Member waits under More details, so the row's first control (its copy
    // button) sits in a column the card keeps closed.
    renderTable({ stacked: { title: claimTitle, facts: ["filed", "amount"] } });
    (
      screen.getAllByRole("listitem")[1].querySelector("summary") as HTMLElement
    ).focus();
    setViewport(1280);
    expect(document.activeElement).toBe(screen.getAllByRole("row")[2]);
    setViewport(390);
    const card = screen.getAllByRole("listitem")[1];
    expect(document.activeElement).toBe(within(card).getByRole("heading"));
    expect(card.querySelector("details")?.open).toBe(false);
  });

  it("given focus on the second of two controls in one cell > when the window narrows and widens > then focus stays on that same control", () => {
    const columns = withCell("action", (row) => (
      <>
        <Button size="sm" variant="primary">{`Approve ${row.id}`}</Button>
        <Button size="sm" variant="secondary">{`Reject ${row.id}`}</Button>
      </>
    ));
    setViewport(1280);
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    screen.getByRole("button", { name: "Reject c2" }).focus();
    setViewport(390);
    const card = screen.getAllByRole("listitem")[1];
    expect(document.activeElement).toBe(
      within(card).getByRole("button", { name: "Reject c2" }),
    );
    setViewport(1280);
    expect(document.activeElement).toBe(
      within(screen.getAllByRole("row")[2]).getByRole("button", {
        name: "Reject c2",
      }),
    );
  });

  it("given focus on a part of a cell that is not a control, beside a button > when the window narrows > then focus lands on the card heading, not on the button the user did not pick", () => {
    const columns = withCell("action", (row) => (
      <>
        <span tabIndex={-1} data-testid={`note-${row.id}`}>
          Waiting
        </span>
        <Button size="sm" variant="primary">{`Approve ${row.id}`}</Button>
      </>
    ));
    setViewport(1280);
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    screen.getByTestId("note-c2").focus();
    setViewport(390);
    expect(document.activeElement).toBe(
      within(screen.getAllByRole("listitem")[1]).getByRole("heading", {
        level: 3,
      }),
    );
  });

  it("given focus on a part of a cell whose only button is disabled > when the window narrows > then focus lands on the card heading, never the disabled button", () => {
    const columns = withCell("action", (row) => (
      <>
        <span tabIndex={-1} data-testid={`locked-${row.id}`}>
          Locked
        </span>
        <Button size="sm" variant="primary" disabled>
          {`Approve ${row.id}`}
        </Button>
      </>
    ));
    setViewport(1280);
    render(
      <DataTable
        title="Claims"
        columns={columns}
        rows={claims}
        rowKey={(row) => row.id}
        stacked={stacked}
      />,
    );
    screen.getByTestId("locked-c2").focus();
    setViewport(390);
    expect(document.activeElement).toBe(
      within(screen.getAllByRole("listitem")[1]).getByRole("heading", {
        level: 3,
      }),
    );
  });

  it("given something else takes focus during the swap > then the table leaves focus there", () => {
    render(
      <>
        <button type="button">Elsewhere</button>
        <DataTable
          title="Claims"
          columns={columnsFor(vi.fn())}
          rows={claims}
          rowKey={(row) => row.id}
          stacked={stacked}
        />
      </>,
    );
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    screen
      .getByRole("button", { name: "View claim for order 1234567890120002" })
      .focus();
    // Heard after the table's own listener, as another part of the page.
    window
      .matchMedia("(min-width: 768px)")
      .addEventListener("change", () => elsewhere.focus());
    setViewport(390);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("given focus outside the table > when the window narrows > then focus stays where it was", () => {
    render(
      <>
        <button type="button">Outside</button>
        <DataTable
          title="Claims"
          columns={columnsFor(vi.fn())}
          rows={claims}
          rowKey={(row) => row.id}
          stacked={stacked}
        />
      </>,
    );
    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    setViewport(390);
    expect(document.activeElement).toBe(outside);
  });

  it("given the table unmounts > then it stops listening to the window", () => {
    setViewport(390);
    const { unmount } = renderTable({ stacked });
    expect(listening()).toBe(1);
    unmount();
    expect(listening()).toBe(0);
  });

  it("given a table that does not opt in > then it never asks the window for its width", () => {
    setViewport(390);
    renderTable();
    setViewport(1280);
    expect(liveQueries.size).toBe(0);
  });
});

/** Page 2 of 4, so Previous, Next and Show can all take focus. */
const PAGE_TWO = { page: 2, pageSize: 10, total: 32 };

function pagerControl(name: "Previous" | "Next" | "Show"): HTMLElement {
  const pager = screen.getByRole("navigation", { name: "Claims pages" });
  return name === "Show"
    ? within(pager).getByLabelText("Show")
    : within(pager).getByRole("button", { name });
}

describe("redesign DataTable stacked cards: focus on the pager across a mode change (#5707 S11)", () => {
  for (const [from, to] of [
    [390, 1280],
    [1280, 390],
  ] as const) {
    for (const name of ["Previous", "Next", "Show"] as const) {
      it(`given focus on ${name} in the pager below at ${from}px > when the window crosses to ${to}px > then that same control keeps focus, in the new mode's size`, () => {
        setViewport(from);
        renderTable({
          stacked,
          pager: {
            ...PAGE_TWO,
            onPageChange: vi.fn(),
            onPageSizeChange: vi.fn(),
          },
        });
        const control = pagerControl(name);
        control.focus();
        setViewport(to);
        // React keeps the pager's node, so a screen reader keeps its place.
        expect(document.activeElement).toBe(control);
        expect(pagerControl(name)).toBe(control);
        expect(classes(control).includes("min-h-11")).toBe(to < 768);
        expect(
          to < 768
            ? screen.getByRole("list", { name: "Claims" })
            : screen.getByRole("table", { name: "Claims" }),
        ).toBeTruthy();
      });
    }
    for (const name of ["Previous", "Next"] as const) {
      it(`given focus on ${name} in the pager inside at ${from}px > when the window crosses to ${to}px > then focus lands on ${name} in the other mode's pager`, () => {
        setViewport(from);
        renderTable({
          stacked,
          pagerPlacement: "inside",
          pager: { ...PAGE_TWO, onPageChange: vi.fn() },
        });
        pagerControl(name).focus();
        setViewport(to);
        const active = document.activeElement as HTMLElement;
        expect(active).not.toBe(document.body);
        expect(active).toBe(pagerControl(name));
        expect(classes(active).includes("min-h-11")).toBe(to < 768);
        // Table mode: the pager is the frame's last row, under the table.
        expect(
          active
            .closest("nav")
            ?.parentElement?.querySelector('[role="table"]') !== null,
        ).toBe(to >= 768);
      });
    }
  }

  it("given focus on a pager step the same update disables > when the window crosses > then focus lands on the step still enabled", () => {
    setViewport(390);
    const pager = { ...PAGE_TWO, onPageChange: vi.fn() };
    const { rerender } = render(
      tableElement({ stacked, pagerPlacement: "inside", pager }),
    );
    pagerControl("Next").focus();
    act(() => {
      viewportWidth = 1280;
      liveQueries.forEach((query) => query.notify());
      // The last page arrives in the same commit, so Next is now disabled.
      rerender(
        tableElement({
          stacked,
          pagerPlacement: "inside",
          pager: { ...pager, page: 4 },
        }),
      );
    });
    expect(screen.getByRole("table", { name: "Claims" })).toBeTruthy();
    expect((pagerControl("Next") as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(pagerControl("Previous"));
  });
});
