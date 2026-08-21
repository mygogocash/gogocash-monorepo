import { type SelectHTMLAttributes } from "react";

/**
 * Sort-by dropdown — compact select with text-xs in the secondary (gray-500)
 * text color, a fixed 36px height, and 8px (px-2) gaps on the left and right.
 * Full width on a phone; auto width from `sm` up so it still grows with the title.
 */
export default function SortByDropdown({
  className = "",
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`h-9 w-full max-w-full min-w-0 rounded-lg border border-gray-300 bg-white px-2 text-xs text-gray-500 sm:w-auto dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400 ${className}`}
      {...props}
    />
  );
}
