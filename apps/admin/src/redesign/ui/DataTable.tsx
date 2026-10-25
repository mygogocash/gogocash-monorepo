import type { ReactNode } from "react";

import IdCopy from "./IdCopy";

export type DataTableColumn<Row> = {
  key: string;
  /** Sentence case: "Brand and order", "Sale amount". */
  header: string;
  /** Keep the header for screen readers only, as the action column does. */
  hideHeader?: boolean;
  /** A CSS grid track: "96px", "204px", "minmax(0, 1.4fr)". */
  width: string;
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
  /** The table scrolls sideways inside its frame below this. Page 5: 1000. */
  minWidth?: number;
  pager?: DataTablePagerProps;
  /**
   * `list` (the list pages): 12px row padding, cells to the top. `compact`
   * (the dashboard's Top brands and By partner): 10px, cells centred.
   */
  density?: "list" | "compact";
  /** Grow the frame to the height its column gives it (tables side by side). */
  fill?: boolean;
};

const STACK = "flex min-w-0 flex-col gap-2.5";
const FRAME =
  "rounded-ggc-xl border-ggc-line bg-ggc-surface overflow-x-auto border";

const ROW_DENSITY = {
  list: "items-start py-3",
  compact: "items-center py-2.5",
} as const;

const CELL = "flex min-w-0 flex-col items-start gap-0.5";

/**
 * The DataTable card: a `subtle` 36px header row, rows of stacked cells with
 * a hairline above, the selected row in `accent-tint`, a frame that scrolls
 * sideways, and the pager 10px under it. Real table elements with explicit
 * roles, because each row is laid out as a grid.
 */
export default function DataTable<Row>({
  title,
  columns,
  rows,
  rowKey,
  selectedKey = null,
  isHighlighted,
  minWidth = 1000,
  pager,
  density = "list",
  fill = false,
}: Props<Row>) {
  const tracks = columns.map((column) => column.width).join(" ");
  return (
    <div
      className={[STACK, fill ? "flex-auto" : null].filter(Boolean).join(" ")}
    >
      <div
        className={[FRAME, fill ? "flex-auto" : null].filter(Boolean).join(" ")}
      >
        <table
          role="table"
          aria-label={title}
          className="font-ggc text-ggc-body text-ggc-ink block w-full border-collapse"
          style={{ minWidth }}
        >
          <thead role="rowgroup" className="block">
            <tr
              role="row"
              className="bg-ggc-subtle text-ggc-caption text-ggc-ink-faint grid gap-3 px-4 py-2.5 font-medium"
              style={{ gridTemplateColumns: tracks }}
            >
              {columns.map((column) => (
                <th
                  key={column.key}
                  role="columnheader"
                  scope="col"
                  className="min-w-0 text-left font-medium"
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
              return (
                <tr
                  key={key}
                  role="row"
                  aria-current={selected ? "true" : undefined}
                  className={`border-ggc-line grid gap-3 border-t px-4 ${ROW_DENSITY[density]} ${
                    tinted ? "bg-ggc-accent-tint" : "bg-transparent"
                  }`}
                  style={{ gridTemplateColumns: tracks }}
                >
                  {columns.map((column) => (
                    <td key={column.key} role="cell" className={CELL}>
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pager ? <DataTablePager title={title} {...pager} /> : null}
    </div>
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

/** A text cell: the line, an optional caption, ID and tracking note under it. */
export function TextCell({ children, strong, sub, id, foot }: TextCellProps) {
  return (
    <span className={CELL}>
      <span
        className={`text-ggc-body text-ggc-ink [overflow-wrap:anywhere] tabular-nums ${strong ? "font-bold" : ""}`}
      >
        {children}
      </span>
      {sub ? (
        <span className="text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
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
 * The pager: "Show 10", "Showing 1 to 10 of 32 results", Previous, "Page 1
 * of 4", Next. Controls are 32px with a `line` border; Previous and Next are
 * body weight, and at either end they are disabled in `ink-faint`.
 */
function DataTablePager({
  title,
  page,
  pageSize,
  total,
  pageSizeOptions = [10, 25, 50],
  onPageChange,
  onPageSizeChange,
}: DataTablePagerProps & { title: string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const first = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const last = Math.min(current * pageSize, total);
  const options = pageSizeOptions.includes(pageSize)
    ? pageSizeOptions
    : [...pageSizeOptions, pageSize].sort((a, b) => a - b);
  // control-ok: the guide's 32px pager control (`control-height-sm`).
  const step = `${PAGER_BOX} h-8 bg-ggc-surface-raised px-3 text-ggc-ink disabled:cursor-not-allowed disabled:text-ggc-ink-faint`;

  return (
    <nav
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
          className={`${PAGER_BOX} bg-ggc-field text-ggc-ink h-8 px-2`}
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
        className={step}
        disabled={current >= pages}
        onClick={() => onPageChange(current + 1)}
      >
        Next
      </button>
    </nav>
  );
}
