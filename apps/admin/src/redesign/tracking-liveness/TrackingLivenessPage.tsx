"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useMemo, useRef, useState } from "react";

import PartnerListGuardPanel from "@/components/offer/PartnerListGuardPanel";
import { usePermissions } from "@/hooks/usePermissions";
import {
  getTrackingLivenessList,
  getTrackingLivenessRun,
  postTrackingLivenessCatalogProbe,
  postTrackingLivenessCatalogSync,
  postTrackingLivenessProbe,
  postTrackingLivenessRelink,
  postTrackingLivenessUnhide,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  InvolveTrackingHopClass,
  TrackingLivenessRow,
  TrackingLivenessRun,
} from "@/types/api";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import SideBySideCompare from "../ui/SideBySideCompare";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, {
  type SummaryTotal,
  type SummaryType,
} from "../ui/SummaryFrames";
import {
  brandTitle,
  hopFrameColor,
  hopLandingWords,
  isInvolveSource,
  LIVENESS_FRAME_HOPS,
  membersVisibility,
  offerIdLine,
  primaryRowAction,
  sortProblemsFirst,
  sourceLabel,
  sourceTone,
  summaryCount,
  type LivenessFrameHop,
} from "./livenessModel";

const QUERY_KEY = ["admin", "tracking-liveness", "redesign"] as const;
const PAGE_SIZE = 25;

/**
 * Page 42, Tracking liveness (#4230): catch brands whose tracking link no
 * longer lands on the shop. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=tracking-liveness.
 *
 * Boards: 1A four hop frames + list; 1B Sync the Involve catalog; 1C Re-link;
 * 1D Show again; 1E loading; 1F could not load. Partner probes cover Involve,
 * AccessTrade, Optimise and Impact (#4956); Relink and catalog sync stay
 * Involve-only on the server.
 */
export default function TrackingLivenessPage() {
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { role, canMutateGlobal } = usePermissions();
  const canMutate =
    canMutateGlobal && (role === "admin" || role === "super_admin");
  const isSuper = role === "super_admin";

  const [hopClass, setHopClass] = useState<string>(
    searchParams.get("hop_class") ?? "",
  );
  const [search, setSearch] = useState(searchParams.get("search") ?? "");
  const [page, setPage] = useState(1);
  const [runId, setRunId] = useState<string | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [relinkRow, setRelinkRow] = useState<TrackingLivenessRow | null>(null);
  const [showAgainRow, setShowAgainRow] = useState<TrackingLivenessRow | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const announcedRuns = useRef(new Set<string>());

  const listQuery = useQuery({
    queryKey: [...QUERY_KEY, hopClass, search, page],
    queryFn: () =>
      getTrackingLivenessList({
        page,
        limit: PAGE_SIZE,
        hop_class: hopClass || undefined,
        search: search || undefined,
      }),
  });

  const runQuery = useQuery({
    queryKey: [...QUERY_KEY, "run", runId],
    queryFn: async () => {
      const data = await getTrackingLivenessRun(runId!);
      if (
        (data.status === "succeeded" || data.status === "failed") &&
        !announcedRuns.current.has(data._id)
      ) {
        announcedRuns.current.add(data._id);
        void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        if (data.status === "failed") {
          setActionError(data.error_code || "Tracking job failed");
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
  const runBusy = run?.status === "queued" || run?.status === "running";

  const probeAll = useMutation({
    mutationFn: postTrackingLivenessCatalogProbe,
    onSuccess: (res) => {
      setActionError(null);
      setRunId(res.run_id);
    },
    onError: (err) => setActionError(getApiErrorMessage(err)),
  });
  const syncCatalog = useMutation({
    mutationFn: postTrackingLivenessCatalogSync,
    onSuccess: (res) => {
      setSyncOpen(false);
      setActionError(null);
      setRunId(res.run_id);
    },
    onError: (err) => setActionError(getApiErrorMessage(err)),
  });
  const probeOne = useMutation({
    mutationFn: postTrackingLivenessProbe,
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (err) => setActionError(getApiErrorMessage(err)),
  });
  const relinkOne = useMutation({
    mutationFn: postTrackingLivenessRelink,
    onSuccess: () => {
      setRelinkRow(null);
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (err) => setActionError(getApiErrorMessage(err)),
  });
  const unhideOne = useMutation({
    mutationFn: (id: string) => postTrackingLivenessUnhide(id),
    onSuccess: () => {
      setShowAgainRow(null);
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (err) => setActionError(getApiErrorMessage(err)),
  });

  const summary = listQuery.data?.summary;
  const rows = useMemo(
    () => sortProblemsFirst(listQuery.data?.data ?? []),
    [listQuery.data?.data],
  );
  const total = listQuery.data?.total ?? 0;

  const hiddenCount = summaryCount(summary, "unavailable_count");
  const totals: SummaryTotal[] = [
    {
      label: "Hidden from members",
      value: hiddenCount,
      unit: hiddenCount === 1 ? "brand" : "brands",
      foot: "Paused or moved links stay off the shop until an admin acts.",
    },
  ];

  const frames: SummaryType[] = LIVENESS_FRAME_HOPS.map((hop) => {
    const count = summaryCount(summary, hop);
    const words = hopLandingWords(hop);
    return {
      key: hop,
      label: words,
      color: hopFrameColor(hop),
      value: count,
      unit: count === 1 ? "brand" : "brands",
      title: `Show only: ${words}`,
      pressedTitle: "Show every brand",
    };
  });

  const columns = useMemo(
    () =>
      buildColumns({
        canMutate,
        onRelink: setRelinkRow,
        onShowAgain: setShowAgainRow,
        onProbe: (id) => probeOne.mutate(id),
      }),
    [canMutate, probeOne],
  );

  let body;
  if (listQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading tracking liveness"
      />
    );
  } else if (listQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="tracking liveness"
        reason={getApiErrorMessage(
          listQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void listQuery.refetch()}
      />
    );
  } else {
    body = (
      <>
        <SummaryFrames
          totals={totals}
          types={frames}
          typeMinWidth={180}
          pressedKey={hopClass || null}
          onToggle={(key) => {
            setPage(1);
            setHopClass((current) => (current === key ? "" : key));
          }}
        />
        <FilterBar
          searchLabel="Search brands"
          searchPlaceholder="Brand name or offer id"
          searchValue={search}
          onSearchChange={(value) => {
            setPage(1);
            setSearch(value);
          }}
        />
        {rows.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No brands match"
            text="Clear the hop filter or search to see every brand again."
          />
        ) : (
          <DataTable
            title="Tracking liveness"
            columns={columns}
            rows={rows}
            rowKey={(row) => row._id}
            minWidth={960}
            density="list"
            pager={{
              page,
              pageSize: PAGE_SIZE,
              total,
              onPageChange: setPage,
            }}
          />
        )}
      </>
    );
  }

  const lastProbe =
    typeof summary?.last_catalog_probe_at === "string"
      ? summary.last_catalog_probe_at
      : null;

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-6">
      <PageHeader
        title="Tracking liveness"
        icon="pulse"
        tile="warning"
        subtitle={
          <>
            Catch brands whose tracking link no longer lands on the shop, so
            members are never sent to a dead page. Involve, AccessTrade,
            Optimise and Impact links are tested.
            {lastProbe ? (
              <>
                {" "}
                Last catalog test{" "}
                <DateTimeCell value={lastProbe} variant="line" />.
              </>
            ) : null}
          </>
        }
        actions={
          canMutate ? (
            <span className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="header"
                disabled={probeAll.isPending}
                onClick={() => probeAll.mutate()}
              >
                Test every link
              </Button>
              {isSuper ? (
                <Button
                  variant="primary"
                  size="header"
                  onClick={() => {
                    setActionError(null);
                    setSyncOpen(true);
                  }}
                >
                  Sync the Involve catalog
                </Button>
              ) : null}
            </span>
          ) : undefined
        }
      />

      {runBusy && run ? (
        <Notice tone="rule">
          {runKindLabel(run.kind)}: {run.completed} of {run.total} done.
        </Notice>
      ) : null}

      {actionError ? (
        <Notice tone="rule">Could not finish. {actionError}</Notice>
      ) : null}

      <PartnerListGuardPanel />

      {body}

      <ConfirmDialog
        open={syncOpen}
        title="Sync the Involve catalog?"
        consequence="This takes about five minutes. Brands whose Involve link is paused get hidden from members."
        confirmLabel="Sync the Involve catalog"
        tone="danger"
        busy={syncCatalog.isPending}
        error={
          syncCatalog.isError ? getApiErrorMessage(syncCatalog.error) : null
        }
        onConfirm={() => syncCatalog.mutate()}
        onCancel={() => setSyncOpen(false)}
      />

      {relinkRow ? (
        <div className="border-ggc-line rounded-ggc-xl flex flex-col gap-4 border p-4">
          <RelinkCompare row={relinkRow} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={relinkOne.isPending}
              onClick={() => setRelinkRow(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={relinkOne.isPending}
              onClick={() => relinkOne.mutate(relinkRow._id)}
            >
              Re-link this brand
            </Button>
          </div>
          {relinkOne.isError ? (
            <Notice tone="rule">
              Could not re-link. {getApiErrorMessage(relinkOne.error)}
            </Notice>
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(showAgainRow)}
        title={
          showAgainRow
            ? `Show ${brandTitle(showAgainRow)} again?`
            : "Show this brand again?"
        }
        consequence="Members see this brand again. Only do this after you opened the tracking link yourself and it landed on the shop."
        confirmLabel="Show again"
        tone="primary"
        check="I opened this link myself and it landed on the shop"
        busy={unhideOne.isPending}
        error={unhideOne.isError ? getApiErrorMessage(unhideOne.error) : null}
        onConfirm={() => showAgainRow && unhideOne.mutate(showAgainRow._id)}
        onCancel={() => setShowAgainRow(null)}
      />
    </div>
  );
}

function RelinkCompare({ row }: { row: TrackingLivenessRow }) {
  const oldId = row.offer_id;
  const newId = row.remap_next_offer_id ?? row.provider_offer_id;
  return (
    <SideBySideCompare
      label="Compare the old and new tracking links"
      left={{ title: "Old link" }}
      right={{ title: "New link" }}
      rows={[
        {
          label: "Offer id",
          left: String(oldId),
          right: newId != null ? String(newId) : "—",
          same: false,
        },
        {
          label: "Where it lands",
          left: hopLandingWords(row.hop_class),
          right: "Lands on the shop",
          same: false,
        },
        {
          label: "Host",
          left: row.tracking_link_host || "—",
          right: row.hop_host || row.preview_host || "—",
        },
        {
          label: "Tested",
          left: "Partner moved the link",
          right: "Tested just now",
        },
      ]}
    />
  );
}

function runKindLabel(kind: TrackingLivenessRun["kind"]): string {
  switch (kind) {
    case "catalog_probe":
      return "Testing every link";
    case "catalog_sync":
      return "Syncing the Involve catalog";
    case "relink_scan":
      return "Scanning unique relinks";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function buildColumns({
  canMutate,
  onRelink,
  onShowAgain,
  onProbe,
}: {
  canMutate: boolean;
  onRelink: (row: TrackingLivenessRow) => void;
  onShowAgain: (row: TrackingLivenessRow) => void;
  onProbe: (id: string) => void;
}): DataTableColumn<TrackingLivenessRow>[] {
  return [
    {
      key: "brand",
      header: "Brand",
      width: "minmax(0, 1.4fr)",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-1">
          <TextCell strong>{brandTitle(row)}</TextCell>
          <StatusPill
            label={sourceLabel(row.source)}
            tone={sourceTone(row.source)}
            slim
          />
        </span>
      ),
    },
    {
      key: "ids",
      header: "Offer",
      width: "140px",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <IdCopy
            id={offerIdLine(row)}
            copyLabel={`Copy offer id ${offerIdLine(row)}`}
          />
          <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
            Merchant {row.merchant_id}
          </span>
        </span>
      ),
    },
    {
      key: "lands",
      header: "Where it lands",
      width: "minmax(0, 1.2fr)",
      cell: (row) => (
        <TextCell
          sub={
            row.hop_host || row.hop_error || row.tracking_link_host || undefined
          }
        >
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${hopDotClass(row.hop_class)}`}
            />
            {hopLandingWords(row.hop_class)}
          </span>
        </TextCell>
      ),
    },
    {
      key: "members",
      header: "Members",
      width: "110px",
      cell: (row) => {
        const visibility = membersVisibility(row.partner_availability);
        return (
          <StatusPill label={visibility.label} tone={visibility.tone} slim />
        );
      },
    },
    {
      key: "tested",
      header: "Last tested",
      width: "140px",
      cell: (row) =>
        row.hop_probed_at ? (
          <span className="flex min-w-0 flex-col items-start gap-0.5">
            <DateTimeCell value={row.hop_probed_at} />
            {row.applied_by_label ? (
              <span className="text-ggc-caption text-ggc-ink-faint">
                {row.applied_by_label}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="text-ggc-ink-muted">—</span>
        ),
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "120px",
      align: "end",
      cell: (row) => {
        if (!canMutate) {
          return <span className="text-ggc-ink-muted">View only</span>;
        }
        const action = primaryRowAction(row);
        if (action.kind === "relink") {
          if (!isInvolveSource(row.source)) {
            return (
              <span className="text-ggc-caption text-ggc-ink-faint">
                Waiting on the server
              </span>
            );
          }
          return (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Re-link ${brandTitle(row)}`}
              onClick={() => onRelink(row)}
            >
              Re-link
            </Button>
          );
        }
        if (action.kind === "show_again") {
          return (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Show again ${brandTitle(row)}`}
              onClick={() => onShowAgain(row)}
            >
              Show again
            </Button>
          );
        }
        return (
          <Button
            variant="text"
            size="sm"
            aria-label={`Test again ${brandTitle(row)}`}
            onClick={() => onProbe(row._id)}
          >
            Test again
          </Button>
        );
      },
    },
  ];
}

function hopDotClass(hop: InvolveTrackingHopClass): string {
  switch (hop) {
    case "merchant":
      return "bg-ggc-chart-green";
    case "paused_interstitial":
      return "bg-ggc-chart-gold";
    case "identity_remap":
      return "bg-ggc-chart-blue";
    case "never_probed":
      return "bg-ggc-chart-grey";
    case "unknown":
      return "bg-ggc-chart-red";
    default: {
      const _exhaustive: never = hop;
      return _exhaustive;
    }
  }
}

// Keep the frame hop type exported for tests that assert filter keys.
export type { LivenessFrameHop };
