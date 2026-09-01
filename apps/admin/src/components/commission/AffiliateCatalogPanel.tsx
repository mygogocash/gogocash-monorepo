"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import toast from "react-hot-toast";

import {
  getAffiliateCatalogCoverage,
  postAffiliateSyncOffers,
} from "@/lib/api/adminModulesApi";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import Button from "@/components/ui/button/Button";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import { brandsListHref } from "@/lib/offerStatusFilter";
import type {
  AffiliateCatalogSourceCoverage,
  AffiliateSyncProviderResult,
} from "@/types/api";

const COVERAGE_QUERY_KEY = ["admin", "affiliate-catalog-coverage"];

function syncToast(results: AffiliateSyncProviderResult[]): string {
  const bits = results.map((row) => {
    if (row.status === "upserted") {
      return `${row.source} upserted ${row.upserted}`;
    }
    if (row.status === "skipped") {
      return `${row.source} skipped (credentials missing on this process)`;
    }
    return `${row.source} failed: ${row.error}`;
  });
  return `${bits.join(". ")}. New partner rows stay Awaiting review until you approve them on Brands.`;
}

function coverageLoadError(error: unknown): string {
  const status =
    error && typeof error === "object" && "status" in error
      ? Number((error as { status?: unknown }).status)
      : error && typeof error === "object" && "response" in error
        ? Number(
            (error as { response?: { status?: unknown } }).response?.status,
          )
        : 0;
  const message = getApiErrorMessage(error);
  return Number.isFinite(status) && status > 0
    ? `HTTP ${status}: ${message}`
    : message;
}

export default function AffiliateCatalogPanel() {
  const queryClient = useQueryClient();
  const { apiRole } = usePermissions();
  const canSync = apiRole === "superadmin";

  const coverageQuery = useQuery({
    queryKey: COVERAGE_QUERY_KEY,
    queryFn: getAffiliateCatalogCoverage,
    staleTime: 30_000,
  });

  const sync = useMutation({
    mutationFn: postAffiliateSyncOffers,
    onSuccess: (data) => {
      queryClient.setQueryData(COVERAGE_QUERY_KEY, data.coverage);
      const failed = data.providers.some((row) => row.status === "failed");
      const message = syncToast(data.providers);
      if (failed) toast.error(message);
      else toast.success(message);
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error));
    },
  });

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Affiliate catalogues
          </h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            Shop Now only shows approved rows. AccessTrade and Optimise land as
            Awaiting review after a sync — approve them on{" "}
            <Link
              href={brandsListHref("pending_review")}
              className="text-brand-700 dark:text-brand-300 underline-offset-2 hover:underline"
            >
              Brands
            </Link>
            . Sync runs on the API, where publisher credentials already live.
          </p>
        </div>
        {canSync ? (
          <Button
            type="button"
            size="sm"
            disabled={sync.isPending}
            onClick={() => sync.mutate()}
          >
            {sync.isPending ? "Syncing…" : "Sync catalogues"}
          </Button>
        ) : null}
      </div>

      {coverageQuery.isLoading ? (
        <div className="mt-4">
          <AdminTableSkeleton rows={4} />
        </div>
      ) : coverageQuery.isError ? (
        <div className="mt-4">
          <AdminQueryError message={coverageLoadError(coverageQuery.error)} />
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-xs tracking-wide text-gray-500 uppercase dark:border-gray-800">
                <th className="py-2 pr-4 font-semibold">Network</th>
                <th className="py-2 pr-4 font-semibold">On this API</th>
                <th className="py-2 pr-4 font-semibold">Approved</th>
                <th className="py-2 pr-4 font-semibold">Awaiting review</th>
                <th className="py-2 pr-4 font-semibold">Total</th>
                <th className="py-2 font-semibold">Last synced</th>
              </tr>
            </thead>
            <tbody>
              {(coverageQuery.data ?? []).map((row) => (
                <CoverageRow key={row.source} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CoverageRow({ row }: { row: AffiliateCatalogSourceCoverage }) {
  return (
    <tr className="border-b border-gray-100 dark:border-gray-800">
      <td className="py-2 pr-4 font-medium text-gray-900 dark:text-white">
        {row.source}
      </td>
      <td className="py-2 pr-4 text-gray-700 dark:text-gray-300">
        {row.enabled ? "credentials set" : "missing knobs"}
      </td>
      <td className="py-2 pr-4 tabular-nums">{row.approved}</td>
      <td className="py-2 pr-4 tabular-nums">{row.pending_review}</td>
      <td className="py-2 pr-4 tabular-nums">{row.total}</td>
      <td className="py-2 text-gray-600 dark:text-gray-400">
        {row.last_synced_at
          ? new Date(row.last_synced_at)
              .toISOString()
              .replace("T", " ")
              .slice(0, 16)
          : "never"}
      </td>
    </tr>
  );
}
