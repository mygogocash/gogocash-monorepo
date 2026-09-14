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
          <CopyButton value={row.value} title={row.copyTitle} />
        </p>
      ))}
    </>
  );
}
