/**
 * Class strings for the campaign composer's in-app, approval and retract
 * sections. Only admin design-set text sizes and colours
 * (`src/lib/adminDesignSet.ts`), and every light surface carries its `dark:`
 * twin, so these sections pass the design-set, dark-pair and control-system
 * gates without baseline entries.
 */

export const LEGEND_CLASS =
  "text-head-sm font-medium text-gray-800 dark:text-gray-300";

export const TEXT_CLASS = "text-head-sm text-gray-800 dark:text-gray-300";

export const HINT_CLASS = "text-head-sm-desc text-gray-600 dark:text-gray-400";

export const OPTION_CLASS =
  "flex items-center gap-2 text-head-sm text-gray-800 dark:text-gray-300";

export const INPUT_CLASS =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-head-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white";

export const WARNING_BOX_CLASS =
  "rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-head-sm-desc text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-600";

export const ERROR_BOX_CLASS =
  "rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-head-sm text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300";

export const INSET_CLASS =
  "rounded-xl border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-white/[0.02]";
