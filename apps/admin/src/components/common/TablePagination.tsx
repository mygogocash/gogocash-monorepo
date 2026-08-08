"use client";

import { paginationPages } from "./paginationPages";

export type TablePaginationProps = {
  page: number;
  totalPages: number;
  /** 1-based index of the first row on screen; 0 when there are none. */
  firstShown: number;
  lastShown: number;
  total: number;
  /** What the rows are, for the "Showing 1 to 20 of 45 quests" line. */
  noun: string;
  onPageChange: (page: number) => void;
};

/**
 * Previous / page numbers / Next, under a table.
 *
 * Extracted from OffersTable so the quest list reads the same. Both tables
 * used to be the only place this markup existed, and the second copy would
 * have started drifting from the first the moment either was touched.
 */
export function TablePagination({
  page,
  totalPages,
  firstShown,
  lastShown,
  total,
  noun,
  onPageChange,
}: TablePaginationProps) {
  if (totalPages <= 1) return null;

  const stepClass =
    "rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800/50 dark:text-gray-300 dark:hover:bg-gray-700 dark:disabled:opacity-40";

  return (
    <nav
      aria-label="Pagination"
      className="mt-6 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="text-sm text-gray-500 dark:text-gray-400">
        Showing {firstShown} to {lastShown} of {total} {noun}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-2">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          className={stepClass}
        >
          Previous
        </button>
        {paginationPages(page, totalPages).map((entry, index) =>
          entry === "ellipsis" ? (
            <span
              key={`ellipsis-${index}`}
              aria-hidden
              className="px-1.5 py-1 text-sm text-gray-500 dark:text-gray-400"
            >
              …
            </span>
          ) : (
            <button
              key={entry}
              type="button"
              aria-label={`Page ${entry}`}
              aria-current={entry === page ? "page" : undefined}
              onClick={() => onPageChange(entry)}
              className={`min-w-[2rem] rounded border px-2.5 py-1.5 text-sm hover:bg-gray-50 dark:bg-gray-800/50 dark:text-gray-300 dark:hover:bg-gray-700 ${
                entry === page
                  ? "border-brand-500 bg-brand-50 text-brand-600 dark:border-brand-500 dark:bg-brand-500/20 dark:text-brand-400 font-medium"
                  : "border-gray-300 dark:border-gray-600"
              }`}
            >
              {entry}
            </button>
          ),
        )}
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= totalPages}
          className={stepClass}
        >
          Next
        </button>
      </div>
    </nav>
  );
}
