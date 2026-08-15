"use client";

import { getKpiDefinition } from "@/data/executive/kpiDefinitions";
import React from "react";

export type ExecutiveKpiCardProps = {
  label: string;
  /**
   * Formatted value, or `null` when the API supplied no number. `null` renders
   * an explicit unavailable state — never `0` or `—`, which read as a
   * measurement of zero.
   */
  value: string | null;
  /** Required when `value` is null: says why there is no number. */
  unavailableReason?: string;
  sublabel?: string;
  deltaLabel?: string;
  /** Maps to `kpiDefinitions.ts` for the tooltip (name, why, API field path). */
  kpiId?: string;
};

export function ExecutiveKpiCard({
  label,
  value,
  unavailableReason,
  sublabel,
  deltaLabel,
  kpiId,
}: ExecutiveKpiCardProps) {
  const def = kpiId ? getKpiDefinition(kpiId) : undefined;
  const title = def
    ? `${def.name}\n\nWhy: ${def.whyItMatters}\n\nAPI field: ${def.apiField}`
    : undefined;

  return (
    <div
      className="rounded-xl border border-gray-200/90 bg-white p-4 shadow-sm ring-1 ring-gray-200/80 ring-inset dark:border-gray-800 dark:bg-gray-900/60 dark:ring-gray-700/80"
      title={title}
    >
      <p className="text-[11px] font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
        {label}
      </p>
      {value == null ? (
        <>
          <p className="mt-1.5 text-sm font-semibold text-gray-500 dark:text-gray-400">
            Unavailable
          </p>
          {unavailableReason ? (
            <p className="mt-1 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
              {unavailableReason}
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-1.5 font-mono text-xl font-semibold tracking-tight text-gray-950 tabular-nums dark:text-white">
          {value}
        </p>
      )}
      {sublabel ? (
        <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
          {sublabel}
        </p>
      ) : null}
      {deltaLabel ? (
        <p className="mt-2 text-xs font-medium text-gray-600 dark:text-gray-300">
          {deltaLabel}
        </p>
      ) : null}
    </div>
  );
}
