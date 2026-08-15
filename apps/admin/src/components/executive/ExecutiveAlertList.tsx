"use client";

import Link from "next/link";
import React from "react";
import { ArrowRightIcon } from "@/icons";
import { dashboardAlertSeverityClass } from "@/lib/dashboardAlertSeverity";
import type { DashboardAlert } from "@/types/api";

type Props = {
  /** `alerts[]` straight off `GET /admin/dashboard/insights`. */
  alerts: DashboardAlert[];
  title?: string;
};

/**
 * Renders the API's own alerts. It previously rendered a hand-written list with
 * invented timestamps; the response already carries threshold-backed alerts with
 * evidence strings and a destination, so those are what appear here.
 */
export function ExecutiveAlertList({
  alerts,
  title = "Risks & anomalies",
}: Props) {
  return (
    <div className="rounded-xl border border-gray-200/90 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-gray-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
          {title}
        </h3>
        <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold text-gray-700 dark:bg-gray-800 dark:text-gray-300">
          {alerts.length} active
        </span>
      </div>
      <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
        Threshold-based, backed by current database evidence.
      </p>
      {alerts.length === 0 ? (
        <p className="border-success-200 bg-success-50 text-success-800 dark:border-success-800 dark:bg-success-950/30 dark:text-success-200 mt-3 rounded-lg border px-3 py-2 text-sm">
          No threshold-based action is required for this window.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {alerts.map((alert) => (
            <li key={alert.id}>
              <Link
                href={alert.href}
                className={`flex items-start justify-between gap-3 rounded-lg border p-3 transition-opacity hover:opacity-90 ${dashboardAlertSeverityClass(alert.severity)}`}
              >
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold tracking-wide uppercase">
                    {alert.category?.replace("-", " ") ?? "operations"} ·{" "}
                    {alert.severity}
                  </p>
                  <p className="mt-0.5 text-sm font-medium">{alert.title}</p>
                  <p className="mt-1 text-xs leading-relaxed opacity-80">
                    {alert.body}
                  </p>
                  {alert.evidence ? (
                    <p className="mt-1.5 text-xs font-medium opacity-75">
                      Evidence: {alert.evidence}
                    </p>
                  ) : null}
                  {alert.metric ? (
                    <p className="mt-1 font-mono text-[10px] opacity-70">
                      {alert.metric}
                      {alert.deltaPct != null ? ` · ${alert.deltaPct}%` : ""}
                    </p>
                  ) : null}
                </div>
                <ArrowRightIcon className="size-4 shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
