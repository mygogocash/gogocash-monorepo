"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getReferralClaims } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ReferralClaim } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames from "../ui/SummaryFrames";
import ClaimReviewPanel, { AgePill, MemberName } from "./ClaimReviewPanel";
import {
  APPROVED_DONE,
  CLAIMS_QUERY_ROOT,
  EMPTY_TAB,
  LIST_LINE,
  REJECTED_DONE,
  canDecideClaims,
  claimAge,
  claimFrames,
  inviterWord,
  isClaimTab,
  isWaiting,
  namedBy,
  type ClaimTab,
} from "./inviteClaimsModel";

const SUBTITLE =
  "Members who say a friend they invited was not counted. Approving sets the inviter on the friend's account, so the inviter earns from the friend's next approved purchases only.";

const PAGE_SIZE = 10;

type Done = { text: string; n: number };

/**
 * Invite claims, redesign page 47 (#4236), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=invite-claims on /invite-claims.
 *
 * Boards: 1A the list (Waiting, Approved and Rejected frames with each tab's
 * total, oldest first, the age amber after 3 days); 1B Review in a 440px
 * panel; 1C Reject with a reason; 1D a refusal in words; 1E nothing waiting;
 * 1F loading; 1G could not load. Same data as the classic page:
 * GET /admin/referral-claims (viewer) and POST
 * /admin/referral-claims/:id/decide (Admin and Super admin); the API stays
 * the enforcement. Nothing here pays anyone.
 */
export default function InviteClaimsPage() {
  const { apiRole } = usePermissions();
  const canDecide = canDecideClaims(apiRole);
  const queryClient = useQueryClient();
  const [nowMs] = useState(() => Date.now());
  const [tab, setTab] = useState<ClaimTab>("pending");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<ReferralClaim | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  // A settled decision closes the panel and its row may leave the list, so
  // focus goes to the message instead, which also reads it out.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  const waitingCount = useClaimCount("pending");
  const approvedCount = useClaimCount("approved");
  const rejectedCount = useClaimCount("rejected");

  const listQ = useQuery({
    queryKey: [...CLAIMS_QUERY_ROOT, "list", tab, page, pageSize],
    queryFn: () =>
      getReferralClaims({
        status: tab,
        page: String(page),
        limit: String(pageSize),
      }),
    retry: false,
    // Paging keeps the shown rows until the next page answers; a new tab
    // never shows the last tab's rows.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[4] === tab ? previous : undefined,
  });

  // A decision can leave the page past the last page with claims: move back to
  // the last page that has any. Set during render, guarded, and never on
  // placeholder data, as MissingConversionsPage does.
  const lastPage = listQ.data
    ? Math.max(1, Math.ceil(listQ.data.total / pageSize))
    : page;
  if (listQ.data && !listQ.isPlaceholderData && page > lastPage) {
    setPage(lastPage);
  }

  function pickTab(next: ClaimTab) {
    if (next === tab) return;
    setTab(next);
    setPage(1);
    setSelected(null);
    setDone(null);
  }

  function open(claim: ReferralClaim) {
    setDone(null);
    setSelected(claim);
  }

  function decided(claimId: string, outcome: "approved" | "rejected") {
    setDone((previous) => ({
      text: outcome === "approved" ? APPROVED_DONE : REJECTED_DONE,
      n: (previous?.n ?? 0) + 1,
    }));
    setSelected((current) =>
      current && current.id === claimId ? null : current,
    );
  }

  let body;
  if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="invite claims"
        reason={getApiErrorMessage(listQ.error, "The server did not answer.")}
        onRetry={() =>
          void queryClient.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT })
        }
      />
    );
  } else if (!listQ.data) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading invite claims"
      />
    );
  } else if (listQ.data.total === 0) {
    body = (
      <StateBlock
        variant="empty"
        title={EMPTY_TAB[tab].title}
        text={EMPTY_TAB[tab].text}
      />
    );
  } else {
    body = (
      <DataTable
        title="Invite claims"
        columns={claimColumns({ canDecide, nowMs, onOpen: open })}
        rows={listQ.data.items}
        rowKey={(claim) => claim.id}
        selectedKey={selected?.id ?? null}
        minWidth={900}
        pager={{
          page,
          pageSize,
          total: listQ.data.total,
          onPageChange: setPage,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setPage(1);
          },
        }}
      />
    );
  }

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Invite claims"
        icon="inbox"
        tile="info"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {done ? (
        <Notice ref={doneRef} tabIndex={-1} tone="confirmation">
          {done.text}
        </Notice>
      ) : null}
      <SummaryFrames
        totals={[]}
        types={claimFrames({
          pending: waitingCount.data?.total,
          approved: approvedCount.data?.total,
          rejected: rejectedCount.data?.total,
        })}
        pressedKey={tab}
        onToggle={(key) => {
          if (isClaimTab(key)) pickTab(key);
        }}
        typeMinWidth={180}
      />
      <section
        aria-labelledby="invite-claims-heading"
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            id="invite-claims-heading"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Claims
          </h2>
          {listQ.data ? (
            <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
              {`${listQ.data.items.length} of ${listQ.data.total}`}
            </span>
          ) : null}
        </div>
        <p className="text-ggc-body text-ggc-ink-muted m-0">{LIST_LINE[tab]}</p>
        {body}
      </section>
      <DetailPanelDock>
        <ClaimReviewPanel
          claim={selected}
          canDecide={canDecide}
          nowMs={nowMs}
          onClose={() => setSelected(null)}
          onDecided={decided}
        />
      </DetailPanelDock>
    </div>
  );
}

/** One tab's total: the server counts it with the list read. */
function useClaimCount(tab: ClaimTab) {
  return useQuery({
    queryKey: [...CLAIMS_QUERY_ROOT, "count", tab],
    queryFn: () => getReferralClaims({ status: tab, page: "1", limit: "1" }),
    retry: false,
  });
}

function claimColumns({
  canDecide,
  nowMs,
  onOpen,
}: {
  canDecide: boolean;
  nowMs: number;
  onOpen: (claim: ReferralClaim) => void;
}): DataTableColumn<ReferralClaim>[] {
  return [
    {
      key: "filed",
      header: "Filed",
      width: "128px",
      cell: (claim) => {
        const age = isWaiting(claim) ? claimAge(claim.filedAt, nowMs) : null;
        return (
          <span className="flex flex-col items-start gap-1">
            <DateTimeCell value={claim.filedAt} />
            {age ? <AgePill age={age} /> : null}
          </span>
        );
      },
    },
    {
      key: "inviter",
      header: "Inviter",
      width: "204px",
      cell: (claim) => (
        <MemberName name={claim.inviterName} id={claim.inviterId} />
      ),
    },
    {
      key: "named",
      header: "How they named the friend",
      width: "minmax(0, 1.2fr)",
      cell: (claim) => {
        const named = namedBy(claim);
        return (
          <TextCell
            strong
            sub={named.trust ?? undefined}
            foot={claim.masked ? `Detail given: ${claim.masked}` : undefined}
          >
            {named.how}
          </TextCell>
        );
      },
    },
    {
      key: "friend",
      header: "Friend's account",
      width: "minmax(0, 1fr)",
      cell: (claim) =>
        claim.claimantId.trim() === "" ? (
          <StatusPill label="No account found" tone="warning" />
        ) : (
          <MemberName name={claim.claimantName} id={claim.claimantId} />
        ),
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (claim) => {
        const review = canDecide && isWaiting(claim);
        return (
          <Button
            size="sm"
            variant={review ? "primary" : "secondary"}
            aria-label={`${review ? "Review" : "View"} claim from ${inviterWord(claim)}`}
            onClick={() => onOpen(claim)}
          >
            {review ? "Review" : "View"}
          </Button>
        );
      },
    },
  ];
}
