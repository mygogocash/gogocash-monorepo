"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import {
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

import PartnerListGuardPanel from "@/components/offer/PartnerListGuardPanel";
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
import Dialog from "../ui/Dialog";
import ErrorLine from "../ui/ErrorLine";
import FilterBar from "../ui/FilterBar";
import FormField from "../ui/FormField";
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
} from "./livenessModel";
import { useDebouncedState } from "../member/useDebounced";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";

const QUERY_KEY = ["admin", "tracking-liveness", "redesign"] as const;

/** The page-level actions whose failure the page's own error line draws, and how to send each again. */
type PageAction =
  | { kind: "probeAll" }
  | { kind: "scanRelink" }
  | { kind: "probeOne"; id: string };

type ActionFailure = { error: unknown; action: PageAction };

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
  const [searchInput, setSearchInput] = useState(
    searchParams.get("search") ?? "",
  );
  // GET /admin/tracking-liveness allows 60 reads a minute: the list reads once
  // typing pauses, not once per key (#5812 review r3, L2).
  const [search, settleSearch] = useDebouncedState(searchInput.trim());
  const [page, setPage] = useState(1);
  // A new search starts at page 1.
  const [searched, setSearched] = useState(search);
  if (searched !== search) {
    setSearched(search);
    setPage(1);
  }
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [runId, setRunId] = useState<string | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [relinkRow, setRelinkRow] = useState<TrackingLivenessRow | null>(null);
  // #5474: the classic page's Override unhide and Clear override (Super Admin).
  const [overrideRow, setOverrideRow] = useState<TrackingLivenessRow | null>(
    null,
  );
  const [clearRow, setClearRow] = useState<TrackingLivenessRow | null>(null);
  const [showAgainRow, setShowAgainRow] = useState<TrackingLivenessRow | null>(
    null,
  );
  const [actionFailure, setActionFailure] = useState<ActionFailure | null>(
    null,
  );
  // A tracking job that ended failed: the job's own code, not a failed request.
  const [runFailure, setRunFailure] = useState<string | null>(null);
  const announcedRuns = useRef(new Set<string>());
  // Sent again as it was typed when the kit's Try again runs.
  const overrideReason = useRef("");

  const listQuery = useQuery({
    queryKey: [...QUERY_KEY, hopClass, search, page, pageSize],
    queryFn: () =>
      getTrackingLivenessList({
        page,
        limit: pageSize,
        hop_class: hopClass || undefined,
        search: search || undefined,
      }),
    // A new frame, search, page or size keeps the frames, the search box and
    // the table drawn while it loads, so focus stays where the admin was
    // (#5812 review r2 L2).
    placeholderData: keepPreviousData,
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
          setRunFailure(data.error_code || "Tracking job failed");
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
      clearFailures();
      setRunId(res.run_id);
    },
    onError: (error) => failAction({ error, action: { kind: "probeAll" } }),
  });
  // #5474: the classic page's Scan unique relinks, kept through the switch.
  const scanRelink = useMutation({
    mutationFn: postTrackingLivenessRelinkScan,
    onSuccess: (res) => {
      clearFailures();
      setRunId(res.run_id);
    },
    onError: (error) => failAction({ error, action: { kind: "scanRelink" } }),
  });
  const syncCatalog = useMutation({
    mutationFn: postTrackingLivenessCatalogSync,
    onSuccess: (res) => {
      setSyncOpen(false);
      clearFailures();
      setRunId(res.run_id);
    },
  });
  const probeOne = useMutation({
    mutationFn: postTrackingLivenessProbe,
    onSuccess: () => {
      clearFailures();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error, id) =>
      failAction({ error, action: { kind: "probeOne", id } }),
  });
  const relinkOne = useMutation({
    mutationFn: postTrackingLivenessRelink,
    onSuccess: () => {
      setRelinkRow(null);
      clearFailures();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const overrideOne = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      postTrackingLivenessUnhide(id, { override: true, reason }),
    onSuccess: () => {
      setOverrideRow(null);
      clearFailures();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const clearOne = useMutation({
    mutationFn: (id: string) => postTrackingLivenessClearOverride(id),
    onSuccess: () => {
      setClearRow(null);
      clearFailures();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const unhideOne = useMutation({
    mutationFn: (id: string) => postTrackingLivenessUnhide(id),
    onSuccess: () => {
      setShowAgainRow(null);
      clearFailures();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  function clearFailures() {
    setActionFailure(null);
    setRunFailure(null);
  }

  function failAction(failure: ActionFailure) {
    setRunFailure(null);
    setActionFailure(failure);
  }

  function sendAgain(action: PageAction) {
    switch (action.kind) {
      case "probeAll":
        probeAll.mutate();
        return;
      case "scanRelink":
        scanRelink.mutate();
        return;
      case "probeOne":
        probeOne.mutate(action.id);
        return;
      default: {
        const _exhaustive: never = action;
        return _exhaustive;
      }
    }
  }

  function retryFailedAction() {
    if (!actionFailure) return;
    const { action } = actionFailure;
    setActionFailure(null);
    sendAgain(action);
  }

  function readAgain() {
    void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  }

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
        isSuper,
        onRelink: (row) => {
          relinkOne.reset();
          setRelinkRow(row);
        },
        onShowAgain: (row) => {
          unhideOne.reset();
          setShowAgainRow(row);
        },
        onProbe: (id) => probeOne.mutate(id),
        onOverride: (row) => {
          overrideOne.reset();
          setOverrideRow(row);
        },
        onClearOverride: (row) => {
          clearOne.reset();
          setClearRow(row);
        },
      }),
    [canMutate, isSuper, probeOne, overrideOne, clearOne, relinkOne, unhideOne],
  );

  // The list stays on the page while a later read fails: the page's one line
  // (below) says so, and the list is never replaced by it.
  let body: ReactNode = null;
  if (listQuery.data == null) {
    if (listQuery.isPending || listQuery.isFetching) {
      body = (
        <StateBlock
          variant="loading"
          shape="rows"
          count={5}
          label="Loading tracking liveness"
        />
      );
    }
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
          searchValue={searchInput}
          onSearchChange={setSearchInput}
        />
        {rows.length === 0 && listQuery.isPlaceholderData ? (
          // The last answer had no brands; it is not this read's answer.
          <StateBlock
            variant="loading"
            shape="rows"
            count={5}
            label="Loading tracking liveness"
          />
        ) : rows.length === 0 && (hopClass || search) ? (
          <StateBlock
            variant="empty"
            title="No brands match"
            text="Clear the hop filter or search to see every brand again."
            onClearFilters={() => {
              setPage(1);
              setHopClass("");
              setSearchInput("");
              // Settled at once: no read goes out with the old search.
              settleSearch("");
            }}
          />
        ) : rows.length === 0 ? (
          // Nothing filtered: Clear filters would change nothing (#5812 review M4).
          <StateBlock variant="empty" title="No brands yet" />
        ) : (
          <DataTable
            title="Tracking liveness"
            columns={columns}
            rows={rows}
            rowKey={(row) => row._id}
            minWidth={960}
            density="list"
            stacked={{
              title: (row) => brandTitle(row),
              // One brand name on two offers: the offer ID tells them apart.
              tieBreak: (row) => `offer ${offerIdLine(row)}`,
              status: "members",
              facts: ["ids", "lands", "tested"],
              action: "action",
              // The page's h1 is the only heading above the list.
              headingLevel: 2,
            }}
            pager={{
              page,
              pageSize: pageSize,
              total,
              onPageChange: setPage,
              onPageSizeChange: (size: number) => {
                setPageSize(size);
                setPage(1);
              },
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
    <PageContainer width="wide">
      <PageHeader
        title="Tracking liveness"
        icon="trackingLiveness"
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
              <Button
                variant="secondary"
                size="header"
                disabled={scanRelink.isPending}
                onClick={() => scanRelink.mutate()}
              >
                Scan unique relinks
              </Button>
              {isSuper ? (
                <Button
                  variant="primary"
                  size="header"
                  onClick={() => {
                    clearFailures();
                    syncCatalog.reset();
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

      {runFailure ? (
        <Notice tone="rule">Could not finish. {runFailure}</Notice>
      ) : null}

      {/* Stays mounted for the page's life, as the kit asks. This page is the
          list, so there is no parent listHref. */}
      <ErrorLine
        error={actionFailure?.error ?? null}
        op="write"
        about="Could not finish this action."
        onRetry={retryFailedAction}
        onCheck={readAgain}
        onReload={readAgain}
      />

      <ErrorLine
        error={listQuery.isError ? listQuery.error : null}
        op="read"
        about="Could not load tracking liveness."
        onRetry={() => void listQuery.refetch()}
        onReload={() => void listQuery.refetch()}
      />

      <PartnerListGuardPanel />

      {body}

      <ConfirmDialog
        open={syncOpen}
        title="Sync the Involve catalog?"
        consequence="This takes about five minutes. Brands whose Involve link is paused get hidden from members."
        confirmLabel="Sync the Involve catalog"
        tone="danger"
        busy={syncCatalog.isPending}
        failure={
          <ErrorLine
            error={syncCatalog.error}
            op="write"
            about="Could not sync the Involve catalog."
            onRetry={() => syncCatalog.mutate()}
            onCheck={readAgain}
            onReload={readAgain}
          />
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
          <ErrorLine
            error={relinkOne.error}
            op="write"
            about="Could not re-link this brand."
            onRetry={() => relinkOne.mutate(relinkRow._id)}
            onCheck={readAgain}
            onReload={readAgain}
          />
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
        failure={
          <ErrorLine
            error={unhideOne.error}
            op="write"
            about="Could not show this brand again."
            onRetry={() => showAgainRow && unhideOne.mutate(showAgainRow._id)}
            onCheck={readAgain}
            onReload={readAgain}
          />
        }
        onConfirm={() => showAgainRow && unhideOne.mutate(showAgainRow._id)}
        onCancel={() => setShowAgainRow(null)}
      />

      {overrideRow ? (
        <OverrideUnhideDialog
          row={overrideRow}
          busy={overrideOne.isPending}
          failure={
            <ErrorLine
              error={overrideOne.error}
              op="write"
              about="Could not keep this brand serving."
              onRetry={() =>
                overrideOne.mutate({
                  id: overrideRow._id,
                  reason: overrideReason.current,
                })
              }
              onCheck={readAgain}
              onReload={readAgain}
            />
          }
          onConfirm={(reason) => {
            overrideReason.current = reason;
            overrideOne.mutate({ id: overrideRow._id, reason });
          }}
          onCancel={() => setOverrideRow(null)}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(clearRow)}
        title={
          clearRow
            ? `Clear the override on ${brandTitle(clearRow)}?`
            : "Clear the override?"
        }
        consequence="The brand goes back to the automatic rule: if the partner still pauses the link or drops it from the feed, it is hidden from members again."
        confirmLabel="Clear override"
        tone="primary"
        busy={clearOne.isPending}
        failure={
          <ErrorLine
            error={clearOne.error}
            op="write"
            about="Could not clear this override."
            onRetry={() => clearRow && clearOne.mutate(clearRow._id)}
            onCheck={readAgain}
            onReload={readAgain}
          />
        }
        onConfirm={() => clearRow && clearOne.mutate(clearRow._id)}
        onCancel={() => setClearRow(null)}
      />
    </PageContainer>
  );
}

/** The most an override reason may be short of: the classic page's rule. */
const OVERRIDE_REASON_MIN = 20;

/**
 * Override unhide (#5474, from the classic page): keeps serving a brand the
 * partner still pauses or drops, with a reason of at least 20 characters that
 * the server saves. Drawn in the kit Dialog; Override unhide stays off until
 * the trimmed reason is long enough.
 */
function OverrideUnhideDialog({
  row,
  busy,
  failure,
  onConfirm,
  onCancel,
}: {
  row: TrackingLivenessRow;
  busy: boolean;
  failure: ReactNode;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();
  const short = trimmed.length < OVERRIDE_REASON_MIN;
  return (
    <Dialog
      title={`Keep serving ${brandTitle(row)}?`}
      subtitle="This keeps the brand visible to members even if the partner still pauses the link or drops it from the feed."
      busy={busy}
      onClose={onCancel}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy || short}
            onClick={() => {
              if (!busy && !short) onConfirm(trimmed);
            }}
          >
            Override unhide
          </Button>
        </>
      }
    >
      <FormField
        as="textarea"
        label="Reason"
        help={`At least ${OVERRIDE_REASON_MIN} characters (${Math.min(trimmed.length, OVERRIDE_REASON_MIN)} of ${OVERRIDE_REASON_MIN}). Saved with the override.`}
        helpTone="faint"
        value={reason}
        disabled={busy}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
          setReason(event.target.value)
        }
      />
      {failure}
    </Dialog>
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
  isSuper,
  onRelink,
  onShowAgain,
  onProbe,
  onOverride,
  onClearOverride,
}: {
  canMutate: boolean;
  isSuper: boolean;
  onOverride: (row: TrackingLivenessRow) => void;
  onClearOverride: (row: TrackingLivenessRow) => void;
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
      width: "150px",
      align: "end",
      cell: (row) => {
        const primary = primaryActionCell(row);
        // #5474: the classic page's Super Admin row actions.
        const override =
          isSuper &&
          canMutate &&
          row.partner_availability === "unavailable" &&
          row.hop_class === "paused_interstitial";
        const clear = isSuper && canMutate && row.skip_auto_hide;
        if (!override && !clear) return primary;
        return (
          <span className="flex flex-col items-end gap-1">
            {primary}
            {override ? (
              <Button
                variant="text"
                size="sm"
                aria-label={`Override unhide ${brandTitle(row)}`}
                onClick={() => onOverride(row)}
              >
                Override unhide
              </Button>
            ) : null}
            {clear ? (
              <Button
                variant="text"
                size="sm"
                aria-label={`Clear override ${brandTitle(row)}`}
                onClick={() => onClearOverride(row)}
              >
                Clear override
              </Button>
            ) : null}
          </span>
        );
      },
    },
  ];

  function primaryActionCell(row: TrackingLivenessRow) {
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
  }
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
