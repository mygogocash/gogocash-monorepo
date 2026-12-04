"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { Suspense, useEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getMissingOrders,
  getMissingOrderStats,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { presetRangeDates } from "@/lib/insightRange";
import { canFetchForCountrySet } from "@/lib/rbac";
import type { MissingOrderClaim } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import { formatDateTimeLine, formatMoney } from "../format";
import Button from "../ui/Button";
import CountBadge from "../ui/CountBadge";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import { distinctTitles } from "../ui/distinctTitles";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import MemberCell from "../ui/MemberCell";
import RangeToggle, { FILED_RANGES, type FiledRange } from "../ui/RangeToggle";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, {
  type SummaryTotal,
  type SummaryType,
} from "../ui/SummaryFrames";
import { useDebouncedState } from "../member/useDebounced";
import { useAddressView } from "../ui/useAddressView";
import ClaimPanel, { CLAIM_QUERY_ROOT } from "./ClaimPanel";
import {
  claimListHref,
  claimPageSizeParam,
  claimViewCorrection,
  PAGE_SIZE_KEY,
  parseClaimListView,
  parseClaimPageSize,
  parseLegacyClaimId,
} from "./claimAddress";
import {
  PARTNER_FILTER_OPTIONS,
  STAGE_FILTER_OPTIONS,
  STAGE_PILL,
  TRACKING_NOTE_TEXT,
  claimStage,
  partnerName,
  purchaseDay,
  stageCounts,
  stageFilterCaption,
  statusSub,
  trackingNote,
  type PartnerFilter,
  type StageFilter,
} from "./claimView";

const RANGE_PRESET = {
  "7D": "7d",
  "30D": "30d",
  "90D": "90d",
  All: "all",
} as const satisfies Record<FiledRange, string>;

const SEARCH_DEBOUNCE_MS = 300;

function claims(count: number) {
  return count === 1 ? "claim" : "claims";
}

/** The route's redesigned page; `useSearchParams` needs the boundary. */
export default function MissingConversionsRoute() {
  return (
    <Suspense
      fallback={
        <p role="status" className="text-ggc-body text-ggc-ink-muted m-0">
          Loading…
        </p>
      }
    >
      <MissingConversionsPage />
    </Suspense>
  );
}

/**
 * Missing conversions (redesign Page 5, #3512, #4371; board `Missing.dc.html`,
 * approved 15 Oct 2026). Members' claims for purchases that never tracked.
 * Same data, permissions and react-query keys as the old page; the only
 * write besides notes is the one-way submit tick in the claim panel, and
 * both need `brands:manage` (the API's submit and note routes), so a viewer
 * reads only.
 *
 * The list view lives in the address (#5707 S13): Status, Partner, Filed
 * in, Show, the page and the open claim. A link reproduces that view, and
 * Back closes a claim the admin opened. Search words stay out of the
 * address. An inbound `?search=` is kept until the applied words change,
 * and an inbound `?claim=<id>` is rewritten to `open` (#3132).
 */
function MissingConversionsPage() {
  const address = useAddressView();
  const view = parseClaimListView(address.params);
  const pageSize = parseClaimPageSize(address.params);
  const legacyClaim = parseLegacyClaimId(address.params.get("claim"));
  // `open` wins. A legacy `?claim=` opens on this render, before the effect
  // moves it to `open`. A claim that is not on this page stays open: the
  // panel loads it by id.
  const claimId = address.openId ?? legacyClaim;
  const { stage, partner, range } = view;
  const page = address.page;

  const { countrySet = "all", can } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const canWrite = can("brands:manage");
  const { data: session } = useSession();
  const adminName =
    session?.user?.name?.trim() || session?.user?.email?.trim() || null;

  const inboundSearch = address.params.get("search")?.trim() ?? "";
  const [searchInput, setSearchInput] = useState(inboundSearch);
  const [search, settleSearch] = useDebouncedState(
    searchInput.trim(),
    SEARCH_DEBOUNCE_MS,
  );
  const appliedSearch = useRef(inboundSearch);
  const { replace, openRecord, closeRecord } = address;

  // One rewrite for a sloppy or unknown filter, the default Show size, and
  // a legacy `claim` (moved to `open` only when nothing is open yet).
  useEffect(() => {
    const patch: Record<string, string | number | null> = {
      ...claimViewCorrection(address.params),
    };
    if (!address.openId && legacyClaim) patch.open = legacyClaim;
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, address.openId, legacyClaim, replace]);

  // A new applied search drops the page and the open claim, and any inbound
  // `?search=`. The words themselves are never written.
  useEffect(() => {
    if (search === appliedSearch.current) return;
    appliedSearch.current = search;
    replace({ search: null, page: null, open: null });
  }, [search, replace]);

  // eslint-disable-next-line react-hooks/purity -- the preset range is counted back from the current time
  const { from, to } = presetRangeDates(RANGE_PRESET[range], new Date());
  const ranged = range !== "All";

  const statsQ = useQuery({
    queryKey: [...CLAIM_QUERY_ROOT, "stats", countrySet],
    queryFn: getMissingOrderStats,
    enabled: canFetch,
  });
  const listQ = useQuery({
    queryKey: [
      ...CLAIM_QUERY_ROOT,
      "list",
      {
        page,
        pageSize,
        stage,
        partner,
        search,
        from: ranged ? from : "",
        to: ranged ? to : "",
      },
      countrySet,
    ],
    queryFn: () =>
      getMissingOrders({
        page,
        limit: pageSize,
        stage: stage || undefined,
        partner: partner || undefined,
        search: search || undefined,
        from: ranged ? from : undefined,
        to: ranged ? to : undefined,
      }),
    enabled: canFetch,
    placeholderData: keepPreviousData,
  });

  const rows = listQ.data?.data ?? [];
  const total = listQ.data?.total ?? 0;
  const row = rows.find((claim) => claim.id === claimId);
  // A page past the end falls back once this list's own empty answer is in.
  // A read that is still out is not empty, so a loading page 2 stays page 2.
  const settled = canFetch && listQ.isSuccess && !listQ.isPlaceholderData;
  const stalePage = settled && page > 1 && rows.length === 0;
  useEffect(() => {
    if (stalePage) replace({ page: null, open: null });
  }, [stalePage, replace]);
  const noAnswer = statsQ.data ? stageCounts(statsQ.data).noAnswer : null;
  const stageOptions = STAGE_FILTER_OPTIONS.map((option) =>
    option.value === "no_answer" && noAnswer != null
      ? { ...option, label: `${option.label} · ${noAnswer}` }
      : option,
  );

  const applyView = (next: {
    stage: StageFilter;
    partner: PartnerFilter;
    range: FiledRange;
  }) => {
    // A full address keeps stage, partner, filed, size in that order. An
    // inbound `?search=` is copied across; the new words are still not written.
    const base = claimListHref(next, pageSize);
    const inbound = address.params.get("search");
    if (inbound == null || inbound === "") {
      replace(base);
      return;
    }
    const params = new URLSearchParams(base.split("?")[1] ?? "");
    params.set("search", inbound);
    replace(`/missing-orders?${params.toString()}`);
  };
  const pickStage = (next: StageFilter) => applyView({ ...view, stage: next });

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Missing conversions"
        icon="searchMinus"
        tile="warning"
        subtitle="Members' claims for purchases that never tracked. Send each one to the partner. The member is paid only after the partner pays GoGoCash for the order."
      />

      <Counts
        stats={statsQ.data}
        loading={statsQ.isLoading}
        error={statsQ.isError ? statsQ.error : null}
        onRetry={() => void statsQ.refetch()}
        pressed={stage}
        onToggle={(key) => pickStage(stage === key ? "" : key)}
      />

      <section
        aria-labelledby="claims-heading"
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            id="claims-heading"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Claims
          </h2>
          <CountBadge
            value={listQ.data ? `${rows.length} of ${total}` : undefined}
            // The previous filter's page is held while the next one loads
            // (keepPreviousData): its count is not this list's (review L5).
            loading={listQ.isPlaceholderData}
            failed={listQ.isError}
          />
          <div className="ml-auto">
            <RangeToggle
              label="Filed in"
              options={FILED_RANGES}
              value={range}
              onChange={(next) => applyView({ ...view, range: next })}
            />
          </div>
        </div>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {stageFilterCaption(
            stage,
            ranged ? range.replace("D", " days") : null,
          )}
        </p>

        <FilterBar
          searchLabel="Search claims"
          searchPlaceholder="Order ID, member, email or brand"
          searchValue={searchInput}
          onSearchChange={setSearchInput}
          filters={[
            {
              label: "Status",
              value: stage,
              options: stageOptions,
              onChange: (value) => pickStage(value as StageFilter),
            },
            {
              label: "Partner",
              value: partner,
              options: PARTNER_FILTER_OPTIONS,
              onChange: (value) =>
                applyView({ ...view, partner: value as PartnerFilter }),
            },
          ]}
        />

        {!canFetch ? (
          // The API is never asked for an admin with no country, so the list
          // is not empty: it was not read (#5812 review r3, L1).
          <StateBlock
            variant="empty"
            title="No country to show"
            text="Your admin account has no country in its scope. Ask a super admin to add one."
          />
        ) : listQ.isError ||
          listQ.isLoading ||
          // The last list's answer stays on screen while this one loads; its
          // emptiness is not this list's (#5812 review r3, M1).
          (listQ.isPlaceholderData && rows.length === 0) ? (
          // One block for loading and failed, so the error line stays on the
          // page across both (#5710 review L2).
          <StateBlock
            variant="read"
            what="claims"
            shape="rows"
            count={5}
            label="Loading claims"
            error={listQ.isError ? listQ.error : null}
            onRetry={() => void listQ.refetch()}
          />
        ) : rows.length === 0 ? (
          search || stage || partner || ranged ? (
            <StateBlock
              variant="empty"
              title="No claims match these filters."
              onClearFilters={() => {
                setSearchInput("");
                // No read goes out with the old search a typing pause later.
                settleSearch("");
                appliedSearch.current = "";
                replace(
                  claimListHref(
                    { stage: "", partner: "", range: "All" },
                    pageSize,
                  ),
                );
              }}
            />
          ) : (
            <p className="rounded-ggc-xl border-ggc-line text-ggc-body text-ggc-ink-muted m-0 border px-4 py-5">
              No missing conversion claims yet.
            </p>
          )
        ) : (
          <DataTable
            title="Claims"
            columns={columns((id) => openRecord(id))}
            rows={rows}
            rowKey={(claim) => claim.id}
            selectedKey={claimId}
            minWidth={1000}
            stacked={claimStacked(rows)}
            pager={{
              page,
              pageSize,
              total,
              onPageChange: (next) => replace({ page: next, open: null }),
              onPageSizeChange: (size) =>
                replace({
                  [PAGE_SIZE_KEY]: claimPageSizeParam(size),
                  page: null,
                  open: null,
                }),
            }}
          />
        )}
      </section>

      <DetailPanelDock>
        <ClaimPanel
          claimId={claimId}
          row={row}
          countrySet={countrySet}
          canFetch={canFetch}
          canWrite={canWrite}
          adminName={adminName}
          onClose={() => closeRecord()}
        />
      </DetailPanelDock>
    </div>
  );
}

/**
 * Below 768px a claim is a card (#5707 S12): headed by its brand and order,
 * with when it was filed, who filed it, the order and the sale amount, its
 * status beside the heading and Review or View as its action. A claim filed
 * again for the same order (an open claim blocks a second one, a rejected one
 * does not) adds its claim ID, so two cards never share a heading.
 */
function claimStacked(
  rows: readonly MissingOrderClaim[],
): DataTableStacked<MissingOrderClaim> {
  return {
    title: distinctTitles(
      rows,
      (claim) => `${claim.merchantName} order ${claim.orderId}`,
      (claim) => `claim ${claim.id}`,
    ),
    status: "status",
    facts: ["filed", "member", "order", "amount"],
    action: "action",
  };
}

function columns(
  open: (id: string) => void,
): DataTableColumn<MissingOrderClaim>[] {
  return [
    {
      key: "filed",
      header: "Filed",
      width: "96px",
      cell: (claim) => <DateTimeCell value={claim.submittedDate} />,
    },
    {
      key: "member",
      header: "Member",
      width: "204px",
      cell: (claim) => <MemberCell name={claim.userName} id={claim.userId} />,
    },
    {
      key: "order",
      header: "Brand and order",
      width: "minmax(0, 1.4fr)",
      cell: (claim) => {
        const partner = partnerName(claim);
        const note = trackingNote(claim);
        return (
          <TextCell
            strong
            sub={[partner, purchaseDay(claim)].filter(Boolean).join(" · ")}
            id={{
              value: claim.orderId,
              copyLabel: `Copy order ID ${claim.orderId}`,
            }}
            foot={note ? TRACKING_NOTE_TEXT[note] : undefined}
          >
            {claim.merchantName}
          </TextCell>
        );
      },
    },
    {
      key: "amount",
      header: "Sale amount",
      width: "110px",
      type: "money",
      cell: (claim) => (
        <TextCell strong>
          {formatMoney(claim.orderAmount, claim.currency || "THB")}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(0, 1fr)",
      cell: (claim) => (
        <StatusPill
          status={STAGE_PILL[claimStage(claim)]}
          sub={statusSub(claim)}
        />
      ),
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "84px",
      cell: (claim) => {
        const toSend = claimStage(claim) === "new";
        return (
          <Button
            size="sm"
            variant={toSend ? "primary" : "secondary"}
            aria-label={`${toSend ? "Review" : "View"} claim for order ${claim.orderId}`}
            onClick={() => open(claim.id)}
          >
            {toSend ? "Review" : "View"}
          </Button>
        );
      },
    },
  ];
}

type Stats = Awaited<ReturnType<typeof getMissingOrderStats>>;

/** A small frame's key is the API stage it filters by, so a wrong key does not compile. */
type FrameStage = Exclude<StageFilter, "" | "no_answer">;
type StageFrame = SummaryType & { key: FrameStage };

/**
 * The summary frames (#3502 `byStage`, all time; they ignore the list's
 * filters). Open is to send, submitted and approved but not paid yet;
 * Closed is paid and rejected. Each small frame filters the list by its
 * stage, the same rule the API counts with.
 */
function Counts({
  stats,
  loading,
  error,
  onRetry,
  pressed,
  onToggle,
}: {
  stats: Stats | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  pressed: StageFilter;
  onToggle: (stage: FrameStage) => void;
}) {
  if (error) {
    return (
      <div className="rounded-ggc-2xl border-ggc-line flex flex-col items-start gap-3 border px-6 py-5">
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {`Could not load the claim counts. ${getApiErrorMessage(error)}`}
        </p>
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  const { toSend, submitted, approved, paid, rejected, noAnswer, capped } =
    stageCounts(stats ?? {});
  const known = !loading && Boolean(stats);
  const shown = (count: number | null) =>
    known && count != null ? String(count) : "—";
  const unit = (count: number | null) => claims(count ?? 0);
  const open = approved == null ? null : toSend + submitted + approved;
  const closed = paid == null ? null : paid + rejected;
  // Past the API's cap the paid check read only the newest 200 approved
  // claims and counts every other approved claim as not paid: approved (and
  // so Open) is at most, paid (and so Closed) at least the true count.
  const atMost = capped ? "at most " : "";
  const atLeast = capped ? "at least " : "";
  const approvedWord = approved == null ? "not known" : `${atMost}${approved}`;
  const paidWord = paid == null ? "not known" : `${atLeast}${paid}`;

  const totals: SummaryTotal[] = [
    {
      label: "Open claims",
      value: shown(open),
      unit: unit(open),
      sub:
        known && approved != null
          ? `${toSend} to send · ${submitted} submitted · ${approvedWord} approved`
          : undefined,
      barLabel: `To send ${toSend}, submitted ${submitted}, approved ${approvedWord}`,
      segments: [
        { value: toSend, color: "blue" },
        { value: submitted, color: "grey" },
        { value: approved ?? 0, color: "mint" },
      ],
    },
    {
      label: "Closed claims",
      value: shown(closed),
      unit: unit(closed),
      sub:
        known && paid != null
          ? `${paidWord} paid · ${rejected} rejected`
          : undefined,
      barLabel: `Paid ${paidWord}, rejected ${rejected}`,
      segments: [
        { value: paid ?? 0, color: "green" },
        { value: rejected, color: "red" },
      ],
    },
  ];
  const oldest = stats?.oldestPendingAt;
  const types: StageFrame[] = [
    {
      key: "to_send",
      label: "To send",
      color: "blue",
      value: shown(toSend),
      unit: unit(toSend),
      sub: oldest ? `oldest filed ${formatDateTimeLine(oldest)}` : undefined,
      title: "Show only claims to send",
      pressedTitle: "Show all claims",
    },
    {
      key: "submitted",
      label: "Submitted",
      color: "grey",
      value: shown(submitted),
      unit: unit(submitted),
      sub:
        known && noAnswer != null
          ? `no answer yet · ${noAnswer} over 30 days`
          : "no answer yet",
      title: "Show only submitted claims",
      pressedTitle: "Show all claims",
    },
    {
      key: "approved",
      label: "Approved",
      color: "mint",
      value: shown(approved),
      unit: unit(approved),
      sub: capped
        ? "not paid yet · at most: paid was checked on the newest 200 approved"
        : "not paid yet",
      title: "Show only approved claims",
      pressedTitle: "Show all claims",
    },
    {
      key: "paid",
      label: "Paid",
      color: "green",
      value: shown(paid),
      unit: unit(paid),
      sub: capped
        ? "partner paid GoGoCash · at least: checked on the newest 200 approved"
        : "partner paid GoGoCash",
      title: "Show only paid claims",
      pressedTitle: "Show all claims",
    },
    {
      key: "rejected",
      label: "Rejected",
      color: "red",
      value: shown(rejected),
      unit: unit(rejected),
      sub: "partner's reason on each claim",
      title: "Show only rejected claims",
      pressedTitle: "Show all claims",
    },
  ];
  return (
    <SummaryFrames
      totals={totals}
      types={types}
      typeMinWidth={180}
      pressedKey={pressed || null}
      onToggle={(key) => {
        const frame = types.find((type) => type.key === key);
        if (frame) onToggle(frame.key);
      }}
    />
  );
}
