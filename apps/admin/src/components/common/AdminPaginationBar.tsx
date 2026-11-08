"use client";

import { useState } from "react";
import { SUPPORT_BUTTON_CLASS } from "@/components/ui/button/SupportButton";
import { clampPage } from "@/lib/pagination";
import { FRAMED_PAGER } from "@/redesign/framedClassic";

/** The classic look, unchanged; `tone="ggc"` swaps in FRAMED_PAGER. */
const CLASSIC_PAGER = {
  summary: "text-sm text-gray-500 dark:text-gray-400",
  pageSize:
    "rounded border border-gray-300 px-1.5 py-1 text-sm text-gray-700 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300",
  page: "flex items-center gap-1.5 px-1 text-sm text-gray-600 dark:text-gray-400",
  input:
    "w-14 rounded border border-gray-300 px-2 py-1 text-center text-sm text-gray-700 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300",
  step: `${SUPPORT_BUTTON_CLASS} disabled:cursor-not-allowed disabled:opacity-50`,
};

type Props = {
  page: number;
  totalPages: number;
  total: number;
  limit: number;
  onPageChange: (p: number) => void;
  /**
   * When provided, the summary shows a page-size ("rolls") dropdown. Omit it
   * (the default) to keep the plain "Showing X to Y of Z results" summary.
   */
  onPageSizeChange?: (size: number) => void;
  /** Page-size options for the dropdown; defaults to 5 / 10 / 15 / 20. */
  pageSizeOptions?: number[];
  /**
   * `ggc` inside the redesigned frame (#5809 r1 L1): the classic page's
   * pager in the redesign's tokens. Omit it everywhere else.
   */
  tone?: "classic" | "ggc";
};

/**
 * Standard admin table pagination footer: a "Showing X to Y of Z results"
 * summary plus Previous / jump-to-page / Next controls. Shared by the Users,
 * Membership, Subscription, and Credit-score tables so they look identical.
 */
export function AdminPaginationBar({
  page,
  totalPages,
  total,
  limit,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [5, 10, 15, 20],
  tone = "classic",
}: Props) {
  const look = tone === "ggc" ? FRAMED_PAGER : CLASSIC_PAGER;
  const lastPage = Math.max(1, totalPages);
  const rangeStart = (page - 1) * limit + 1;
  const rangeEnd = Math.min(page * limit, total);
  // Editable "jump to page" input, kept in sync with the active page unless
  // the admin is mid-edit (focus guard avoids clobbering typed digits).
  const [pageInputFocused, setPageInputFocused] = useState(false);
  const [pageInput, setPageInput] = useState(String(page));
  const [prevPage, setPrevPage] = useState(page);
  if (page !== prevPage) {
    setPrevPage(page);
    if (!pageInputFocused) {
      setPageInput(String(page));
    }
  }

  // Commit a typed page number: clamp to a valid page and navigate if it changed.
  const commitPageInput = () => {
    const raw = pageInput.trim();
    if (raw === "") {
      setPageInput(String(page));
      return;
    }
    const target = clampPage(Number(raw), lastPage);
    if (target !== page) onPageChange(target);
    else setPageInput(String(page));
  };

  return (
    <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className={look.summary}>
        {onPageSizeChange ? (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            Showing
            <select
              value={limit}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              aria-label="Rows per page"
              className={look.pageSize}
            >
              {pageSizeOptions.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            rolls · {rangeStart} to {rangeEnd} of {total} results
          </span>
        ) : (
          <>
            Showing {rangeStart} to {rangeEnd} of {total} results
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          className={look.step}
        >
          Previous
        </button>
        <span className={look.page}>
          Page
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
            onFocus={() => {
              setPageInputFocused(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitPageInput();
              }
            }}
            onBlur={() => {
              setPageInputFocused(false);
              commitPageInput();
            }}
            aria-label="Jump to page"
            className={look.input}
          />
          of {lastPage}
        </span>
        <button
          onClick={() => onPageChange(page + 1)}
          disabled={page >= lastPage}
          className={look.step}
        >
          Next
        </button>
      </div>
    </div>
  );
}
