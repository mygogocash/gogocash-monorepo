"use client";

import { useId, type RefObject } from "react";

/** Every paged list starts at 25 rows. */
export const DEFAULT_PAGE_SIZE = 25;

/** The page sizes every paged list offers in "Show". */
export const PAGE_SIZE_OPTIONS: readonly number[] = [10, 25, 50];

export type PagerProps = {
  /** 1-based. */
  page: number;
  pageSize: number;
  total: number;
  pageSizeOptions?: readonly number[];
  onPageChange: (page: number) => void;
  /** Without it "Show" is drawn but disabled; a paged list should give it. */
  onPageSizeChange?: (pageSize: number) => void;
};

const PAGER_BOX =
  "rounded-ggc-md border border-ggc-line text-ggc-body focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/** control-ok: phone touch targets of 44px or more (#5707 standard). */
const TOUCH = "min-h-11";

function pageWindow({
  page,
  pageSize,
  total,
}: Pick<PagerProps, "page" | "pageSize" | "total">) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const first = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const last = Math.min(current * pageSize, total);
  return { pages, current, first, last };
}

/**
 * "Show 25": the one page-size choice. A size the page chose that is not in
 * the list is kept, sorted in, so the select never shows a wrong value.
 */
function ShowSize({
  pageSize,
  pageSizeOptions = PAGE_SIZE_OPTIONS,
  onPageSizeChange,
  touch,
}: Pick<PagerProps, "pageSize" | "pageSizeOptions" | "onPageSizeChange"> & {
  touch: boolean;
}) {
  const id = useId();
  const options = pageSizeOptions.includes(pageSize)
    ? pageSizeOptions
    : [...pageSizeOptions, pageSize].sort((a, b) => a - b);
  return (
    <label htmlFor={id} className="flex items-center gap-2">
      Show
      <select
        id={id}
        value={pageSize}
        onChange={(event) => onPageSizeChange?.(Number(event.target.value))}
        disabled={!onPageSizeChange}
        // control-ok: the 36px pager control (`control-height-sm`, D1).
        className={`${PAGER_BOX} bg-ggc-field text-ggc-ink h-9 px-2${touch ? ` ${TOUCH}` : ""}`}
        data-pager-control="size"
      >
        {options.map((size) => (
          <option key={size} value={size}>
            {size}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The Pager card, for every paged list: "Show 25", "Showing 1 to 25 of 80
 * results", Previous, "Page 1 of 4", Next. Controls are 36px with a `line`
 * border, the boxed-control size D1 gives pagers (44px with `touch`, the
 * stacked cards below 768px).
 *
 * `placement="below"` (the default): its own row 10px under the table.
 * `placement="inside"` (the Withdraw board): the frame's last row, with a line
 * above it (`touch` drops the line: the stacked cards give it a frame).
 *
 * Previous, Next and Show carry `data-pager-control`, so DataTable can hand
 * focus back to the same control when the pager changes parent.
 */
export default function Pager({
  title,
  placement = "below",
  touch = false,
  navRef,
  pageSizeOptions,
  onPageSizeChange,
  ...range
}: PagerProps & {
  /** The list's name: the nav reads "<title> pages". */
  title: string;
  placement?: "below" | "inside";
  touch?: boolean;
  /** The `nav`, which the table's region measures to leave it room (#5804). */
  navRef?: RefObject<HTMLElement | null>;
}) {
  const { pages, current, first, last } = pageWindow(range);
  const inside = placement === "inside";
  // control-ok: the 36px pager control (`control-height-sm`, D1).
  const step = inside
    ? `${PAGER_BOX} h-9 px-3 text-ggc-control-sm bg-ggc-surface-raised text-ggc-ink disabled:cursor-not-allowed disabled:bg-ggc-subtle disabled:text-ggc-ink-faint${touch ? ` ${TOUCH}` : ""}`
    : `${PAGER_BOX} h-9 bg-ggc-surface-raised px-3 text-ggc-ink disabled:cursor-not-allowed disabled:text-ggc-ink-faint${touch ? ` ${TOUCH}` : ""}`;

  return (
    <nav
      ref={navRef}
      aria-label={`${title} pages`}
      className={
        inside
          ? // Joined, never glued: the line is the frame's last row in the table only.
            [
              "text-ggc-ink-muted flex flex-wrap items-center gap-3 px-4 py-3",
              touch ? null : "border-ggc-line border-t",
            ]
              .filter(Boolean)
              .join(" ")
          : "text-ggc-body text-ggc-ink-muted flex flex-wrap items-center gap-x-4 gap-y-2"
      }
    >
      <ShowSize
        pageSize={range.pageSize}
        pageSizeOptions={pageSizeOptions}
        onPageSizeChange={onPageSizeChange}
        touch={touch}
      />
      <span className="flex-auto tabular-nums" aria-live="polite">
        {`Showing ${first} to ${last} of ${range.total} results`}
      </span>
      <button
        type="button"
        data-pager-control="previous"
        className={step}
        disabled={current <= 1}
        onClick={() => range.onPageChange(current - 1)}
      >
        Previous
      </button>
      {inside ? (
        <span aria-current="page" className="tabular-nums">
          {`Page ${current} of ${pages}`}
        </span>
      ) : (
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
      )}
      <button
        type="button"
        data-pager-control="next"
        className={step}
        disabled={current >= pages}
        onClick={() => range.onPageChange(current + 1)}
      >
        Next
      </button>
    </nav>
  );
}
