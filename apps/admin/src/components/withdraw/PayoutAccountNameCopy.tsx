"use client";

import CopyButton from "@/components/ui/CopyButton";

import { payoutAccountNameRows } from "./payoutAccountName";

export default function PayoutAccountNameCopy({
  accountName,
  compact = false,
}: {
  accountName: string | null | undefined;
  compact?: boolean;
}) {
  const rows = payoutAccountNameRows(accountName);
  const lineClass = compact
    ? "text-head-sm flex min-w-0 items-center gap-1"
    : "text-head-sm flex flex-wrap items-center gap-1 text-gray-900 dark:text-white";

  return (
    <>
      {rows.map((row) => (
        <p key={row.label} className={lineClass}>
          {compact ? (
            <>
              <span className="shrink-0 text-gray-600 dark:text-gray-400">
                {row.label}:
              </span>
              <span className="truncate font-medium text-gray-800 dark:text-white">
                {row.value}
              </span>
            </>
          ) : (
            `${row.label}: ${row.value}`
          )}
          {/* "N/A" is payoutAccountNameRows' stand-in for a missing name,
              not a name: nothing to copy (#9005, as the phone card). */}
          {row.value === "N/A" ? null : (
            <CopyButton value={row.value} title={row.copyTitle} />
          )}
        </p>
      ))}
    </>
  );
}
