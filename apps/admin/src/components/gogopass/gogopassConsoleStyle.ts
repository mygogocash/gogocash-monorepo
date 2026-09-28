/**
 * Table and tile chrome for the GoGoPass console, on design-set roles
 * (`lib/adminDesignSet.ts`) rather than raw sizes, so the console adds no new
 * text size or colour to the admin.
 */

export const GGP_SECTION =
  "rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]";

export const GGP_HEADING =
  "text-head-md font-semibold text-gray-900 dark:text-white";

export const GGP_DESCRIPTION =
  "text-head-sm-desc mt-1 max-w-3xl text-gray-600 dark:text-gray-400";

export const GGP_TABLE =
  "min-w-full divide-y divide-gray-200 dark:divide-gray-700";

export const GGP_THEAD = "bg-gray-50 dark:bg-white/[0.02]";

export const GGP_TH =
  "text-head-sm-desc px-4 py-3 text-left font-medium tracking-wider whitespace-nowrap text-gray-600 uppercase dark:text-gray-400";

export const GGP_TBODY = "divide-y divide-gray-200 dark:divide-gray-700";

export const GGP_TD =
  "text-head-sm px-4 py-3 align-top whitespace-nowrap text-gray-800 dark:text-gray-300";

/** The quieter second line inside a cell. */
export const GGP_SUB = "text-head-sm-desc text-gray-600 dark:text-gray-400";

export const GGP_MONO =
  "text-head-sm-desc font-mono text-gray-600 dark:text-gray-400";

export const GGP_LINK =
  "font-medium text-brand-500 hover:underline dark:text-brand-400";

export const GGP_TILE =
  "flex flex-col rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]";

export const GGP_TILE_LABEL =
  "text-head-md-desc text-gray-600 dark:text-gray-400";

export const GGP_TILE_VALUE =
  "text-head-lg mt-1 font-semibold tabular-nums text-gray-900 dark:text-white";

export const GGP_TILE_FOOT =
  "text-head-sm-desc mt-auto pt-2 text-gray-600 dark:text-gray-400";

export const GGP_EMPTY = "text-head-sm mt-4 text-gray-600 dark:text-gray-400";

export const GGP_HINT = "text-head-sm-desc text-amber-700 dark:text-amber-600";

export const GGP_NEGATIVE = "text-red-600 dark:text-red-500";
