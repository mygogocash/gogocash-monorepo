"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { isAdminApiConfigured } from "@/lib/adminApiMode";
import {
  DeletionRequestsNotOnServerError,
  listAccountDeletionRequests,
  type AccountDeletionRequest,
} from "@/lib/api/accountDeletionRequestsApi";
import { retryOnlyTransient } from "@/lib/query/queryClient";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE } from "../format";
import { ButtonLink } from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import KeepFocus from "../ui/KeepFocus";
import Notice from "../ui/Notice";
import PageContainer from "../ui/PageContainer";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  memberName,
  requestCount,
  reviewHref,
  timeLeft,
} from "./deletionRequestsModel";

/** The react-query root for this page's read. */
const QUERY_ROOT = ["account-deletion-requests", "v1"] as const;

const SUBTITLE =
  "Members whose account deletion is scheduled and not done yet, soonest first: asked for in the app or started by a Super Admin. Their personal data is removed 30 days after the request. Open one to review it.";

function columns(now: number): DataTableColumn<AccountDeletionRequest>[] {
  return [
    {
      key: "member",
      header: "Member",
      width: "minmax(200px, 1.6fr)",
      pin: "start",
      cell: (row) => {
        const name = memberName(row);
        const email = row.email?.trim();
        return (
          <TextCell
            strong
            sub={email && email !== name ? email : undefined}
            id={{ value: row._id, copyLabel: `Copy the ID of ${name}` }}
          >
            {name}
          </TextCell>
        );
      },
    },
    {
      key: "market",
      header: "Market",
      width: "88px",
      priority: "low",
      cell: (row) => <TextCell>{row.market?.trim() || EMPTY_VALUE}</TextCell>,
    },
    {
      key: "requested",
      header: "Asked on",
      width: "128px",
      cell: (row) => <DateTimeCell value={row.deletion_requested_at} />,
    },
    {
      key: "scheduled",
      header: "Deletes on",
      width: "128px",
      cell: (row) => <DateTimeCell value={row.deletion_scheduled_for} />,
    },
    {
      key: "left",
      header: "Time left",
      width: "136px",
      cell: (row) => {
        const left = timeLeft(row.deletion_scheduled_for, now);
        return left ? (
          <StatusPill label={left.label} tone={left.tone} />
        ) : (
          <TextCell>{EMPTY_VALUE}</TextCell>
        );
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "112px",
      align: "end",
      pin: "end",
      cell: (row) => (
        <ButtonLink
          href={reviewHref(row._id)}
          size="sm"
          aria-label={`Review the deletion request of ${memberName(row)}`}
        >
          Review
        </ButtonLink>
      ),
    },
  ];
}

/**
 * Below 768px a request is a card: headed by the member, with the time left
 * beside the heading, the two dates and the market under it, and Review as
 * its action.
 */
const STACKED: DataTableStacked<AccountDeletionRequest> = {
  title: (row) => `Deletion request of ${memberName(row)}`,
  tieBreak: (row) => row._id,
  status: "left",
  facts: ["scheduled", "requested", "market"],
  action: "action",
};

/**
 * Deletion requests (founder, 10 Dec 2026): every member whose account
 * deletion is scheduled and not done yet, soonest first, each one link away
 * from its review on the member page. Read only: a deletion is cancelled by
 * the member in the app, never here.
 */
export default function DeletionRequestsPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  // Bumped when a page turns out past the end, so page 1 is read again
  // instead of served from the cache with its old total.
  const [listRead, setListRead] = useState(0);
  const listQ = useQuery({
    queryKey: [...QUERY_ROOT, page, pageSize, listRead],
    // Each answer keeps the time it was read, for its countdowns (review r1
    // on #8892, L1): while the next page loads, keepPreviousData shows the
    // last answer's rows, and dataUpdatedAt is 0 until the new page answers.
    queryFn: async () => ({
      ...(await listAccountDeletionRequests({ page, limit: pageSize })),
      readAt: Date.now(),
    }),
    placeholderData: keepPreviousData,
    // Read again on every visit (rule 2, CodeRabbit on #8892): the list and
    // its count change away from this page, when a Super Admin starts a
    // deletion, a member cancels in the app, or a removal finishes.
    refetchOnMount: "always",
    // The app's retry rule, except that an older server stays older on a
    // second try: its notice shows at once, not after the backoff.
    retry: (failures, error) =>
      !(error instanceof DeletionRequestsNotOnServerError) &&
      retryOnlyTransient(failures, error),
  });
  // A refusal is final, so it shows alone, even over a cached page. Not
  // while a new read runs: the query keeps its last error then, so a return
  // visit would show the last visit's refusal (review r2 on #8892, L1). When
  // Try again meets a refusal, its loading rows have removed the button and
  // `KeepFocus` has parked focus on `main`; the refusal takes it from there
  // (rule 11).
  const refused = listQ.isError && !listQ.isFetching && isRefusal(listQ.error);
  const refusalFocus = useRefusalFocus(refused);
  const retry = () => {
    refusalFocus.retried();
    void listQ.refetch();
  };

  // A page past the end, as GoGoPass does it (review L2 on #5134): a
  // deletion finished since the pager was drawn, so this page has no rows.
  // Go back to page 1 during this render, and read it again: the cached
  // page 1 still has the old total, and its Next would lead here again.
  if (
    page > 1 &&
    listQ.isSuccess &&
    !listQ.isPlaceholderData &&
    listQ.data.data.length === 0
  ) {
    setPage(1);
    setListRead((count) => count + 1);
  }

  let body: ReactNode;
  if (
    listQ.error instanceof DeletionRequestsNotOnServerError &&
    !listQ.isFetching
  ) {
    body = (
      <Notice tone="rule">
        This list needs a newer server. The server this admin talks to does not
        have it yet, so no requests are shown.
      </Notice>
    );
  } else if (refused) {
    body = (
      <RefusalLine
        ref={refusalFocus.ref}
        error={listQ.error}
        about="Could not load deletion requests."
      />
    );
  } else if (listQ.isError || !listQ.data) {
    // Any other failure replaces the rows too, even a cached page's: rows
    // and a count the server just failed to send would read as current
    // (CodeRabbit on #8892). Try again turns the box back into grey rows.
    body = (
      <StateBlock
        variant="read"
        what="deletion requests"
        shape="rows"
        label="Loading deletion requests"
        error={listQ.isError && !listQ.isFetching ? listQ.error : null}
        onRetry={retry}
      />
    );
  } else {
    const { data: rows, pagination, truncated, readAt } = listQ.data;
    // The last answer stays on screen while the next page loads: its rows
    // belong to another page, so they never draw "no requests".
    const waitingOnNext = listQ.isPlaceholderData && rows.length === 0;
    if (waitingOnNext) {
      body = (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading deletion requests"
        />
      );
    } else if (rows.length === 0) {
      body = (
        <StateBlock
          variant="empty"
          title="No member is waiting for an account deletion"
          text="A member shows here from the day their account deletion is asked for, in the app or by a Super Admin, until their data is removed 30 days later."
        />
      );
    } else {
      body = (
        <>
          {truncated ? (
            <Notice tone="rule">
              More than {pagination.total} members are waiting. This list shows{" "}
              {pagination.total} of them, not always the ones due soonest, so
              some members are missing from it.
            </Notice>
          ) : null}
          <DataTable
            title="Deletion requests"
            columns={columns(readAt)}
            rows={rows}
            rowKey={(row) => row._id}
            density="list"
            stacked={STACKED}
            pending={listQ.isPlaceholderData}
            pager={{
              page: pagination.page,
              pageSize,
              total: pagination.total,
              onPageChange: setPage,
              onPageSizeChange: (size) => {
                setPageSize(size);
                setPage(1);
              },
            }}
          />
        </>
      );
    }
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Deletion requests"
        icon="clock"
        tile="danger"
        subtitle={SUBTITLE}
        timeZoneNote="viewer"
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        pills={
          listQ.data && !listQ.isError ? (
            <StatusPill
              label={requestCount(
                listQ.data.pagination.total,
                listQ.data.truncated,
              )}
              tone="neutral"
            />
          ) : undefined
        }
      />
      {/* When the body removes the control that had focus (the past-the-end
          reset swaps the table and its pager for loading rows), focus waits
          on the page's main panel, never the page body (rule 8, CodeRabbit
          on #8892). */}
      <KeepFocus className="contents">{body}</KeepFocus>
    </PageContainer>
  );
}
