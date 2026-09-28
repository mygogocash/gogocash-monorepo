"use client";

import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import StatusTag from "@/components/ui/StatusTag";
import { useFeatureStatus } from "@/lib/api/featureStatusApi";

/**
 * Read-only list of the server switches admins run into (#2886), in plain
 * words, so an admin can tell a switched-off feature from a broken one.
 * Nothing here can be changed from admin; each switch is an engineering step.
 */
export default function FeatureStatusPanel() {
  const status = useFeatureStatus();

  if (status.isLoading) return <AdminTableSkeleton rows={4} />;
  if (status.isError) {
    return (
      <AdminQueryError
        title="Could not load feature status"
        onRetry={() => void status.refetch()}
      />
    );
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
        What admins can use on this environment today. These switches are set by
        engineering and cannot be changed here.
      </p>
      <ul className="mt-4 divide-y divide-gray-100 dark:divide-gray-800">
        {(status.data ?? []).map((feature) => (
          <li
            key={feature.key}
            className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
          >
            <div className="min-w-0">
              <p className="text-head-sm font-medium text-gray-900 dark:text-white">
                {feature.label}
              </p>
              {!feature.enabled ? (
                <p className="text-head-sm mt-0.5 text-gray-600 dark:text-gray-400">
                  {feature.whenOff}
                </p>
              ) : null}
            </div>
            <StatusTag
              className={
                feature.enabled
                  ? "dark:text-success-600 bg-green-100 text-green-800 dark:bg-green-900/40"
                  : "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300"
              }
            >
              {feature.enabled ? "Available" : "Not available yet"}
            </StatusTag>
          </li>
        ))}
      </ul>
    </section>
  );
}
