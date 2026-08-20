"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightIcon } from "@/icons";
import { usePermissions } from "@/hooks/usePermissions";
import {
  DASHBOARD_INSIGHTS_EMPTY_MESSAGE,
  dashboardInsightsQueryOptions,
} from "@/lib/query/dashboardQueries";
import { canFetchForCountrySet } from "@/lib/rbac";
import type { DashboardInsightRangeValue } from "@/types/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { dashboardAlertSeverityClass } from "@/lib/dashboardAlertSeverity";

export function DashboardActionCenter({
  range = "30d",
}: {
  range?: DashboardInsightRangeValue;
}) {
  const { countrySet = "all" } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const { data, isLoading, isError, error } = useQuery({
    ...dashboardInsightsQueryOptions(range, countrySet),
  });

  if (!canFetch) {
    return (
      <p className="text-sm text-gray-500 dark:text-gray-400">
        {DASHBOARD_INSIGHTS_EMPTY_MESSAGE}
      </p>
    );
  }

  if (isLoading) {
    return (
      <div className="h-24 animate-pulse rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]" />
    );
  }

  if (isError || !data) {
    return (
      <p
        role="alert"
        className="border-error-200 bg-error-50 text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200 rounded-xl border px-4 py-3 text-sm"
      >
        {getApiErrorMessage(error, "Could not load operational alerts.")}
      </p>
    );
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-gray-900 sm:text-2xl dark:text-white">
            Action center
          </h2>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Conservative alerts backed by current database evidence.
          </p>
        </div>
        <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-700 dark:bg-gray-800 dark:text-gray-300">
          {data.alerts.length} active
        </span>
      </div>

      {data.alerts.length === 0 ? (
        <p className="border-success-200 bg-success-50 text-success-800 dark:border-success-800 dark:bg-success-950/30 dark:text-success-200 mt-4 rounded-xl border px-4 py-3 text-sm">
          No threshold-based action is required for this window.
        </p>
      ) : (
        <ul className="mt-4 grid gap-3 lg:grid-cols-2">
          {data.alerts.map((alert) => (
            <li key={alert.id}>
              <Link
                href={alert.href}
                className={`flex h-full items-start justify-between gap-3 rounded-xl border p-4 transition-opacity hover:opacity-90 ${dashboardAlertSeverityClass(alert.severity)}`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold tracking-wide uppercase">
                    {alert.category?.replace("-", " ") ?? "operations"} ·{" "}
                    {alert.severity}
                  </p>
                  <p className="mt-1 text-sm font-semibold">{alert.title}</p>
                  <p className="mt-1 text-sm opacity-80">{alert.body}</p>
                  {alert.evidence ? (
                    <p className="mt-2 text-xs font-medium opacity-75">
                      Evidence: {alert.evidence}
                    </p>
                  ) : null}
                </div>
                <ArrowRightIcon className="size-5 shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
