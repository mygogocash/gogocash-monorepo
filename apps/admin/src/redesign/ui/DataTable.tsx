"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { FrameIcon } from "../frame/frameIcons";
import IdCopy from "./IdCopy";

export type DataTableColumn<Row> = {
  key: string;
  /** Sentence case: "Brand and order", "Sale amount". */
  header: string;
  /** Keep the header for screen readers only, as the action column does. */
  hideHeader?: boolean;
  /**
   * A CSS grid track: "96px", "204px", "minmax(120px, 1.4fr)". Its px least
   * size is the column's minimum width: a column that can wrap says how
   * narrow it may get ("minmax(120px, 1fr)"), so a long name breaks between
   * words instead of mid-word (#5707 P2-9). When every column gives one, the
   * table's least width is theirs (see `minWidth`).
   */
  width: string;
  /** `end`: header and cell sit at the right, as the Withdraw board's Action. */
  align?: "end";
  /**
   * `money`: an amount (#5707 P2-9). Header and cell sit at the right in
   * tabular digits, so amounts line up by their last digit. Every amount
   * column uses it. Below 768px a card draws it as any other fact.
   */
  type?: "money";
  /**
   * Kept in view while the table scrolls sideways (#5707 P1-1): `start` on
   * the column that names the row (the member, the conversion ID), `end` on
   * its action, so the name and the action are always on screen together.
   * A pinned cell draws a divider shadow while columns scroll under it. One
   * column per side. Below 768px a card ignores it.
   */
  pin?: "start" | "end";
  /**
   * `low`: hidden below 1440px, where the frame is too narrow for every
   * column (#5707 P1-1), for a column that adds little there, such as a
   * Market that mostly shows a dash. Never on a pinned column. Below 768px a
   * card still holds it under More details.
   */
  priority?: "low";
  cell: (row: Row) => ReactNode;
};

export type DataTablePagerProps = {
  /** 1-based. */
  page: number;
  pageSize: number;
  total: number;
  pageSizeOptions?: readonly number[];
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
};

/**
 * Stacked cards below 768px (#5707 S11), opted into one page at a time. Each
 * row becomes a card: its heading, its status pill, two to four facts and its
 * primary action. Every part names a column, so the card draws that column's
 * own cell: the same data and the same actions as the table, never a second
 * copy that can drift.
 */
export type DataTableStacked<Row> = {
  /**
   * The card's heading, in words that tell this record from every other row
   * ("Shopee TH order 1234567890120001", never the brand alone). It also names
   * the card's action group and its More details, so two cards with one title
   * cannot be told apart by heading or landmark navigation: give the words
   * that tell rows apart here or in `tieBreak`.
   */
  title: (row: Row) => string;
  /**
   * Words that tell two rows with the same title apart (a month, a time, a
   * code), added after the title only on the rows whose title another row
   * on the list shares (#5707 S12). Titles still shared after it are
   * numbered in list order, so no two cards ever share a name.
   */
  tieBreak?: (row: Row) => string;
  /**
   * The column whose cell says only what the title says (a sponsor's name
   * under a title that is that name). The card leaves it off, so More
   * details never opens on a repeat of the heading (#5707 S12). Never name a
   * column whose cell adds an ID, a caption or a control.
   */
  titleColumn?: string;
  /** The column whose cell is the row's status pill, beside the heading. */
  status?: string;
  /** Two to four columns, each shown under its header, in this order. */
  facts:
    | readonly [string, string]
    | readonly [string, string, string]
    | readonly [string, string, string, string];
  /** The column whose cell holds the row's primary action. */
  action?: string;
  /** 3 (the default) under the list's h2 title; 4 under an h3. */
  headingLevel?: 2 | 3 | 4;
};

type Props<Row> = {
  /** The list name, the table's accessible name ("Claims"). */
  title: string;
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** The record open in the side panel: `accent-tint`, `aria-current`. */
  selectedKey?: string | null;
  /** Rows tinted without a panel, such as the rewards just given. */
  isHighlighted?: (row: Row) => boolean;
  /**
   * A forced least width: the table scrolls sideways inside its frame below
   * it. Leave it out when every column's `width` gives a px least size: the
   * table's least width is then its columns' own (sides, gaps and least
   * sizes), so it wraps to fit instead of scrolling (#5707 P1-1). Otherwise
   * 1000.
   */
  minWidth?: number;
  pager?: DataTablePagerProps;
  /**
   * `list` (the list pages): 12px row padding, cells to the top. `compact`
   * (the dashboard's Top brands and By partner): 10px, cells centred.
   * `comfortable` (the Withdraw board): 14px, cells to the top.
   */
  density?: "list" | "compact" | "comfortable";
  /** Grow the frame to the height its column gives it (tables side by side). */
  fill?: boolean;
  /**
   * `below` (the default): the pager 10px under the frame, with "Show 10".
   * `inside` (the Withdraw board): the pager's own row at the frame's foot,
   * no page-size choice.
   */
  pagerPlacement?: "below" | "inside";
  /** The frame's corners: `xl` 12px (the default), `lg` 10px (Withdraw). */
  radius?: "lg" | "xl";
  /**
   * Opt in to stacked cards below 768px (#5707). Leave it out on a dense
   * report table: that table keeps its minimum width and scrolls sideways.
   */
  stacked?: DataTableStacked<Row>;
};

const STACK = "flex min-w-0 flex-col gap-2.5";
/** Card mode only: every control under it scrolls clear of the phone dock. */
const DOCK_CLEAR = "[&_*]:scroll-mb-[calc(var(--admin-dock-height,0px)+1rem)]";
const FRAME = "border-ggc-line bg-ggc-surface border";
const RADIUS = { lg: "rounded-ggc-lg", xl: "rounded-ggc-xl" } as const;

const ROW_DENSITY = {
  list: "items-start py-3",
  compact: "items-center py-2.5",
  comfortable: "items-start py-3.5",
} as const;

/**
 * Every cell caps each child at its own width (#5707 review round 1, M2). A
 * flex child is as wide as its longest word, which `break-words` does not
 * count, so without the cap an email or an account number runs out of its
 * column into the next one; with it, the word breaks inside the column.
 */
const CAP_CHILDREN = "[&>*]:max-w-full";
const CELL = `flex min-w-0 flex-col items-start gap-0.5 ${CAP_CHILDREN}`;
const CELL_END_BASE = `flex min-w-0 justify-end gap-1 ${CAP_CHILDREN}`;
const CELL_END = `${CELL_END_BASE} items-start`;
/**
 * A money cell (#5707 P2-9): at the right in tabular digits, the amount's own
 * lines (a TextCell's amount, caption and note) at the right as well.
 */
const CELL_MONEY = `flex min-w-0 flex-col items-end gap-0.5 text-right tabular-nums [&>*]:items-end ${CAP_CHILDREN}`;

/**
 * A cell's own classes. A pinned cell stretches to its row's height (see
 * `pinClasses`), so in a compact row, which centres every other cell, its
 * content is centred inside it as well.
 */
function cellClasses<Row>(
  column: DataTableColumn<Row>,
  density: "list" | "compact" | "comfortable",
): string {
  const centre = column.pin !== undefined && density === "compact";
  if (column.type === "money") {
    return centre ? `${CELL_MONEY} justify-center` : CELL_MONEY;
  }
  if (column.align === "end") {
    return centre ? `${CELL_END_BASE} items-center` : CELL_END;
  }
  return centre ? `${CELL} justify-center` : CELL;
}

/** A row's `px-4` sides and `gap-3` between columns, in px. */
const ROW_SIDES = 32;
const COLUMN_GAP = 12;
/** The least width a table keeps when its columns do not give theirs. */
const LEGACY_MIN_WIDTH = 1000;

/**
 * A column's least size in px, from its track: "96px" or "minmax(120px,
 * 1fr)". Null when the track gives none, or lets the column shrink to
 * nothing ("minmax(0, 1fr)", "1fr").
 */
function leastSize(width: string): number | null {
  const match =
    /^(\d+(?:\.\d+)?)px$/.exec(width.trim()) ??
    /^minmax\(\s*(\d+(?:\.\d+)?)px\s*,/.exec(width.trim());
  const size = match ? Number(match[1]) : 0;
  return size > 0 ? size : null;
}

/** The columns' own least width: sides, gaps and least sizes; else null. */
function columnsLeast<Row>(
  columns: readonly DataTableColumn<Row>[],
): number | null {
  let total = ROW_SIDES + COLUMN_GAP * Math.max(0, columns.length - 1);
  for (const column of columns) {
    const size = leastSize(column.width);
    if (size === null) return null;
    total += size;
  }
  return total;
}

/**
 * The table's layout below 1440px (low-priority columns hidden) and from
 * 1440px (every column): the grid tracks and the least width of each. A pin
 * on both of one side, or a pinned low-priority column, is a page bug: say
 * which.
 */
function tableLayout<Row>(
  columns: readonly DataTableColumn<Row>[],
  minWidth: number | undefined,
) {
  const pinned: Partial<Record<"start" | "end", string>> = {};
  for (const column of columns) {
    if (!column.pin) continue;
    if (column.priority === "low") {
      throw new Error(
        `DataTable: column "${column.key}" is pinned, so it cannot hide below 1440px`,
      );
    }
    const other = pinned[column.pin];
    if (other !== undefined) {
      throw new Error(
        `DataTable: columns "${other}" and "${column.key}" are both pinned ${column.pin}`,
      );
    }
    pinned[column.pin] = column.key;
  }
  const narrow = columns.filter((column) => column.priority !== "low");
  const tracks = (list: readonly DataTableColumn<Row>[]) =>
    list.map((column) => column.width).join(" ");
  const least = (list: readonly DataTableColumn<Row>[]) =>
    minWidth ?? columnsLeast(list) ?? LEGACY_MIN_WIDTH;
  const split = narrow.length < columns.length;
  return {
    tracks: tracks(narrow),
    min: least(narrow),
    /** Set only when a low-priority column changes the layout from 1440px. */
    wide: split ? { tracks: tracks(columns), min: least(columns) } : null,
  };
}

/** From 1440px the rows take every column's track (#5707 P1-1). */
const WIDE_TRACKS =
  "min-[1440px]:[grid-template-columns:var(--ggc-tracks-wide)]!";
/** …and the table every column's least width. */
const WIDE_MIN = "min-[1440px]:min-w-(--ggc-table-min-wide)!";
/** A low-priority column's header and cells, hidden below 1440px. */
const LOW_PRIORITY = "max-[1440px]:hidden";

/**
 * A pinned header or cell (#5707 P1-1): sticky on its side, above the cells
 * that scroll under it, on its row's own ground. It reaches over the row's
 * 16px side when it is the row's first or last column, and over the 12px gap
 * otherwise, so nothing peeks between it and the frame's edge.
 *
 * From review round 1 (#5707):
 * - it stretches to its row's full height, so a taller cell scrolling under
 *   it never shows below it;
 * - a sticky cell is its own stacking layer, so a menu opened inside it
 *   (`absolute z-20`) would sit under the next rows' pinned cells and lose
 *   their clicks (M1): while a control in it is expanded, the cell rises to
 *   2, above the other pins (1) but under the header (3) and the fades (4),
 *   so rows scrolling up carry it under the header like any other cell and
 *   the header keeps its clicks (review round 2, L2);
 * - over the row's side it is opaque, so it draws the focused row's ring on
 *   that edge itself (L1).
 */
function pinClasses(
  pin: "start" | "end",
  index: number,
  count: number,
  ground: string,
  cut: boolean,
): string[] {
  const outer = pin === "start" ? index === 0 : index === count - 1;
  const reach =
    pin === "start"
      ? [outer ? "-ml-4 pl-4" : "-ml-3 pl-3", "-mr-3 pr-3"]
      : [outer ? "-mr-4 pr-4" : "-mr-3 pr-3", "-ml-3 pl-3"];
  return [
    "sticky",
    pin === "start" ? "left-0" : "right-0",
    "z-1",
    "has-[[aria-expanded=true]]:z-2",
    "self-stretch",
    ...reach,
    ground,
    // The row's 2px focus ring (ROW_RING), on the side this cell covers.
    outer
      ? pin === "start"
        ? "[tr:focus-visible>&]:inset-shadow-[2px_0_0_var(--color-ggc-focus)]"
        : "[tr:focus-visible>&]:inset-shadow-[-2px_0_0_var(--color-ggc-focus)]"
      : null,
    // The divider, only while columns scroll under this side.
    cut
      ? pin === "start"
        ? "shadow-ggc-pin-start"
        : "shadow-ggc-pin-end"
      : null,
  ].filter((token): token is string => token !== null);
}

const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";
/** A row takes focus only after a mode swap whose spot has no control. */
const ROW_RING =
  "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * The table from 768px, Tailwind's `md`: the line where the frame's phone
 * dock gives way to the rail (#5707). Below it an opted-in table draws cards.
 */
const TABLE_FROM = "(min-width: 768px)";

/** A pager control, tagged `data-pager-control` in both pagers. */
type PagerControl = "previous" | "next" | "size";

/**
 * Where focus sat in the table or the cards: the row, the column, and which
 * of the cell's controls (a cell can draw Approve and Reject); or the pager
 * control, since the inside pager changes parent between the modes; or the
 * list's own frame: the table's sideways scroll region, or the cards' list.
 */
type FocusSpot =
  | { row: string; column: string | null; control: number | null }
  | { pager: PagerControl }
  | { frame: true };

const FOCUSABLE =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

const PAGER_CONTROLS: readonly string[] = ["previous", "next", "size"];

function isPagerControl(value: string | undefined): value is PagerControl {
  return value !== undefined && PAGER_CONTROLS.includes(value);
}

function controlsIn(scope: ParentNode): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE));
}

function canMatchMedia() {
  return (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
  );
}

function byData(
  scope: ParentNode,
  attribute: "rowKey" | "columnKey",
  value: string,
): HTMLElement | undefined {
  const selector =
    attribute === "rowKey" ? "[data-row-key]" : "[data-column-key]";
  return Array.from(scope.querySelectorAll<HTMLElement>(selector)).find(
    (el) => el.dataset[attribute] === value,
  );
}

/**
 * Focus for one move only, so a later Tab never stops on the whole row. On
 * blur it takes back only the `-1` it gave: a scroll region that has since
 * become a tab stop of its own (`0`) keeps it.
 */
function focusableOnce(el: HTMLElement): HTMLElement {
  if (el.tabIndex < 0 && !el.hasAttribute("tabindex")) {
    el.tabIndex = -1;
    el.addEventListener(
      "blur",
      () => {
        if (el.getAttribute("tabindex") === "-1") {
          el.removeAttribute("tabindex");
        }
      },
      { once: true },
    );
  }
  return el;
}

/** The spot holding focus, when focus is inside this table or its pager. */
function focusSpot(root: HTMLElement | null): FocusSpot | null {
  const active = root?.ownerDocument.activeElement;
  if (!root || !(active instanceof HTMLElement) || !root.contains(active)) {
    return null;
  }
  if (active.hasAttribute("data-list-frame")) return { frame: true };
  const pager = active.dataset.pagerControl;
  if (isPagerControl(pager)) return { pager };
  const row = active.closest<HTMLElement>("[data-row-key]");
  if (!row?.dataset.rowKey || !root.contains(row)) return null;
  const column = active.closest<HTMLElement>("[data-column-key]");
  const cell = column && row.contains(column) ? column : null;
  const control = cell ? controlsIn(cell).indexOf(active) : -1;
  return {
    row: row.dataset.rowKey,
    column: cell?.dataset.columnKey ?? null,
    control: control < 0 ? null : control,
  };
}

/**
 * Where a row's spot lands in the mode now drawn: the same control of the
 * same cell, else the card heading, else the table row itself. A heading,
 * More details or a part that is not a control has no twin, so it lands on
 * the heading or the row, never on a control the user did not pick (which
 * could open a More details they never opened).
 */
function rowTarget(
  root: HTMLElement,
  spot: { row: string; column: string | null; control: number | null },
): HTMLElement | null {
  const row = byData(root, "rowKey", spot.row);
  if (!row) return null;
  const cell =
    spot.column === null ? undefined : byData(row, "columnKey", spot.column);
  const control =
    cell && spot.control !== null ? controlsIn(cell)[spot.control] : undefined;
  if (control) {
    // A column under More details: open it, so its control can take focus.
    const more = control.closest("details");
    if (more && !more.open) more.open = true;
    return control;
  }
  return (
    row.querySelector<HTMLElement>("[data-row-anchor]") ?? focusableOnce(row)
  );
}

/** The same pager control, else a step still enabled, else the pager. */
function pagerTarget(
  root: HTMLElement,
  control: PagerControl,
): HTMLElement | null {
  const steps = Array.from(
    root.querySelectorAll<HTMLElement>("[data-pager-control]"),
  );
  const enabled = steps.filter((step) => step.matches(FOCUSABLE));
  const nav = steps[0]?.closest<HTMLElement>("nav");
  return (
    enabled.find((step) => step.dataset.pagerControl === control) ??
    enabled[0] ??
    (nav ? focusableOnce(nav) : null)
  );
}

/**
 * The list's frame in the mode now drawn: the table's scroll region or the
 * cards' list, focusable for this move only when it is not a tab stop.
 */
function frameTarget(root: HTMLElement): HTMLElement | null {
  const frame = root.querySelector<HTMLElement>("[data-list-frame]");
  return frame ? focusableOnce(frame) : null;
}

/**
 * True from 768px, or when the table has not opted in. The server and the
 * first paint draw the table (`matchMedia` is the window's), so hydration
 * matches and a phone swaps to cards straight after. When the line is
 * crossed with focus inside, the spot is kept before the swap, so the other
 * mode can put focus back on the same control instead of dropping it to the
 * page.
 */
function useTableMode(
  optedIn: boolean,
  rootRef: RefObject<HTMLDivElement | null>,
  spotRef: RefObject<FocusSpot | null>,
): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!optedIn || !canMatchMedia()) return () => {};
      const query = window.matchMedia(TABLE_FROM);
      const onChange = () => {
        spotRef.current = focusSpot(rootRef.current);
        notify();
      };
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    [optedIn, rootRef, spotRef],
  );
  return useSyncExternalStore(
    subscribe,
    () => !optedIn || !canMatchMedia() || window.matchMedia(TABLE_FROM).matches,
    () => true,
  );
}

/**
 * The card's parts, by column. A part that names no column, a column used
 * twice, or a fact count outside two to four is a page bug: say which. Every
 * column the card does not name goes under More details, in table order, so
 * a phone keeps every value and every control the row has.
 */
function stackedColumns<Row>(
  columns: readonly DataTableColumn<Row>[],
  stacked: DataTableStacked<Row>,
) {
  if (stacked.facts.length < 2 || stacked.facts.length > 4) {
    throw new Error(
      `DataTable stacked: ${stacked.facts.length} facts; a card shows 2 to 4`,
    );
  }
  const used = new Set<string>();
  const pick = (key: string) => {
    if (used.has(key)) {
      throw new Error(`DataTable stacked: column "${key}" is used twice`);
    }
    used.add(key);
    const column = columns.find((c) => c.key === key);
    if (!column) {
      throw new Error(`DataTable stacked: no column "${key}"`);
    }
    return column;
  };
  // The title's own column: used, so it is neither drawn nor folded.
  if (stacked.titleColumn !== undefined) pick(stacked.titleColumn);
  const status = stacked.status === undefined ? null : pick(stacked.status);
  const facts = stacked.facts.map(pick);
  const action = stacked.action === undefined ? null : pick(stacked.action);
  const more = columns.filter((column) => !used.has(column.key));
  return { status, facts, action, more };
}

/** How many times each name appears in `names`. */
function counts(names: readonly string[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const name of names) seen.set(name, (seen.get(name) ?? 0) + 1);
  return seen;
}

/**
 * Each card's name, in row order. A title another row shares gets the
 * tie-break after it; a name still shared then gets its place among its
 * twins, "(1)", "(2)", so no two cards, action groups or More details on one
 * list share a name (the `title` rule, #5707 S12).
 */
function cardNames<Row>(
  rows: readonly Row[],
  stacked: DataTableStacked<Row>,
): string[] {
  const titles = rows.map((row) => stacked.title(row));
  const titleCounts = counts(titles);
  const { tieBreak } = stacked;
  const broken = titles.map((title, index) =>
    tieBreak && (titleCounts.get(title) ?? 0) > 1
      ? `${title}, ${tieBreak(rows[index])}`
      : title,
  );
  const brokenCounts = counts(broken);
  const place = new Map<string, number>();
  return broken.map((name) => {
    if ((brokenCounts.get(name) ?? 0) < 2) return name;
    const next = (place.get(name) ?? 0) + 1;
    place.set(name, next);
    return `${name} (${next})`;
  });
}

/**
 * The DataTable card: a `subtle` 36px header row, rows of stacked cells with
 * a hairline above, the selected row in `accent-tint`, a frame that scrolls
 * sideways, and the pager 10px under it. Real table elements with explicit
 * roles, because each row is laid out as a grid.
 *
 * While the table is wider than its frame, the frame is a tab stop, a region
 * named "<title>, scrolls sideways" that the arrow keys, Home and End scroll,
 * with a fade on each side that is cut off (#5705 S9).
 *
 * From the UX/UI review (#5707 P1-1, P2-9): a column can be pinned to either
 * side while the table scrolls sideways (`pin`), hide below 1440px
 * (`priority`) or be an amount (`type: "money"`); the header sticks inside
 * the scroll region; and the table's least width comes from its columns
 * when each gives one, so it wraps to fit before it scrolls.
 *
 * With `stacked`, below 768px the rows are drawn as cards instead (#5707 S11):
 * one mode at a time, never both in the page.
 */
export default function DataTable<Row>({
  title,
  columns,
  rows,
  rowKey,
  selectedKey = null,
  isHighlighted,
  minWidth,
  pager,
  density = "list",
  fill = false,
  pagerPlacement = "below",
  radius = "xl",
  stacked,
}: Props<Row>) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const spotRef = useRef<FocusSpot | null>(null);
  // The pager's nav in whichever slot draws it: the table's region leaves it
  // room under its height bound (#5707 review round 2, M1).
  const pagerRef = useRef<HTMLElement | null>(null);
  // Checked at every width, so a page test on a desktop already catches a
  // card part that names no column.
  const parts = stacked ? stackedColumns(columns, stacked) : null;
  // Checked at every width too: a page test catches a pin on both of one side.
  const layout = tableLayout(columns, minWidth);
  const tableMode = useTableMode(stacked !== undefined, rootRef, spotRef);
  const cards = !tableMode && stacked !== undefined && parts !== null;
  const names = cards ? cardNames(rows, stacked) : [];
  const inside = pagerPlacement === "inside";

  useLayoutEffect(() => {
    const spot = spotRef.current;
    spotRef.current = null;
    const root = rootRef.current;
    if (!spot || !root) return;
    const active = root.ownerDocument.activeElement;
    // Focus stayed on a kept node (the pager below), or something else took
    // it during the swap: leave it there.
    if (active && active !== root.ownerDocument.body) return;
    const target =
      "pager" in spot
        ? pagerTarget(root, spot.pager)
        : "frame" in spot
          ? frameTarget(root)
          : rowTarget(root, spot);
    target?.focus();
  }, [cards]);

  // One root with three fixed slots in both modes: the rows, the cards'
  // inside pager, then the pager below. The pager below keeps its slot, so
  // React keeps its node across a swap and a focused Previous, Next or Show
  // keeps focus. The inside pager changes parent; its spot puts focus back.
  return (
    <div
      ref={rootRef}
      // Cards: a focused control, on a card or in the pager, scrolls clear of
      // the phone dock.
      className={[STACK, cards ? DOCK_CLEAR : null, fill ? "flex-auto" : null]
        .filter(Boolean)
        .join(" ")}
    >
      {cards ? (
        <ul
          role="list"
          aria-label={title}
          // The swap's landing spot when focus sat on the table's region.
          data-list-frame=""
          className={`m-0 flex list-none flex-col gap-2.5 p-0 ${FOCUS_RING}`}
        >
          {rows.map((row, index) => {
            const key = rowKey(row);
            const selected = selectedKey !== null && key === selectedKey;
            return (
              <StackedCard
                key={key}
                row={row}
                rowId={key}
                name={names[index]}
                headingLevel={stacked.headingLevel ?? 3}
                parts={parts}
                selected={selected}
                tinted={selected || (isHighlighted?.(row) ?? false)}
              />
            );
          })}
        </ul>
      ) : (
        <TableFrame
          title={title}
          columns={columns}
          rows={rows}
          rowKey={rowKey}
          selectedKey={selectedKey}
          isHighlighted={isHighlighted}
          layout={layout}
          density={density}
          fill={fill}
          radius={radius}
          inside={inside}
          insidePager={inside ? pager : undefined}
          page={pager?.page}
          pagerRef={pagerRef}
        />
      )}
      {cards && pager && inside ? (
        <div className={`${FRAME} ${RADIUS[radius]} overflow-clip`}>
          <InsidePager title={title} touch navRef={pagerRef} {...pager} />
        </div>
      ) : null}
      {pager && !inside ? (
        <DataTablePager
          title={title}
          touch={cards}
          navRef={pagerRef}
          {...pager}
        />
      ) : null}
    </div>
  );
}

type TableFrameProps<Row> = Pick<
  Props<Row>,
  "title" | "columns" | "rows" | "rowKey" | "isHighlighted"
> & {
  selectedKey: string | null;
  layout: ReturnType<typeof tableLayout<Row>>;
  density: NonNullable<Props<Row>["density"]>;
  fill: boolean;
  radius: NonNullable<Props<Row>["radius"]>;
  /** `pagerPlacement="inside"`: only the columns scroll sideways. */
  inside: boolean;
  /** The board's pager, as the frame's last row. */
  insidePager?: DataTablePagerProps;
  /** The pager's page, so a new page opens the region at its top. */
  page?: number;
  /** The pager's `nav`, inside or below, so the region leaves it room. */
  pagerRef: RefObject<HTMLElement | null>;
};

/**
 * Whether the table is wider than its frame, and which sides are cut off.
 * 1px of slack each way: a zoomed window can stop half a pixel short of an
 * end, and a rounding gap is no reason to scroll.
 */
type Sideways = {
  scrolls: boolean;
  cutStart: boolean;
  cutEnd: boolean;
  /** Rows taller than the region, which the sticky header stays above. */
  scrollsDown: boolean;
};

const FITS: Sideways = {
  scrolls: false,
  cutStart: false,
  cutEnd: false,
  scrollsDown: false,
};

function measureSideways(el: HTMLElement): Sideways {
  const max = el.scrollWidth - el.clientWidth;
  const scrollsDown = el.scrollHeight - el.clientHeight > 1;
  if (max <= 1) return scrollsDown ? { ...FITS, scrollsDown } : FITS;
  return {
    scrolls: true,
    cutStart: el.scrollLeft >= 1,
    cutEnd: el.scrollLeft <= max - 1,
    scrollsDown,
  };
}

/**
 * Scroll padding the width of each pinned column (#5707 P1-1), and the
 * sticky header's height on top (#5707 review round 1, M3), so a control the
 * keyboard reaches (Tab, or Shift+Tab back up the rows) scrolls clear of the
 * pinned cells and the header instead of under them. Read on every measure:
 * a wider window widens a flexible pinned track, a narrower one can wrap the
 * header onto two lines.
 */
function padForStickies(el: HTMLElement) {
  const width = (pin: "start" | "end") => {
    const head = el.querySelector<HTMLElement>(
      `[role="columnheader"][data-pin="${pin}"]`,
    );
    return head ? `${head.offsetWidth}px` : "";
  };
  el.style.scrollPaddingLeft = width("start");
  el.style.scrollPaddingRight = width("end");
  const head = el.querySelector<HTMLElement>("thead");
  el.style.scrollPaddingTop =
    head && head.offsetHeight > 0 ? `${head.offsetHeight}px` : "";
}

/**
 * The room the table's pager takes under the region (#5707 review round 2,
 * M1), as `--ggc-table-foot` on the region for its height bound: from the
 * region's bottom edge to the pager's, so it holds the pager inside the card
 * (Withdraw) and the 10px gap plus the pager below it, on one line or
 * wrapped onto two. The distance does not change with the region's height,
 * so the bound can never feed back into it. No pager, no room.
 */
function padForPager(el: HTMLElement, pager: HTMLElement | null) {
  const room =
    pager && pager.isConnected
      ? Math.ceil(
          pager.getBoundingClientRect().bottom -
            el.getBoundingClientRect().bottom,
        )
      : 0;
  if (room > 0) el.style.setProperty("--ggc-table-foot", `${room}px`);
  else el.style.removeProperty("--ggc-table-foot");
}

/**
 * The frame's sideways state (#5705 S9), and whether its rows scroll under
 * the sticky header (#5707 P2-9), read after every render (new rows,
 * columns or a new minimum width), on every scroll, and whenever the frame
 * or the table is resized. The server and the first paint draw a table that
 * fits, so hydration matches; the browser measures straight after. State is
 * set only when a value changes: even a same-value updater can schedule a
 * render that bails out, and this runs after every render of every table.
 */
function useSideways(pagerRef: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<Sideways>(FITS);
  const lastRef = useRef<Sideways>(FITS);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    padForStickies(el);
    padForPager(el, pagerRef.current);
    const next = measureSideways(el);
    const last = lastRef.current;
    if (
      last.scrolls === next.scrolls &&
      last.cutStart === next.cutStart &&
      last.cutEnd === next.cutEnd &&
      last.scrollsDown === next.scrollsDown
    ) {
      return;
    }
    lastRef.current = next;
    setState(next);
  }, [pagerRef]);
  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    // A pager that wraps onto two lines (or back) is measured again.
    if (pagerRef.current) observer.observe(pagerRef.current);
    return () => observer.disconnect();
  }, [measure, pagerRef]);
  return { scrollerRef: ref, measure, sideways: state };
}

/**
 * The region opens a new list at its top (#5707 review round 1, M4). The
 * pager sits outside the region, so without this the region kept its scroll
 * after Next (or a filter or sort that brings a new first row) and the new
 * rows opened at their end, the first ones hidden above under the header. A
 * re-read of the same rows, or a row leaving further down, keeps the place.
 */
function useTopOnNewList(
  scrollerRef: RefObject<HTMLDivElement | null>,
  page: number | undefined,
  firstKey: string | null,
) {
  const lastRef = useRef<{
    page: number | undefined;
    first: string | null;
  } | null>(null);
  useLayoutEffect(() => {
    const last = lastRef.current;
    lastRef.current = { page, first: firstKey };
    if (last === null || (last.page === page && last.first === firstKey)) {
      return;
    }
    const el = scrollerRef.current;
    if (el && el.scrollTop !== 0) el.scrollTop = 0;
  }, [scrollerRef, page, firstKey]);
}

/** ArrowLeft and ArrowRight move 40px, a browser's own arrow step. */
const ARROW_STEP = 40;

/**
 * The keys a focused scroll region takes (#5705 S9): ArrowLeft and
 * ArrowRight by a step, Home and End to either end. Only on the region
 * itself, with no modifier (Alt+ArrowLeft is the browser's Back), and only
 * while it scrolls: a control's own keys and every other key stay as they
 * were. Set straight away, never smooth, so reduced motion needs nothing.
 */
function scrollByKey(event: KeyboardEvent<HTMLDivElement>) {
  const el = event.currentTarget;
  if (
    event.target !== el ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return;
  }
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 1) return;
  let left: number;
  switch (event.key) {
    case "ArrowLeft":
      left = el.scrollLeft - ARROW_STEP;
      break;
    case "ArrowRight":
      left = el.scrollLeft + ARROW_STEP;
      break;
    case "Home":
      left = 0;
      break;
    case "End":
      left = max;
      break;
    default:
      return;
  }
  event.preventDefault();
  el.scrollLeft = Math.min(max, Math.max(0, left));
}

/**
 * A cut-off side's fade: 32px of the frame's own `surface` running out to
 * transparent, so it matches the frame in light and dark. It shares the
 * table's grid cell and sticks to its edge of the visible frame while the
 * table scrolls under it, above the sticky header (#5707). Hidden from screen
 * readers; clicks pass through. A side with a pinned column draws that
 * column's divider shadow instead.
 */
const FADE =
  "pointer-events-none sticky z-4 col-start-1 row-start-1 w-8 from-ggc-surface to-transparent";

/**
 * The scroller: one grid cell for the table and its fades, top-aligned. It
 * is never taller than the window under the frame's top bar (and above the
 * phone dock), so on a long list the rows scroll under the sticky header
 * inside it (#5707 P2-9). A sideways scroller always scrolls up and down as
 * well, so the header can only stick inside it.
 *
 * The bound also leaves room for what is drawn under the region (review
 * round 2, M1): the table's pager (`--ggc-table-foot`, measured, since a
 * narrow pager wraps) and the frame's own room under the page
 * (`--admin-content-foot`, from the frame's content area). Without them the
 * pager could be on screen only once the page had scrolled the region's
 * top, and its sticky header, up under the top bar: Next and the header were
 * never in view together.
 *
 * Inside a kit scroll box (`DetailPanel`, `Dialog`: `data-scroll-host`) the
 * bound gives way: the box already scrolls, so a second scroll box sized to
 * the window would only nest inside it (review round 1, L3; round 2, L1).
 */
const SCROLLER =
  "grid content-start overflow-x-auto max-h-[calc(100dvh-var(--admin-header-bottom,0px)-var(--admin-dock-height,0px)-var(--admin-content-foot,0px)-var(--ggc-table-foot,0px)-1rem)] [[data-scroll-host]_&]:max-h-none";

/** The board's card draws the ring for the region inside it (its child). */
const CARD_RING =
  "has-[>:focus-visible]:outline-2 has-[>:focus-visible]:outline-offset-2 has-[>:focus-visible]:outline-ggc-focus";

/** The table in its frame, from 768px or when a page does not opt in. */
function TableFrame<Row>({
  title,
  columns,
  rows,
  rowKey,
  selectedKey,
  isHighlighted,
  layout,
  density,
  fill,
  radius,
  inside,
  insidePager,
  page,
  pagerRef,
}: TableFrameProps<Row>) {
  const { scrollerRef, measure, sideways } = useSideways(pagerRef);
  useTopOnNewList(scrollerRef, page, rows.length > 0 ? rowKey(rows[0]) : null);
  // A forced or legacy least width is the same at every width.
  const wideMin =
    layout.wide && layout.wide.min !== layout.min ? layout.wide.min : null;
  // Below 1440px the rows skip low-priority tracks; from 1440px a `!`
  // utility reads every track from the row's own variable (#5707 P1-1).
  const rowLayout = {
    className: layout.wide ? WIDE_TRACKS : null,
    style: {
      gridTemplateColumns: layout.tracks,
      ...(layout.wide ? { "--ggc-tracks-wide": layout.wide.tracks } : {}),
    } as CSSProperties,
  };
  const pinned = (
    column: DataTableColumn<Row>,
    index: number,
    ground: string,
  ) =>
    column.pin
      ? pinClasses(
          column.pin,
          index,
          columns.length,
          ground,
          column.pin === "start" ? sideways.cutStart : sideways.cutEnd,
        )
      : [];
  const hasPin = (pin: "start" | "end") => columns.some((c) => c.pin === pin);
  const region = sideways.scrolls || sideways.scrollsDown;
  // The region holds focus: if the table comes to fit (a wider window), it
  // stays focusable until focus leaves, so focus never drops to the page.
  const [held, setHeld] = useState(false);
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) setHeld(true);
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) setHeld(false);
  };
  const table = (
    <table
      role="table"
      aria-label={title}
      className={[
        "font-ggc text-ggc-body text-ggc-ink col-start-1 row-start-1 block w-full border-collapse",
        wideMin === null ? null : WIDE_MIN,
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        {
          minWidth: layout.min,
          ...(wideMin === null
            ? {}
            : { "--ggc-table-min-wide": `${wideMin}px` }),
        } as CSSProperties
      }
    >
      {/* Sticks to the top of the scroll region, above the pinned cells and
          a pinned cell whose menu is open (review round 2, L2). */}
      <thead role="rowgroup" className="sticky top-0 z-3 block">
        <tr
          role="row"
          className={[
            "bg-ggc-subtle text-ggc-caption text-ggc-ink-faint grid gap-3 px-4 py-2.5 font-medium",
            rowLayout.className,
          ]
            .filter(Boolean)
            .join(" ")}
          style={rowLayout.style}
        >
          {columns.map((column, index) => (
            <th
              key={column.key}
              role="columnheader"
              scope="col"
              data-pin={column.pin}
              className={[
                "min-w-0 font-medium",
                column.align === "end" || column.type === "money"
                  ? "text-right"
                  : "text-left",
                column.priority === "low" ? LOW_PRIORITY : null,
                ...pinned(column, index, "bg-ggc-subtle"),
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {column.hideHeader ? (
                <span className="sr-only">{column.header}</span>
              ) : (
                column.header
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block">
        {rows.map((row) => {
          const key = rowKey(row);
          const selected = selectedKey !== null && key === selectedKey;
          const tinted = selected || (isHighlighted?.(row) ?? false);
          const ground = tinted ? "bg-ggc-accent-tint" : "bg-ggc-surface";
          return (
            <tr
              key={key}
              role="row"
              data-row-key={key}
              aria-current={selected ? "true" : undefined}
              className={[
                `border-ggc-line grid gap-3 border-t px-4 ${ROW_RING} ${ROW_DENSITY[density]} ${
                  tinted ? "bg-ggc-accent-tint" : "bg-transparent"
                }`,
                rowLayout.className,
              ]
                .filter(Boolean)
                .join(" ")}
              style={rowLayout.style}
            >
              {columns.map((column, index) => (
                <td
                  key={column.key}
                  role="cell"
                  data-column-key={column.key}
                  data-pin={column.pin}
                  className={[
                    cellClasses(column, density),
                    column.priority === "low" ? LOW_PRIORITY : null,
                    ...pinned(column, index, ground),
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
  const card = [FRAME, RADIUS[radius], fill ? "flex-auto" : null];
  // While the table is wider than its frame, the frame is a tab stop, a
  // region named for the table, that the keys scroll (#5705 S9). Rows taller
  // than the frame make it one as well, so a keyboard can scroll them under
  // the sticky header (#5707 P2-9).
  const scroller = (
    <div
      ref={scrollerRef}
      data-list-frame=""
      role={region ? "region" : undefined}
      aria-label={
        sideways.scrolls
          ? `${title}, scrolls sideways`
          : sideways.scrollsDown
            ? `${title}, scrolls up and down`
            : undefined
      }
      tabIndex={region ? 0 : held ? -1 : undefined}
      onScroll={measure}
      onKeyDown={scrollByKey}
      onFocus={onFocus}
      onBlur={onBlur}
      className={(inside
        ? [SCROLLER]
        : // Without the pager inside, the scroller is the card itself: its
          // ring sits outside the border, where no fade covers it.
          [...card, SCROLLER, FOCUS_RING]
      )
        .filter(Boolean)
        .join(" ")}
    >
      {table}
      {sideways.cutStart && !hasPin("start") ? (
        <div
          aria-hidden="true"
          data-edge-fade="start"
          className={`${FADE} left-0 justify-self-start bg-linear-to-r`}
        />
      ) : null}
      {sideways.cutEnd && !hasPin("end") ? (
        <div
          aria-hidden="true"
          data-edge-fade="end"
          className={`${FADE} right-0 justify-self-end bg-linear-to-l`}
        />
      ) : null}
    </div>
  );
  if (!inside) return scroller;
  // With the pager inside, only the columns scroll sideways: the pager keeps
  // the card's visible width, its line and range always in view.
  return (
    <div
      className={[...card, "overflow-clip", CARD_RING]
        .filter(Boolean)
        .join(" ")}
    >
      {scroller}
      {insidePager ? (
        <InsidePager title={title} navRef={pagerRef} {...insidePager} />
      ) : null}
    </div>
  );
}

const HEADING = { 2: "h2", 3: "h3", 4: "h4" } as const;

type StackedCardProps<Row> = {
  row: Row;
  rowId: string;
  name: string;
  headingLevel: 2 | 3 | 4;
  parts: ReturnType<typeof stackedColumns<Row>>;
  selected: boolean;
  tinted: boolean;
};

/** What React draws as nothing: null, undefined, a boolean or "". */
function drawsNothing(node: ReactNode): boolean {
  if (
    node === null ||
    node === undefined ||
    typeof node === "boolean" ||
    node === ""
  ) {
    return true;
  }
  return Array.isArray(node) && node.every(drawsNothing);
}

type DrawnCell<Row> = { column: DataTableColumn<Row>; node: ReactNode };

/**
 * Each column's cell for this row, drawn once. A cell that draws nothing (an
 * action a viewer may not take is `null`) gets no row, group or More details
 * on the card, as an empty table cell shows nothing either.
 */
function drawCells<Row>(
  row: Row,
  columns: readonly DataTableColumn<Row>[],
): DrawnCell<Row>[] {
  return columns.flatMap((column) => {
    const node = column.cell(row);
    return drawsNothing(node) ? [] : [{ column, node }];
  });
}

/**
 * control-ok: phone touch targets of 44px or more (#5707 standard). An
 * editor's input, select or textarea drawn as a fact (the fee editor's
 * country, currency and amounts) grows from 36px to 44px on the card; the
 * table keeps 36px. A checkbox or radio keeps its own size.
 */
const FACT_FIELD_TOUCH =
  "[&_input:not([type=checkbox]):not([type=radio])]:min-h-11 [&_select]:min-h-11 [&_textarea]:min-h-11";

/** Columns as label and value: each column's header over its own cell. */
function Facts<Row>({ cells }: { cells: readonly DrawnCell<Row>[] }) {
  return (
    <dl className="m-0 flex min-w-0 flex-col gap-2">
      {cells.map(({ column, node }) => (
        // The label (88px) and the value (200px or more) share a line when
        // both fit, and the value drops under the label when they do not, so
        // a 24-character ID and its copy button (IdCopy never wraps) stay in
        // the card on a 360px phone.
        <div
          key={column.key}
          data-column-key={column.key}
          // A cell component that draws nothing leaves an empty value: hide
          // the row, as a cell function's own `null` gives no row at all.
          className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-0.5 has-[>dd:empty]:hidden"
        >
          {/* The label sits on the value's first line (16 on 20). */}
          <dt className="text-ggc-caption text-ggc-ink-faint shrink-0 grow-0 basis-22 pt-0.5 font-medium">
            {column.header}
          </dt>
          <dd className={`m-0 grow basis-50 ${CELL} ${FACT_FIELD_TOUCH}`}>
            {node}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * One row as a card below 768px (#5707 S11): a list item with the record's
 * heading and its status pill, the chosen facts as label and value, every
 * other column under a closed More details, and the row's primary action in
 * a group named for the record. Every value is the column's own cell, and a
 * cell that draws nothing takes no space (a viewer gets no empty action
 * group). The selected record keeps `accent-tint` and `aria-current`, as its
 * row does.
 */
function StackedCard<Row>({
  row,
  rowId,
  name,
  headingLevel,
  parts,
  selected,
  tinted,
}: StackedCardProps<Row>) {
  const Heading = HEADING[headingLevel];
  const [status] = parts.status ? drawCells(row, [parts.status]) : [];
  const facts = drawCells(row, parts.facts);
  const more = drawCells(row, parts.more);
  const [action] = parts.action ? drawCells(row, [parts.action]) : [];
  return (
    <li
      data-row-key={rowId}
      aria-current={selected ? "true" : undefined}
      className={`border-ggc-line rounded-ggc-xl flex min-w-0 flex-col gap-3 border p-4 ${
        tinted ? "bg-ggc-accent-tint" : "bg-ggc-surface"
      }`}
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        {/* The swap's landing spot when the focused column is not on the card. */}
        <Heading
          data-row-anchor
          tabIndex={-1}
          className={`text-ggc-body text-ggc-ink m-0 min-w-0 font-bold [overflow-wrap:anywhere] ${FOCUS_RING}`}
        >
          {name}
        </Heading>
        {status ? (
          <div
            data-column-key={status.column.key}
            className="flex max-w-[50%] min-w-0 flex-col items-end gap-0.5 empty:hidden"
          >
            {status.node}
          </div>
        ) : null}
      </div>
      {facts.length > 0 ? <Facts cells={facts} /> : null}
      {more.length > 0 ? (
        <details className="group min-w-0">
          {/* control-ok: phone touch targets of 44px or more (#5707 standard). */}
          <summary
            className={`text-ggc-body text-ggc-accent rounded-ggc-md flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 font-medium [&::-webkit-details-marker]:hidden ${FOCUS_RING}`}
          >
            <FrameIcon
              name="chevronDown"
              size={16}
              strokeWidth={2}
              className="group-open:rotate-180"
            />
            More details<span className="sr-only">{` for ${name}`}</span>
          </summary>
          <div className="pt-1">
            <Facts cells={more} />
          </div>
        </details>
      ) : null}
      {action ? (
        // control-ok: phone touch targets of 44px or more (#5707 standard).
        <div
          role="group"
          aria-label={`Actions for ${name}`}
          data-column-key={action.column.key}
          // A component that returns null for a viewer leaves the group empty:
          // hidden, so no screen reader hears an empty "Actions for" group.
          // An icon-only control (a 32px More) is 44px wide as well (#5758).
          // A select in the group (a row's type box) is lifted to 44px too.
          // Only a button or a link grows to share the line; a status pill
          // (Roles' "Built in") keeps its own size (#5707).
          className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden [&_a]:min-h-11 [&_a]:min-w-11 [&_button]:min-h-11 [&_button]:min-w-11 [&_select]:min-h-11 [&>a]:flex-auto [&>button]:flex-auto"
        >
          {action.node}
        </div>
      ) : null}
    </li>
  );
}

type TextCellProps = {
  children: ReactNode;
  /** `body-strong`: names, brands and amounts. */
  strong?: boolean;
  /** A caption line under the text, e.g. "Involve Asia · 14/10/2026". */
  sub?: ReactNode;
  /** An ID with its copy button, under the text. */
  id?: { value: string; copyLabel: string };
  /** A tracking note in caption text, e.g. "*Shop Now link failed". Never a pill. */
  foot?: ReactNode;
};

/**
 * A text cell: the line, an optional caption, ID and tracking note under it.
 * Words break between words, and inside a word only when that word alone is
 * wider than its column (#5707 P2-9): give the column a least size that fits
 * its usual words, never `[overflow-wrap:anywhere]`. That holds because each
 * line is capped at the cell's width (`CELL` caps its children): an email or
 * an account number breaks inside the column instead of running into the
 * next one (review round 1, M2).
 */
export function TextCell({ children, strong, sub, id, foot }: TextCellProps) {
  return (
    <span className={CELL}>
      <span
        className={`text-ggc-body text-ggc-ink break-words tabular-nums ${strong ? "font-bold" : ""}`}
      >
        {children}
      </span>
      {sub ? (
        <span className="text-ggc-caption text-ggc-ink-faint break-words">
          {sub}
        </span>
      ) : null}
      {id ? <IdCopy id={id.value} copyLabel={id.copyLabel} /> : null}
      {foot ? (
        <span className="text-ggc-caption text-ggc-ink-faint">{foot}</span>
      ) : null}
    </span>
  );
}

const PAGER_BOX =
  "rounded-ggc-md border border-ggc-line text-ggc-body focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * `touch` (the stacked cards below 768px, #5707): every pager control is a
 * 44px touch target, and the board's pager has a frame of its own, so it
 * drops the line it draws as the frame's last row.
 */
type PagerLook = {
  title: string;
  touch?: boolean;
  /** The `nav`, which the table's region measures to leave it room. */
  navRef?: RefObject<HTMLElement | null>;
};

/** control-ok: phone touch targets of 44px or more (#5707 standard). */
const TOUCH = "min-h-11";

function pageWindow({
  page,
  pageSize,
  total,
}: Pick<DataTablePagerProps, "page" | "pageSize" | "total">) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const first = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const last = Math.min(current * pageSize, total);
  return { pages, current, first, last };
}

/**
 * The Withdraw board's pager, the frame's last row: "Showing 1 to 10 of 38
 * results", Previous, "Page 1 of 4", Next. 32px steps in 13/18 text; a step
 * at either end greys to `subtle` with `ink-faint` words.
 */
function InsidePager({
  title,
  touch = false,
  navRef,
  ...pager
}: DataTablePagerProps & PagerLook) {
  const { pages, current, first, last } = pageWindow(pager);
  // control-ok: the board's 32px pager step.
  const step = `${PAGER_BOX} h-8 px-3 text-ggc-control-sm bg-ggc-surface-raised text-ggc-ink disabled:cursor-not-allowed disabled:bg-ggc-subtle disabled:text-ggc-ink-faint${touch ? ` ${TOUCH}` : ""}`;
  return (
    <nav
      ref={navRef}
      aria-label={`${title} pages`}
      // Joined, never glued: the line is the frame's last row in the table only.
      className={[
        "text-ggc-ink-muted flex flex-wrap items-center gap-3 px-4 py-3",
        touch ? null : "border-ggc-line border-t",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <span className="flex-auto tabular-nums" aria-live="polite">
        {`Showing ${first} to ${last} of ${pager.total} results`}
      </span>
      <button
        type="button"
        data-pager-control="previous"
        className={step}
        disabled={current <= 1}
        onClick={() => pager.onPageChange(current - 1)}
      >
        Previous
      </button>
      <span aria-current="page" className="tabular-nums">
        {`Page ${current} of ${pages}`}
      </span>
      <button
        type="button"
        data-pager-control="next"
        className={step}
        disabled={current >= pages}
        onClick={() => pager.onPageChange(current + 1)}
      >
        Next
      </button>
    </nav>
  );
}

/**
 * The pager: "Show 10", "Showing 1 to 10 of 32 results", Previous, "Page 1
 * of 4", Next. Controls are 32px with a `line` border; Previous and Next are
 * body weight, and at either end they are disabled in `ink-faint`.
 */
function DataTablePager({
  title,
  touch = false,
  navRef,
  page,
  pageSize,
  total,
  pageSizeOptions = [10, 25, 50],
  onPageChange,
  onPageSizeChange,
}: DataTablePagerProps & PagerLook) {
  const { pages, current, first, last } = pageWindow({
    page,
    pageSize,
    total,
  });
  const options = pageSizeOptions.includes(pageSize)
    ? pageSizeOptions
    : [...pageSizeOptions, pageSize].sort((a, b) => a - b);
  // control-ok: the guide's 32px pager control (`control-height-sm`).
  const step = `${PAGER_BOX} h-8 bg-ggc-surface-raised px-3 text-ggc-ink disabled:cursor-not-allowed disabled:text-ggc-ink-faint${touch ? ` ${TOUCH}` : ""}`;

  return (
    <nav
      ref={navRef}
      aria-label={`${title} pages`}
      className="text-ggc-body text-ggc-ink-muted flex flex-wrap items-center gap-x-4 gap-y-2"
    >
      <label className="flex items-center gap-2">
        Show
        {/* control-ok: the guide's 32px pager control (`control-height-sm`). */}
        <select
          value={pageSize}
          onChange={(event) => onPageSizeChange?.(Number(event.target.value))}
          disabled={!onPageSizeChange}
          className={`${PAGER_BOX} bg-ggc-field text-ggc-ink h-8 px-2${touch ? ` ${TOUCH}` : ""}`}
          data-pager-control="size"
        >
          {options.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>
      <span className="flex-auto tabular-nums" aria-live="polite">
        Showing {first} to {last} of {total} results
      </span>
      <button
        type="button"
        data-pager-control="previous"
        className={step}
        disabled={current <= 1}
        onClick={() => onPageChange(current - 1)}
      >
        Previous
      </button>
      <span className="tabular-nums">
        Page{" "}
        <span
          aria-current="page"
          className="rounded-ggc-md border-ggc-line text-ggc-ink inline-block min-w-8 border px-2 py-[5px] text-center"
        >
          {current}
        </span>{" "}
        of {pages}
      </span>
      <button
        type="button"
        data-pager-control="next"
        className={step}
        disabled={current >= pages}
        onClick={() => onPageChange(current + 1)}
      >
        Next
      </button>
    </nav>
  );
}
