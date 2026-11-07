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
const liveQueries = new Set<{ notify: () => void }>();

function fakeMatchMedia(media: string) {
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

function renderTable(props: Partial<TableProps> = {}, onOpen = vi.fn()) {
  return render(
    <DataTable
      title="Claims"
      columns={columnsFor(onOpen)}
      rows={claims}
      rowKey={(row) => row.id}
      {...props}
    />,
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
    expect(within(pager).queryByLabelText("Show")).toBeNull();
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
        expect.arrayContaining(["min-h-11", "h-8"]),
      );
    }
    fireEvent.click(within(pager).getByRole("button", { name: "Previous" }));
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  it("given the table's pagers > then they keep their 32px controls", () => {
    setViewport(1280);
    for (const pagerPlacement of ["below", "inside"] as const) {
      const { unmount } = renderTable({
        stacked,
        pagerPlacement,
        pager: { page: 2, pageSize: 10, total: 32, onPageChange: vi.fn() },
      });
      for (const name of ["Previous", "Next"]) {
        const step = screen.getByRole("button", { name });
        expect(classes(step)).toContain("h-8");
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
      expect.arrayContaining(["[&_button]:min-h-11", "[&_a]:min-h-11"]),
    );
    const clear = screen
      .getByRole("list", { name: "Claims" })
      .closest<HTMLElement>('[class*="--admin-dock-height"]');
    expect(classes(clear)).toContain(DOCK_CLEAR);
    expect(clear?.contains(actions)).toBe(true);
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

  it("given reduced motion > then the cards carry no transition or animation", () => {
    setViewport(390);
    renderTable({ stacked, selectedKey: "c1" });
    const list = screen.getByRole("list");
    for (const el of [list, ...list.querySelectorAll("*")]) {
      expect(String(el.getAttribute("class") ?? "")).not.toMatch(
        /\b(transition|animate-|duration-)/,
      );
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

  it("given focus on a card heading > when the window widens > then focus lands in the same table row", () => {
    setViewport(1280);
    renderTable({ stacked });
    screen
      .getByRole("button", { name: "Copy order ID 1234567890120002" })
      .focus();
    setViewport(390);
    setViewport(1280);
    const active = document.activeElement as HTMLElement;
    expect(active).not.toBe(document.body);
    expect(active.closest("tr")).toBe(screen.getAllByRole("row")[2]);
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
});
