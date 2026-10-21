"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import toast from "react-hot-toast";

import ConfirmDialog from "@/components/common/ConfirmDialog";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import PartnerListGuardPanel from "@/components/offer/PartnerListGuardPanel";
import TrackingHopBadge from "@/components/offer/TrackingHopBadge";
import { usePermissions } from "@/hooks/usePermissions";
import {
  getTrackingLivenessList,
  getTrackingLivenessRun,
  postTrackingLivenessCatalogProbe,
  postTrackingLivenessCatalogSync,
  postTrackingLivenessClearOverride,
  postTrackingLivenessProbe,
  postTrackingLivenessRelink,
  postTrackingLivenessRelinkScan,
  postTrackingLivenessUnhide,
} from "@/lib/api/adminModulesApi";
import { catalogueHiddenReasonText } from "@/lib/catalogueHiddenReason";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  InvolveTrackingHopClass,
  TrackingLivenessRow,
  TrackingLivenessRun,
} from "@/types/api";

const QUERY_KEY = ["admin", "tracking-liveness"] as const;
const announcedRuns = new Set<string>();

function formatUtc(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Never";
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

function catalogIds(row: TrackingLivenessRow): string {
  if (row.provider_offer_id && row.provider_offer_id !== row.offer_id) {
    return `${row.offer_id} → ${row.provider_offer_id}`;
  }
  return String(row.offer_id);
}

export default function TrackingLivenessClient() {
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { role } = usePermissions();
  const canMutate = role === "admin" || role === "super_admin";
  const isSuper = role === "super_admin";

  const [hopClass, setHopClass] = useState<string>(
    searchParams.get("hop_class") ?? "",
  );
  const [availability, setAvailability] = useState<string>(
    searchParams.get("partner_availability") ?? "",
  );
  const [search, setSearch] = useState(searchParams.get("search") ?? "");
  const [page, setPage] = useState(1);
  const [runId, setRunId] = useState<string | null>(null);
  const [relinkRow, setRelinkRow] = useState<TrackingLivenessRow | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [overrideRow, setOverrideRow] = useState<TrackingLivenessRow | null>(
    null,
  );
  const [overrideReason, setOverrideReason] = useState("");

  const listQuery = useQuery({
    queryKey: [...QUERY_KEY, hopClass, availability, search, page],
    queryFn: () =>
      getTrackingLivenessList({
        page,
        limit: 100,
        hop_class: hopClass || undefined,
        partner_availability: availability || undefined,
        search: search || undefined,
      }),
  });

  const runQuery = useQuery({
    queryKey: [...QUERY_KEY, "run", runId],
    queryFn: async () => {
      const data = await getTrackingLivenessRun(runId!);
      if (
        (data.status === "succeeded" || data.status === "failed") &&
        !announcedRuns.has(data._id)
      ) {
        announcedRuns.add(data._id);
        void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        if (data.status === "succeeded") {
          toast.success(`${data.kind.replace("_", " ")} finished`);
        } else {
          toast.error(data.error_code || "Tracking job failed");
        }
      }
      return data;
    },
    enabled: Boolean(runId),
    refetchInterval: (query) => {
      const status = (query.state.data as TrackingLivenessRun | undefined)
        ?.status;
      return status === "queued" || status === "running" ? 2000 : false;
    },
  });

  const run = runQuery.data;

  const probeAll = useMutation({
    mutationFn: postTrackingLivenessCatalogProbe,
    onSuccess: (res) => setRunId(res.run_id),
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });
  const scanRelink = useMutation({
    mutationFn: postTrackingLivenessRelinkScan,
    onSuccess: (res) => setRunId(res.run_id),
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });
  const syncCatalog = useMutation({
    mutationFn: postTrackingLivenessCatalogSync,
    onSuccess: (res) => {
      setSyncOpen(false);
      setRunId(res.run_id);
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });
  const probeOne = useMutation({
    mutationFn: postTrackingLivenessProbe,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success("Hop probed");
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });
  const relinkOne = useMutation({
    mutationFn: postTrackingLivenessRelink,
    onSuccess: () => {
      setRelinkRow(null);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success("Tracking identity moved on this brand card");
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });
  const unhideOne = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body?: { override?: boolean; reason?: string };
    }) => postTrackingLivenessUnhide(id, body),
    onSuccess: () => {
      setOverrideRow(null);
      setOverrideReason("");
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success("Shop unhidden");
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });
  const clearOverride = useMutation({
    mutationFn: postTrackingLivenessClearOverride,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success("Override cleared");
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });

  const summary = listQuery.data?.summary;
  const rows = listQuery.data?.data ?? [];
  const runStuck = useMemo(() => {
    if (!run || (run.status !== "queued" && run.status !== "running")) {
      return false;
    }
    const marker = run.progressed_at ?? run.started_at;
    const started = marker ? Date.parse(marker) : Number.NaN;
    return (
      Number.isFinite(started) && runQuery.dataUpdatedAt - started > 2 * 60_000
    );
  }, [run, runQuery.dataUpdatedAt]);

  if (listQuery.isError) {
    return (
      <AdminQueryError
        title="Could not load tracking liveness"
        message={getApiErrorMessage(listQuery.error)}
        onRetry={() => {
          void listQuery.refetch();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-gray-900 dark:text-white">
            Tracking liveness
          </h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Last catalog probe:{" "}
            {formatUtc(
              typeof summary?.last_catalog_probe_at === "string"
                ? summary.last_catalog_probe_at
                : null,
            )}
          </p>
        </div>
        {canMutate ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="bg-brand-500 hover:bg-brand-600 rounded-lg px-3 py-2 text-sm font-medium text-white"
              onClick={() => probeAll.mutate()}
              disabled={probeAll.isPending}
            >
              Probe all Involve hops
            </button>
            <button
              type="button"
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium dark:border-gray-600"
              onClick={() => scanRelink.mutate()}
              disabled={scanRelink.isPending}
            >
              Scan unique relinks
            </button>
            {isSuper ? (
              <button
                type="button"
                className="rounded-lg border border-amber-400 px-3 py-2 text-sm font-medium text-amber-800 dark:text-amber-200"
                onClick={() => setSyncOpen(true)}
              >
                Sync Involve catalog
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {run && (run.status === "queued" || run.status === "running") ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
          {run.kind.replace("_", " ")} {run.status}: {run.completed}/{run.total}
          {runStuck
            ? " Worker may be down; check scheduler-ownership legacy_crons= on exactly one service / CRON_ENABLED."
            : null}
        </div>
      ) : null}

      {/* #3112: a partner list the short-list guard refused, and the super
          admin "accept this list" action. Renders nothing while none is. */}
      <PartnerListGuardPanel />

      <div className="flex flex-wrap gap-2 text-xs">
        {[
          ["Paused", summary?.paused_interstitial ?? 0],
          ["Remap", summary?.identity_remap ?? 0],
          ["Unknown", summary?.unknown ?? 0],
          ["Never probed", summary?.never_probed ?? 0],
          ["Merchant", summary?.merchant ?? 0],
          ["Hidden", summary?.unavailable_count ?? 0],
        ].map(([label, count]) => (
          <span
            key={String(label)}
            className="rounded-full bg-gray-100 px-3 py-1 font-medium text-gray-700 dark:bg-white/[0.02] dark:text-gray-200"
          >
            {label}: {count}
          </span>
        ))}
      </div>

      <div className="flex flex-wrap gap-3">
        <input
          value={search}
          onChange={(e) => {
            setPage(1);
            setSearch(e.target.value);
          }}
          placeholder="Search name or offer id"
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-transparent"
        />
        <select
          value={hopClass}
          onChange={(e) => {
            setPage(1);
            setHopClass(e.target.value);
          }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-transparent"
        >
          <option value="">All hop classes</option>
          <option value="paused_interstitial">Paused</option>
          <option value="identity_remap">Remap</option>
          <option value="unknown">Unknown</option>
          <option value="never_probed">Never probed</option>
          <option value="merchant">Merchant</option>
        </select>
        <select
          value={availability}
          onChange={(e) => {
            setPage(1);
            setAvailability(e.target.value);
          }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-transparent"
        >
          <option value="">All availability</option>
          <option value="available">Available</option>
          <option value="unavailable">Unavailable</option>
          <option value="unknown">Unknown</option>
        </select>
      </div>

      {listQuery.isPending ? (
        <AdminTableSkeleton />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-gray-200 dark:border-gray-800">
          <table className="min-w-full divide-y divide-gray-200 text-sm dark:divide-gray-800">
            <thead className="bg-gray-50 dark:bg-white/[0.02]">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Brand</th>
                <th className="px-4 py-3 text-left font-medium">Ids</th>
                <th className="px-4 py-3 text-left font-medium">Hop</th>
                <th className="px-4 py-3 text-left font-medium">
                  Availability
                </th>
                <th className="px-4 py-3 text-left font-medium">Last probe</th>
                <th className="px-4 py-3 text-left font-medium">Actor</th>
                <th className="px-4 py-3 text-left font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {rows.map((row) => (
                <tr key={row._id}>
                  <td className="px-4 py-3">
                    {row.offer_name_display || row.offer_name}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">
                    {catalogIds(row)}
                  </td>
                  <td className="px-4 py-3">
                    <TrackingHopBadge
                      hopClass={row.hop_class}
                      offerId={row.offer_id}
                    />
                  </td>
                  <td className="px-4 py-3">
                    {row.partner_availability}
                    {row.skip_auto_hide ? " (skip auto-hide)" : ""}
                    {catalogueHiddenReasonText(row) ? (
                      <div className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                        {catalogueHiddenReasonText(row)}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">{formatUtc(row.hop_probed_at)}</td>
                  <td className="px-4 py-3">{row.applied_by_label || "—"}</td>
                  <td className="px-4 py-3">
                    <RowActions
                      row={row}
                      canMutate={canMutate}
                      isSuper={isSuper}
                      onProbe={() => probeOne.mutate(row._id)}
                      onRelink={() => setRelinkRow(row)}
                      onUnhide={() => unhideOne.mutate({ id: row._id })}
                      onOverride={() => setOverrideRow(row)}
                      onClearOverride={() => clearOverride.mutate(row._id)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(relinkRow)}
        title="Keep this brand card?"
        description={
          relinkRow
            ? `Move tracking to Involve offer ${relinkRow.remap_next_offer_id ?? relinkRow.provider_offer_id ?? "the unique replacement"} / merchant ${relinkRow.provider_merchant_id ?? "—"}. Catalog offer_id stays ${relinkRow.offer_id}.`
            : undefined
        }
        confirmLabel="Apply unique relink"
        tone="default"
        busy={relinkOne.isPending}
        onConfirm={() => relinkRow && relinkOne.mutate(relinkRow._id)}
        onCancel={() => setRelinkRow(null)}
      />

      <ConfirmDialog
        isOpen={syncOpen}
        title="Sync the Involve catalog?"
        description="Also upserts commissions and can hide brands missing from the Involve feed."
        confirmLabel="Sync catalog"
        tone="danger"
        busy={syncCatalog.isPending}
        onConfirm={() => syncCatalog.mutate()}
        onCancel={() => setSyncOpen(false)}
      />

      {overrideRow ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 dark:bg-gray-900">
            <h2 className="text-lg font-semibold">Override unhide</h2>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              This keeps serving {overrideRow.offer_name} even if Involve still
              pauses the hop or drops it from the feed. Reason must be at least
              20 characters.
            </p>
            <textarea
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              className="mt-3 w-full rounded-lg border border-gray-300 p-2 text-sm dark:border-gray-600 dark:bg-transparent"
              rows={4}
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-lg px-3 py-2 text-sm"
                onClick={() => {
                  setOverrideRow(null);
                  setOverrideReason("");
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="bg-brand-500 rounded-lg px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                disabled={
                  overrideReason.trim().length < 20 || unhideOne.isPending
                }
                onClick={() =>
                  unhideOne.mutate({
                    id: overrideRow._id,
                    body: { override: true, reason: overrideReason.trim() },
                  })
                }
              >
                Override unhide
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function RowActions({
  row,
  canMutate,
  isSuper,
  onProbe,
  onRelink,
  onUnhide,
  onOverride,
  onClearOverride,
}: {
  row: TrackingLivenessRow;
  canMutate: boolean;
  isSuper: boolean;
  onProbe: () => void;
  onRelink: () => void;
  onUnhide: () => void;
  onOverride: () => void;
  onClearOverride: () => void;
}) {
  if (!canMutate) return <span className="text-gray-400">View only</span>;
  const hop = row.hop_class as InvolveTrackingHopClass;
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        className="text-brand-600 text-xs"
        onClick={onProbe}
      >
        Probe
      </button>
      {row.can_relink ? (
        <button
          type="button"
          className="text-xs text-sky-700 dark:text-sky-300"
          onClick={onRelink}
        >
          Apply unique relink
        </button>
      ) : null}
      {row.can_unhide && hop === "merchant" ? (
        <button
          type="button"
          className="text-xs text-emerald-700 dark:text-emerald-300"
          onClick={onUnhide}
        >
          Unhide
        </button>
      ) : null}
      {isSuper &&
      row.partner_availability === "unavailable" &&
      hop === "paused_interstitial" ? (
        <button
          type="button"
          className="text-xs text-amber-700 dark:text-amber-300"
          onClick={onOverride}
        >
          Override unhide
        </button>
      ) : null}
      {isSuper && row.skip_auto_hide ? (
        <button
          type="button"
          className="text-xs text-gray-600 dark:text-gray-400"
          onClick={onClearOverride}
        >
          Clear override
        </button>
      ) : null}
    </div>
  );
}
