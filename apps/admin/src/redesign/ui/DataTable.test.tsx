// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatMoney } from "../format";
import Button from "./Button";
import DataTable, { TextCell, type DataTableColumn } from "./DataTable";
import DateTimeCell from "./DateTimeCell";
import MemberCell from "./MemberCell";
import StatusPill from "./StatusPill";

afterEach(() => {
  cleanup();
});

type Claim = {
  id: string;
  filed: Date;
  member: { name: string; id: string };
  brand: string;
  orderId: string;
  note?: string;
  amount: number;
  status: "New" | "Submitted";
};

const claims: Claim[] = [
  {
    id: "c1",
    filed: new Date(2026, 9, 14, 20, 41),
    member: { name: "Somchai Jaidee", id: "66f1c2a9e4b07d3a1c5e8f20" },
    brand: "Shopee TH",
    orderId: "1234567890120001",
    note: "*Shop Now link failed",
    amount: 1290,
    status: "New",
  },
  {
    id: "c2",
    filed: new Date(2026, 9, 14, 18, 2),
    member: { name: "Mali Thongdee", id: "66f1c2a9e4b07d3a1c5e8f21" },
    brand: "Lazada TH",
    orderId: "1234567890120002",
    amount: 1150,
    status: "Submitted",
  },
];

const columns: DataTableColumn<Claim>[] = [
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
        sub="Involve Asia"
        id={{ value: row.orderId, copyLabel: `Copy order ID ${row.orderId}` }}
        foot={row.note}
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
    cell: (row) =>
      row.status === "Submitted" ? (
        <StatusPill status="Submitted" sub="13/10/2026" />
      ) : (
        <StatusPill status="New" />
      ),
  },
  {
    key: "action",
    header: "Action",
    hideHeader: true,
    width: "84px",
    cell: (row) =>
      row.status === "New" ? (
        <Button size="sm">Review</Button>
      ) : (
        <Button size="sm" variant="secondary">
          View
        </Button>
      ),
  },
];

function renderTable(
  props: Partial<Parameters<typeof DataTable<Claim>>[0]> = {},
) {
  return render(
    <DataTable
      title="Claims"
      columns={columns}
      rows={claims}
      rowKey={(row) => row.id}
      {...props}
    />,
  );
}

describe("redesign DataTable", () => {
  it("is a table named by its title, with sentence-case th scope=col headers", () => {
    renderTable();
    const table = screen.getByRole("table", { name: "Claims" });
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.textContent)).toEqual([
      "Filed",
      "Member",
      "Brand and order",
      "Sale amount",
      "Status",
      "Action",
    ]);
    headers.forEach((h) => {
      expect(h.tagName).toBe("TH");
      expect(h.getAttribute("scope")).toBe("col");
    });
    // The action header is for screen readers only.
    expect(headers[5].querySelector(".sr-only")?.textContent).toBe("Action");
  });

  it("lays every row on the column tracks, inside a 1000px minimum that scrolls sideways", () => {
    renderTable();
    const table = screen.getByRole("table");
    expect(table.style.minWidth).toBe("1000px");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.style.gridTemplateColumns).toBe(
        "96px 204px minmax(0, 1.4fr) 110px minmax(0, 1fr) 84px",
      );
    }
  });

  it("renders the date over the time, the member, the order ID, the amount, the pill and one action", () => {
    renderTable();
    const row = screen.getAllByRole("row")[1];
    const cells = within(row).getAllByRole("cell");
    expect(cells).toHaveLength(6);
    expect(within(cells[0]).getByText("14/10/2026")).toBeTruthy();
    expect(within(cells[0]).getByText("20:41")).toBeTruthy();
    expect(
      within(cells[1]).getByRole("button", {
        name: "Copy user ID of Somchai Jaidee",
      }),
    ).toBeTruthy();
    expect(
      within(cells[2]).getByRole("button", {
        name: "Copy order ID 1234567890120001",
      }),
    ).toBeTruthy();
    expect(within(cells[2]).getByText("*Shop Now link failed")).toBeTruthy();
    expect(within(cells[3]).getByText("1,290.00 THB")).toBeTruthy();
    expect(within(cells[4]).getByText("New")).toBeTruthy();
    expect(
      within(cells[5]).getByRole("button", { name: "Review" }),
    ).toBeTruthy();
  });

  it("given a selected row > then accent-tint and aria-current; other rows stay clear", () => {
    renderTable({ selectedKey: "c2" });
    const [, first, second] = screen.getAllByRole("row");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(second.className).toContain("bg-ggc-accent-tint");
    expect(first.getAttribute("aria-current")).toBeNull();
    expect(first.className).toContain("bg-transparent");
    // Colour eases. An ordinary row hovers to subtle. A selected row keeps
    // the tint, and neither row scales (#5709 M3).
    for (const row of [first, second]) {
      expect(row.className).toContain("transition-ggc duration-ggc-micro");
      expect(row.className).toContain("group/row");
      expect(row.className).not.toContain("scale-");
    }
    expect(first.className).toContain("hover:bg-ggc-subtle");
    expect(second.className).not.toContain("hover:bg-ggc-subtle");
    expect(within(first).getAllByRole("cell")[0].className).toContain(
      "transition-ggc duration-ggc-micro",
    );
  });

  it("given rows just given > then they keep the tint without aria-current", () => {
    renderTable({ isHighlighted: (row) => row.id === "c1" });
    const [, first] = screen.getAllByRole("row");
    expect(first.className).toContain("bg-ggc-accent-tint");
    expect(first.getAttribute("aria-current")).toBeNull();
  });

  it("given the list density > then rows are 12px tall-padded and top-aligned, as on the list pages", () => {
    renderTable();
    const [, first] = screen.getAllByRole("row");
    expect(first.className).toContain("py-3");
    expect(first.className).toContain("items-start");
  });

  it("given the compact density > then rows are 10px tall-padded and centred, as on the dashboard tables", () => {
    renderTable({ density: "compact" });
    const [, first] = screen.getAllByRole("row");
    expect(first.className).toContain("py-2.5");
    expect(first.className).toContain("items-center");
  });

  it("given fill > then the frame grows to the height its column gives it and keeps its border", () => {
    renderTable({ fill: true });
    const frame = screen.getByRole("table").parentElement;
    const classes = (el: Element | null | undefined) =>
      (el?.className ?? "").split(/\s+/);
    expect(classes(frame)).toContain("flex-auto");
    expect(classes(frame)).toContain("border");
    expect(classes(frame?.parentElement)).toContain("flex-auto");
    expect(classes(frame?.parentElement)).toContain("gap-2.5");
  });
});

describe("redesign DataTable pager", () => {
  it("given the pager inside the card > then only the columns scroll sideways; the pager stays across the card's visible width", () => {
    renderTable({
      pagerPlacement: "inside",
      pager: { page: 1, pageSize: 10, total: 32, onPageChange: vi.fn() },
    });
    const classes = (el: Element | null | undefined) =>
      (el?.className ?? "").split(/\s+/);
    const scroller = screen.getByRole("table").parentElement;
    const pager = screen.getByRole("navigation", { name: "Claims pages" });
    expect(classes(scroller)).toContain("overflow-x-auto");
    expect(scroller?.contains(pager)).toBe(false);
    // The card keeps its border and corners and holds both, without scrolling.
    const card = scroller?.parentElement;
    expect(card?.contains(pager)).toBe(true);
    expect(classes(card)).toEqual(
      expect.arrayContaining(["border", "overflow-clip"]),
    );
    expect(classes(card)).not.toContain("overflow-x-auto");
  });

  it("given the pager inside the card > then it is the card's last row: a line above, 12px above and below, 16px at the sides, 36px steps (D1)", () => {
    renderTable({
      pagerPlacement: "inside",
      pager: { page: 2, pageSize: 10, total: 32, onPageChange: vi.fn() },
    });
    const classes = (el: Element | null | undefined) =>
      (el?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
    const pager = screen.getByRole("navigation", { name: "Claims pages" });
    // Every token on its own: a glued pair such as "py-3border-ggc-line"
    // drops both the padding and the line colour.
    expect(classes(pager).sort()).toEqual(
      [
        "border-ggc-line",
        "border-t",
        "text-ggc-ink-muted",
        "flex",
        "flex-wrap",
        "items-center",
        "gap-3",
        "px-4",
        "py-3",
      ].sort(),
    );
    for (const name of ["Previous", "Next"]) {
      const step = within(pager).getByRole("button", { name });
      expect(classes(step)).toContain("h-9");
      expect(classes(step)).not.toContain("min-h-11");
    }
  });

  it("shows Show 10, the range, and Page 1 of 4 with the current page marked", () => {
    renderTable({
      pager: { page: 1, pageSize: 10, total: 32, onPageChange: vi.fn() },
    });
    const pager = screen.getByRole("navigation", { name: "Claims pages" });
    expect(
      (within(pager).getByLabelText("Show") as HTMLSelectElement).value,
    ).toBe("10");
    expect(
      within(pager).getByText("Showing 1 to 10 of 32 results"),
    ).toBeTruthy();
    const current = pager.querySelector('[aria-current="page"]');
    expect(current?.textContent).toBe("1");
    expect(current?.parentElement?.textContent).toBe("Page 1 of 4");
  });

  it("disables Previous on the first page and moves with Next", () => {
    const onPageChange = vi.fn();
    renderTable({
      pager: { page: 1, pageSize: 10, total: 32, onPageChange },
    });
    const previous = screen.getByRole("button", { name: "Previous" });
    expect(previous.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it("disables Next on the last page and shows the last range", () => {
    const onPageChange = vi.fn();
    renderTable({
      pager: { page: 4, pageSize: 10, total: 32, onPageChange },
    });
    expect(screen.getByText("Showing 31 to 32 of 32 results")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Next" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(onPageChange).toHaveBeenCalledWith(3);
  });

  it("changes the page size through Show", () => {
    const onPageSizeChange = vi.fn();
    renderTable({
      pager: {
        page: 1,
        pageSize: 10,
        total: 32,
        onPageChange: vi.fn(),
        onPageSizeChange,
      },
    });
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "25" },
    });
    expect(onPageSizeChange).toHaveBeenCalledWith(25);
  });

  it("given no results > then 0 to 0 of 0 and page 1 of 1", () => {
    renderTable({
      rows: [],
      pager: { page: 1, pageSize: 10, total: 0, onPageChange: vi.fn() },
    });
    expect(screen.getByText("Showing 0 to 0 of 0 results")).toBeTruthy();
    expect(
      screen.getByRole("navigation").querySelector('[aria-current="page"]')
        ?.parentElement?.textContent,
    ).toBe("Page 1 of 1");
  });
});
