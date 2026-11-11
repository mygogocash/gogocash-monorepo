// @vitest-environment happy-dom
/**
 * #5705 S9: the kit DataTable's sideways scroll region. When the table is
 * wider than its frame, the frame is a tab stop of its own, a region named
 * "<title>, scrolls sideways", so a keyboard can scroll every table, even one
 * whose cells hold no control. A fade in the frame's own `surface` colour
 * marks each side that is cut off, so it reads the same in light and dark. A
 * table that fits gets none of this.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Button from "./Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "./DataTable";

type Claim = { id: string; brand: string; amount: string; status: string };

const claims: Claim[] = [
  { id: "c1", brand: "Shopee TH", amount: "1,290.00 THB", status: "New" },
  { id: "c2", brand: "Lazada TH", amount: "1,150.00 THB", status: "Paid" },
];

/** Text only: a table whose cells hold no control at all. */
const textColumns: DataTableColumn<Claim>[] = [
  {
    key: "brand",
    header: "Brand",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell strong>{row.brand}</TextCell>,
  },
  {
    key: "amount",
    header: "Sale amount",
    width: "160px",
    cell: (row) => <TextCell>{row.amount}</TextCell>,
  },
  {
    key: "status",
    header: "Status",
    width: "120px",
    cell: (row) => <TextCell>{row.status}</TextCell>,
  },
];

const columnsWithAction: DataTableColumn<Claim>[] = [
  ...textColumns,
  {
    key: "action",
    header: "Action",
    hideHeader: true,
    width: "96px",
    cell: (row) => (
      <Button size="sm" aria-label={`Review ${row.brand}`}>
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
      columns={columnsWithAction}
      rows={claims}
      rowKey={(row) => row.id}
      minWidth={1000}
      {...props}
    />
  );
}

function renderTable(props: Partial<TableProps> = {}) {
  return render(tableElement(props));
}

/**
 * The frame's visible width, which the test sets. happy-dom lays nothing
 * out, so the scroller (the box whose first child is the table) answers
 * with this width and the table's own minimum width; every other element
 * answers 0. `scrollLeft` is happy-dom's own: a plain number.
 */
const frameWidth = { current: 600 };

function layOut() {
  const isScroller = (node: Element) =>
    node.firstElementChild?.localName === "table";
  const tableWidth = (node: Element) => {
    const table = node.firstElementChild as HTMLElement;
    return Number.parseFloat(table.style.minWidth) || 0;
  };
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
    function (this: Element) {
      return isScroller(this)
        ? Math.max(tableWidth(this), frameWidth.current)
        : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return isScroller(this) ? frameWidth.current : 0;
    },
  );
}

/** A ResizeObserver the test can fire, as a resized window would. */
let resize: () => void = () => {};
const observed: Element[] = [];

beforeEach(() => {
  frameWidth.current = 600;
  observed.length = 0;
  resize = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe(target: Element) {
        observed.push(target);
      }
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

/** Class tokens, so a glued or a missing token fails, not a substring. */
const classes = (el: Element | null | undefined) =>
  (el?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);

const scrollerOf = () =>
  screen.getByRole("table", { name: "Claims" }).parentElement as HTMLElement;

const fade = (side: "start" | "end") =>
  scrollerOf().querySelector<HTMLElement>(`[data-edge-fade="${side}"]`);

/** Scrolls the frame as a browser would: the offset, then a scroll event. */
function scrollTo(left: number) {
  const scroller = scrollerOf();
  scroller.scrollLeft = left;
  fireEvent.scroll(scroller);
}

describe("redesign DataTable scroll region (#5705 S9)", () => {
  it("given a table wider than its frame > then the frame is a tab stop, a region named '<title>, scrolls sideways', holding the table", () => {
    renderTable();
    const region = screen.getByRole("region", {
      name: "Claims, scrolls sideways",
    });
    expect(region).toBe(scrollerOf());
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(within(region).getByRole("table", { name: "Claims" })).toBeTruthy();
    // The table keeps its own name; the region only adds "scrolls sideways".
    expect(screen.getByRole("table").getAttribute("aria-label")).toBe("Claims");
  });

  it("given a table whose cells hold no control > then the region is still a tab stop, so a keyboard can scroll it", () => {
    renderTable({ columns: textColumns });
    const region = screen.getByRole("region", {
      name: "Claims, scrolls sideways",
    });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(within(region).queryByRole("button")).toBeNull();
  });

  it("given a table that fits its frame > then the frame is no tab stop, no region and no label, and nothing fades", () => {
    frameWidth.current = 1200;
    renderTable();
    expect(screen.queryByRole("region")).toBeNull();
    const scroller = scrollerOf();
    expect(scroller.hasAttribute("tabindex")).toBe(false);
    expect(scroller.hasAttribute("aria-label")).toBe(false);
    expect(scroller.hasAttribute("role")).toBe(false);
    expect(fade("start")).toBeNull();
    expect(fade("end")).toBeNull();
  });

  it("given a table 1px wider than its frame (a rounding gap) > then it counts as fitting", () => {
    frameWidth.current = 999;
    renderTable();
    expect(screen.queryByRole("region")).toBeNull();
    expect(fade("end")).toBeNull();
  });

  it("given the window narrows and widens > then the frame is a region only while the table does not fit", () => {
    frameWidth.current = 1200;
    renderTable();
    expect(observed).toContain(scrollerOf());
    expect(screen.queryByRole("region")).toBeNull();
    frameWidth.current = 600;
    act(() => resize());
    expect(
      screen.getByRole("region", { name: "Claims, scrolls sideways" }),
    ).toBe(scrollerOf());
    expect(fade("end")).not.toBeNull();
    frameWidth.current = 1200;
    act(() => resize());
    expect(screen.queryByRole("region")).toBeNull();
    expect(fade("end")).toBeNull();
  });

  it("given the page changes the table's minimum width > then the frame is measured again", () => {
    frameWidth.current = 800;
    const { rerender } = renderTable({ minWidth: 700 });
    expect(screen.queryByRole("region")).toBeNull();
    rerender(tableElement({ minWidth: 1000 }));
    expect(
      screen.getByRole("region", { name: "Claims, scrolls sideways" }),
    ).toBeTruthy();
  });

  it.each([
    ["a table that scrolls", 600],
    ["a table that fits", 1200],
  ])(
    "given %s > when the page draws it again with nothing changed > then each row's cells are drawn once: the measure adds no second pass",
    (_what, width) => {
      frameWidth.current = width;
      const cell = vi.fn((row: Claim) => <TextCell>{row.brand}</TextCell>);
      const columns: DataTableColumn<Claim>[] = [
        { key: "brand", header: "Brand", width: "minmax(0, 1fr)", cell },
      ];
      const element = () => tableElement({ columns });
      const { rerender } = render(element());
      cell.mockClear();
      rerender(element());
      expect(cell).toHaveBeenCalledTimes(claims.length);
    },
  );

  it("given the server draws the page > then it sends no region and no tab stop: the frame is measured in the browser", () => {
    const html = renderToString(tableElement());
    expect(html).not.toContain('role="region"');
    expect(html).not.toContain("tabindex");
    expect(html).not.toContain("scrolls sideways");
    expect(html).not.toContain("data-edge-fade");
  });
});

describe("redesign DataTable scroll region: edge fades (#5705 S9)", () => {
  it("given the table at its start > then only the end fades", () => {
    renderTable();
    expect(fade("start")).toBeNull();
    expect(fade("end")).not.toBeNull();
  });

  it("given the table scrolled part way > then both sides fade", () => {
    renderTable();
    scrollTo(200);
    expect(fade("start")).not.toBeNull();
    expect(fade("end")).not.toBeNull();
  });

  it("given the table scrolled to its end > then only the start fades", () => {
    renderTable();
    scrollTo(400);
    expect(fade("start")).not.toBeNull();
    expect(fade("end")).toBeNull();
  });

  it("given a zoomed window that stops half a pixel short of either end > then that side counts as reached", () => {
    renderTable();
    scrollTo(399.5);
    expect(fade("end")).toBeNull();
    scrollTo(0.5);
    expect(fade("start")).toBeNull();
    expect(fade("end")).not.toBeNull();
  });

  it("given a fade > then it is hidden from screen readers and lets clicks through to the row under it", () => {
    renderTable();
    scrollTo(200);
    for (const side of ["start", "end"] as const) {
      const el = fade(side);
      expect(el?.getAttribute("aria-hidden")).toBe("true");
      expect(classes(el)).toContain("pointer-events-none");
      expect(el?.hasAttribute("tabindex")).toBe(false);
    }
  });

  it("given a fade > then it is 32px wide, stays on its edge of the frame while the table scrolls, and covers the table's full height", () => {
    renderTable();
    scrollTo(200);
    // One grid cell holds the table and both fades; a sticky fade keeps to
    // its edge of the visible frame.
    expect(classes(scrollerOf())).toEqual(
      expect.arrayContaining(["grid", "content-start"]),
    );
    expect(classes(screen.getByRole("table"))).toEqual(
      expect.arrayContaining(["col-start-1", "row-start-1"]),
    );
    expect(classes(fade("start"))).toEqual(
      expect.arrayContaining([
        "sticky",
        "left-0",
        "col-start-1",
        "row-start-1",
        "justify-self-start",
        "w-8",
        "bg-linear-to-r",
      ]),
    );
    expect(classes(fade("end"))).toEqual(
      expect.arrayContaining([
        "sticky",
        "right-0",
        "col-start-1",
        "row-start-1",
        "justify-self-end",
        "w-8",
        "bg-linear-to-l",
      ]),
    );
  });

  it("given light or dark > then each fade runs from the frame's own surface token to transparent, so it matches the frame in both themes", () => {
    renderTable();
    scrollTo(200);
    const frame = scrollerOf();
    expect(classes(frame)).toContain("bg-ggc-surface");
    for (const side of ["start", "end"] as const) {
      const tokens = classes(fade(side));
      expect(tokens).toEqual(
        expect.arrayContaining(["from-ggc-surface", "to-transparent"]),
      );
      // No raw colour and no one-theme colour that dark mode would miss.
      expect(tokens.filter((t) => /#|rgb|hsl|white|black/.test(t))).toEqual([]);
    }
  });

  it("given a fade > then nothing moves: no transition or animation", () => {
    renderTable();
    scrollTo(200);
    for (const side of ["start", "end"] as const) {
      expect(
        classes(fade(side)).filter((t) =>
          /^(transition|animate|duration|ease)/.test(t),
        ),
      ).toEqual([]);
    }
  });
});

describe("redesign DataTable scroll region: keyboard (#5705 S9)", () => {
  it("given the region focused > then ArrowRight and ArrowLeft scroll it 40px at a time, within its ends", () => {
    renderTable();
    const region = scrollerOf();
    region.focus();
    expect(fireEvent.keyDown(region, { key: "ArrowRight" })).toBe(false);
    expect(region.scrollLeft).toBe(40);
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(region.scrollLeft).toBe(80);
    expect(fireEvent.keyDown(region, { key: "ArrowLeft" })).toBe(false);
    expect(region.scrollLeft).toBe(40);
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    expect(region.scrollLeft).toBe(0);
  });

  it("given the region focused > then End scrolls to the last column and Home back to the first", () => {
    renderTable();
    const region = scrollerOf();
    region.focus();
    expect(fireEvent.keyDown(region, { key: "End" })).toBe(false);
    expect(region.scrollLeft).toBe(400);
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(region.scrollLeft).toBe(400);
    expect(fireEvent.keyDown(region, { key: "Home" })).toBe(false);
    expect(region.scrollLeft).toBe(0);
  });

  it("given a key scrolls the region > then the fades follow the scroll that comes after it", () => {
    renderTable();
    const region = scrollerOf();
    region.focus();
    fireEvent.keyDown(region, { key: "End" });
    fireEvent.scroll(region);
    expect(fade("start")).not.toBeNull();
    expect(fade("end")).toBeNull();
  });

  it("given focus on a control inside the table > then its arrow keys are its own: the region does not take them", () => {
    renderTable();
    const region = scrollerOf();
    const button = screen.getByRole("button", { name: "Review Shopee TH" });
    button.focus();
    expect(fireEvent.keyDown(button, { key: "ArrowRight" })).toBe(true);
    expect(fireEvent.keyDown(button, { key: "End" })).toBe(true);
    expect(region.scrollLeft).toBe(0);
  });

  it("given a modifier (Alt+ArrowLeft is the browser's Back) > then the region leaves the key alone", () => {
    renderTable();
    const region = scrollerOf();
    region.focus();
    region.scrollLeft = 200;
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      expect(
        fireEvent.keyDown(region, { key: "ArrowLeft", [modifier]: true }),
      ).toBe(true);
    }
    expect(region.scrollLeft).toBe(200);
  });

  it("given any other key > then the region leaves it to the page", () => {
    renderTable();
    const region = scrollerOf();
    region.focus();
    for (const key of ["ArrowDown", "ArrowUp", "PageDown", " ", "Tab"]) {
      expect(fireEvent.keyDown(region, { key })).toBe(true);
    }
    expect(region.scrollLeft).toBe(0);
  });

  it("given a table that fits > then the frame takes no key: the page scrolls as before", () => {
    frameWidth.current = 1200;
    renderTable();
    const scroller = scrollerOf();
    expect(fireEvent.keyDown(scroller, { key: "End" })).toBe(true);
    expect(fireEvent.keyDown(scroller, { key: "ArrowRight" })).toBe(true);
    expect(scroller.scrollLeft).toBe(0);
  });

  it("given the region focused > then it shows the focus ring outside the frame, where no fade covers it", () => {
    renderTable();
    expect(classes(scrollerOf())).toEqual(
      expect.arrayContaining([
        "focus-visible:outline-2",
        "focus-visible:outline-offset-2",
        "focus-visible:outline-ggc-focus",
      ]),
    );
  });

  it("given the region focused > when the window widens so the table fits > then focus stays on the frame, never the page", () => {
    renderTable();
    const region = scrollerOf();
    act(() => region.focus());
    expect(document.activeElement).toBe(region);
    frameWidth.current = 1200;
    act(() => resize());
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.activeElement).toBe(region);
    // Focusable for now only: a later Tab never stops on a frame that fits.
    expect(region.getAttribute("tabindex")).toBe("-1");
    act(() => region.blur());
    expect(region.hasAttribute("tabindex")).toBe(false);
  });

  it("given a table that fits > when a control inside it takes focus > then the frame does not become focusable", () => {
    frameWidth.current = 1200;
    renderTable();
    act(() => screen.getByRole("button", { name: "Review Shopee TH" }).focus());
    expect(scrollerOf().hasAttribute("tabindex")).toBe(false);
  });
});

describe("redesign DataTable scroll region: the board's pager inside (#5705 S9)", () => {
  const pager = { page: 1, pageSize: 10, total: 32, onPageChange: vi.fn() };

  it("given the pager inside > then only the columns are the region: the pager stays out of it and out of the fades", () => {
    renderTable({ pagerPlacement: "inside", pager });
    const region = screen.getByRole("region", {
      name: "Claims, scrolls sideways",
    });
    const nav = screen.getByRole("navigation", { name: "Claims pages" });
    expect(region.contains(nav)).toBe(false);
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(fade("end")).not.toBeNull();
    expect(region.contains(fade("end"))).toBe(true);
    // The card keeps its border and holds both, as before.
    const card = region.parentElement;
    expect(classes(card)).toEqual(
      expect.arrayContaining(["border", "overflow-clip"]),
    );
    expect(card?.contains(nav)).toBe(true);
  });

  it("given the pager inside > then the card draws the region's focus ring, outside its border where the card cannot clip it", () => {
    renderTable({ pagerPlacement: "inside", pager });
    const card = scrollerOf().parentElement;
    expect(classes(card)).toEqual(
      expect.arrayContaining([
        "has-[>:focus-visible]:outline-2",
        "has-[>:focus-visible]:outline-offset-2",
        "has-[>:focus-visible]:outline-ggc-focus",
      ]),
    );
  });

  it("given the pager inside > then the keys scroll the columns", () => {
    renderTable({ pagerPlacement: "inside", pager });
    const region = scrollerOf();
    region.focus();
    fireEvent.keyDown(region, { key: "End" });
    expect(region.scrollLeft).toBe(400);
  });
});

/**
 * A window whose width the test sets, for an opted-in table: its own query
 * only (`(min-width: 768px)`), as in DataTable.stacked.test.tsx.
 */
type Listener = () => void;
let viewportWidth = 1280;
const listeners = new Set<Listener>();

function fakeMatchMedia(media: string) {
  // The row kit asks this on every table. It is not the width query.
  if (media === "(prefers-reduced-motion)") {
    return {
      media,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }
  if (media !== "(min-width: 768px)") {
    throw new Error(`unexpected media query ${media}`);
  }
  return {
    media,
    get matches() {
      return viewportWidth >= 768;
    },
    addEventListener: (_type: "change", listener: Listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: "change", listener: Listener) => {
      listeners.delete(listener);
    },
  };
}

function setViewport(width: number) {
  act(() => {
    const crossed = viewportWidth >= 768 !== width >= 768;
    viewportWidth = width;
    if (crossed) listeners.forEach((listener) => listener());
  });
}

describe("redesign DataTable scroll region: stacked cards below 768px (#5705 S9, #5707 S11)", () => {
  const stacked: DataTableStacked<Claim> = {
    title: (row) => `${row.brand} claim ${row.id}`,
    status: "status",
    facts: ["brand", "amount"],
    action: "action",
  };

  beforeEach(() => {
    viewportWidth = 1280;
    listeners.clear();
    vi.stubGlobal("matchMedia", fakeMatchMedia);
  });

  it("given an opted-in table at 390px > then the cards draw no region and no fade, as before", () => {
    viewportWidth = 390;
    renderTable({ stacked });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.querySelector("[data-edge-fade]")).toBeNull();
    expect(screen.getByRole("list", { name: "Claims" })).toBeTruthy();
  });

  it("given focus on the region > when the window narrows to cards > then focus lands on the cards' list, never the page", () => {
    renderTable({ stacked });
    const region = screen.getByRole("region", {
      name: "Claims, scrolls sideways",
    });
    act(() => region.focus());
    setViewport(390);
    const list = screen.getByRole("list", { name: "Claims" });
    expect(document.activeElement).toBe(list);
    // Focusable for this move only.
    expect(list.getAttribute("tabindex")).toBe("-1");
  });

  it("given focus on the cards' list > when the window widens > then focus lands on the table's region, never the page", () => {
    renderTable({ stacked });
    act(() => scrollerOf().focus());
    setViewport(390);
    expect(document.activeElement).toBe(
      screen.getByRole("list", { name: "Claims" }),
    );
    setViewport(1280);
    const region = screen.getByRole("region", {
      name: "Claims, scrolls sideways",
    });
    expect(document.activeElement).toBe(region);
    expect(region.getAttribute("tabindex")).toBe("0");
  });

  it("given the list took focus for the swap > when focus leaves it > then a later Tab never stops on the list", () => {
    render(
      <>
        {tableElement({ stacked })}
        <button type="button">After</button>
      </>,
    );
    act(() => scrollerOf().focus());
    setViewport(390);
    const list = screen.getByRole("list", { name: "Claims" });
    expect(document.activeElement).toBe(list);
    act(() => screen.getByRole("button", { name: "After" }).focus());
    expect(list.hasAttribute("tabindex")).toBe(false);
  });

  it("given the region took focus for the swap back > when focus leaves it > then it stays a tab stop, since its table still scrolls", () => {
    render(
      <>
        {tableElement({ stacked })}
        <button type="button">After</button>
      </>,
    );
    act(() => scrollerOf().focus());
    setViewport(390);
    setViewport(1280);
    const region = screen.getByRole("region", {
      name: "Claims, scrolls sideways",
    });
    expect(document.activeElement).toBe(region);
    act(() => screen.getByRole("button", { name: "After" }).focus());
    expect(region.getAttribute("tabindex")).toBe("0");
  });

  it("given focus on a row's action > when the window narrows > then it still lands on the same action on its card (S11 unchanged)", () => {
    renderTable({ stacked });
    act(() => screen.getByRole("button", { name: "Review Lazada TH" }).focus());
    setViewport(390);
    const second = screen.getAllByRole("listitem")[1];
    expect(document.activeElement).toBe(
      within(second).getByRole("button", { name: "Review Lazada TH" }),
    );
  });
});
