"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { getTrackingLinks } from "@/lib/api/adminModulesApi";
import { getMemberSignIns } from "@/lib/api/adminV2MembersQuestApi";
import {
  NO_MATCHING_SIGN_INS,
  NO_SIGN_INS,
  SIGN_IN_LOG_NOTE,
  signInLines,
  signInsQuery,
  type SignInLine,
} from "@/lib/memberSignIns";

import { FrameIcon } from "../frame/frameIcons";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import ErrorLine from "../ui/ErrorLine";
import StatusPill from "../ui/StatusPill";

import { ACTIVITY_PERIODS, periodStartDay } from "./memberActivity";
import { DrillBlock, DrillHeader } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import type { MemberLinks } from "./memberLinks";
import { trackingLines, type TrackingLine } from "./memberLogin";
import type { MemberChip } from "./memberModel";
import { useDebounced } from "./useDebounced";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";

const Mono = ({ children }: { children: string }) => (
  <span className="font-ggc-mono text-ggc-id-body text-ggc-ink [overflow-wrap:anywhere]">
    {children}
  </span>
);

const LOG_COLUMNS: readonly DataTableColumn<SignInLine>[] = [
  {
    key: "when",
    header: "Date and time (Bangkok)",
    width: "200px",
    cell: (row) => <TextCell sub={row.time || undefined}>{row.date}</TextCell>,
  },
  {
    key: "action",
    header: "Action",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{row.action}</TextCell>,
  },
  {
    key: "ip",
    header: "IP",
    width: "220px",
    cell: (row) => (
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Mono>{row.ip}</Mono>
        {row.unverified ? (
          <StatusPill label="Unverified" tone="warning" slim />
        ) : null}
      </span>
    ),
  },
  {
    key: "app",
    header: "App",
    width: "140px",
    cell: (row) => <TextCell>{row.app}</TextCell>,
  },
];

const TRACKING_COLUMNS: readonly DataTableColumn<TrackingLine>[] = [
  {
    key: "source",
    header: "Source",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <StatusPill label={row.source} tone="neutral" />
        {row.shop ? (
          <span className="text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
            {row.shop}
          </span>
        ) : null}
      </span>
    ),
  },
  {
    key: "clicks",
    header: "Clicks",
    width: "60px",
    cell: (row) => <TextCell>{row.clicks}</TextCell>,
  },
  {
    key: "link",
    header: "Tracking link",
    width: "minmax(0, 1.6fr)",
    cell: (row) => (
      // The table cuts a long link to one line (its title has the rest). A
      // phone has no hover, so on a card (below 768px) it wraps instead
      // (#5707 S12).
      <span
        title={row.link}
        className="font-ggc-mono text-ggc-id-body text-ggc-ink block min-w-0 truncate max-md:[overflow-wrap:anywhere] max-md:whitespace-normal"
      >
        {row.link}
      </span>
    ),
  },
  {
    key: "created",
    header: "Created",
    width: "140px",
    cell: (row) => (
      <TextCell sub={row.created.time || undefined}>
        {row.created.date}
      </TextCell>
    ),
  },
  {
    key: "updated",
    header: "Updated",
    width: "140px",
    cell: (row) => (
      <TextCell sub={row.updated.time || undefined}>
        {row.updated.date}
      </TextCell>
    ),
  },
];

const Note = ({ children }: { children: string }) => (
  <p className="text-ggc-body text-ggc-ink-muted m-0">{children}</p>
);

/** The board's empty list (MemberC, isEmpty): a dashed box, icon and words. */
function EmptyLog() {
  return (
    <div className="border-ggc-line-strong rounded-ggc-xl flex flex-col items-center gap-2 border border-dashed px-6 py-10 text-center">
      <FrameIcon name="clock" size={28} className="text-ggc-ink-faint" />
      <span className="text-ggc-body text-ggc-ink font-bold">
        {NO_SIGN_INS}
      </span>
      <span className="text-ggc-body text-ggc-ink-muted max-w-[420px]">
        Sign-ins and registrations show here with their time and IP, kept for 90
        days.
      </span>
    </div>
  );
}

/**
 * Board 7A, "Login and tracking history" (MemberC, login view): the member's
 * sign-ins from the sign-in log (#3478), filtered by Bangkok days and an IP
 * or its start and paged by the API, then the brand links the member opened
 * (#2882), five to a page.
 */
export default function MemberLoginPage({
  userId,
  heading,
  chip,
  links,
}: {
  userId: string;
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
}) {
  const [period, setPeriod] = useState("Last 30 days");
  const [search, setSearch] = useState("");
  const ip = useDebounced(search);
  // A page number belongs to the filters it was picked under. Any new date
  // or search, a return to an earlier one included, starts again at page 1:
  // the page is reset during render when the filters change (React's
  // "adjust state when an input changes", guarded so it settles at once).
  const filters = `${period}|${ip.trim()}`;
  const [paging, setPaging] = useState({ filters, page: 1 });
  if (paging.filters !== filters) setPaging({ filters, page: 1 });
  const logPage = paging.page;
  const [logSize, setLogSize] = useState<number>(DEFAULT_PAGE_SIZE);
  // A page or size read swaps its table, pager too, for "Loading…" (the user
  // log is read once per page and never kept), so focus goes to the block's
  // heading, never the page body (#5812 review r2 L2).
  const logTitleRef = useRef<HTMLHeadingElement>(null);
  const trackingTitleRef = useRef<HTMLHeadingElement>(null);
  const logQuery = signInsQuery({
    // eslint-disable-next-line react-hooks/purity -- the period filter is counted back from today
    from: periodStartDay(period, new Date()),
    ip,
    page: logPage,
    limit: logSize,
  });
  // Every answered read writes one access-log row on the API, so the page
  // reads once per visit and per page, as the Member emails board does:
  // never from a cache (the IPs leave memory when the page closes), never
  // again behind the admin's back, never retried.
  const signInsQ = useQuery({
    queryKey: ["admin", "member-sign-ins", userId, logQuery],
    queryFn: () => getMemberSignIns(userId, logQuery),
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const trackingQ = useQuery({
    queryKey: ["admin", "tracking-links", "user", userId, page, pageSize],
    queryFn: () => getTrackingLinks({ userId, page, limit: pageSize }),
  });
  const tracking = trackingLines(trackingQ.data?.data ?? []);
  // Counted only from an answer to this read, never beside a refusal.
  const total = signInsQ.isSuccess ? signInsQ.data.meta.total : 0;

  let logBody;
  if (signInsQ.isPending || signInsQ.isError) {
    // One place for loading and failed, so the kit line stays mounted (#5710).
    logBody = (
      <>
        {signInsQ.isPending ? <Note>Loading…</Note> : null}
        <ErrorLine
          error={signInsQ.isError ? signInsQ.error : null}
          op="read"
          about="Could not load the sign-ins."
          onRetry={() => void signInsQ.refetch()}
          onReload={() => void signInsQ.refetch()}
          listHref={links.hub}
        />
      </>
    );
  } else if (total === 0) {
    logBody =
      logQuery.from || logQuery.ip ? (
        <Note>{NO_MATCHING_SIGN_INS}</Note>
      ) : (
        <EmptyLog />
      );
  } else {
    logBody = (
      <DataTable
        title="User log"
        columns={LOG_COLUMNS}
        rows={signInLines(signInsQ.data.data)}
        rowKey={(row) => row.id}
        minWidth={720}
        stacked={{
          // What, when and from where: two sign-ins in one minute still read
          // apart (#5707 S12).
          title: (row) =>
            [row.action, "at", row.date, row.time, "from", row.ip]
              .filter(Boolean)
              .join(" "),
          facts: ["when", "action", "ip", "app"],
        }}
        pager={{
          page: logPage,
          pageSize: logSize,
          total,
          onPageChange: (next) => {
            setPaging({ filters, page: next });
            logTitleRef.current?.focus();
          },
          onPageSizeChange: (size) => {
            setLogSize(size);
            setPaging({ filters, page: 1 });
            logTitleRef.current?.focus();
          },
        }}
      />
    );
  }

  let trackingBody;
  if (trackingQ.isPending || trackingQ.isError) {
    // One place for loading and failed, so the kit line stays mounted (#5710).
    trackingBody = (
      <>
        {trackingQ.isPending ? <Note>Loading…</Note> : null}
        <ErrorLine
          error={trackingQ.isError ? trackingQ.error : null}
          op="read"
          about="Could not load the tracking links."
          onRetry={() => void trackingQ.refetch()}
          onReload={() => void trackingQ.refetch()}
          listHref={links.hub}
        />
      </>
    );
  } else if (tracking.length === 0) {
    trackingBody = <Note>No brand links opened yet.</Note>;
  } else {
    trackingBody = (
      <DataTable
        title="Tracking links from offers, shops & brands"
        columns={TRACKING_COLUMNS}
        rows={tracking}
        rowKey={(row) => row.id}
        minWidth={880}
        stacked={{
          // With the minute it was made, so two links for one shop on one
          // day read apart; a link with no shop leaves no double space.
          title: (row) =>
            [
              "Tracking link",
              row.source,
              row.shop,
              row.created.date,
              row.created.time,
            ]
              .filter(Boolean)
              .join(" "),
          facts: ["source", "clicks", "link", "created"],
        }}
        pager={{
          page,
          pageSize,
          total: trackingQ.data?.total ?? tracking.length,
          onPageChange: (next) => {
            setPage(next);
            trackingTitleRef.current?.focus();
          },
          onPageSizeChange: (size) => {
            setPageSize(size);
            setPage(1);
            trackingTitleRef.current?.focus();
          },
        }}
      />
    );
  }

  return (
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Login and tracking history"
        chip={chip}
      />
      <div className="flex flex-col gap-6">
        <DrillBlock
          title="User log"
          titleRef={logTitleRef}
          chip={
            total > 0
              ? `${total} ${total === 1 ? "sign-in" : "sign-ins"}, newest first`
              : undefined
          }
          desc={SIGN_IN_LOG_NOTE}
        >
          <MemberFilters
            searchLabel="Search user log"
            placeholder="IP address or its start…"
            search={search}
            onSearch={setSearch}
            more={false}
            selects={[
              {
                label: "Date",
                value: period,
                options: ACTIVITY_PERIODS,
                onChange: setPeriod,
              },
            ]}
          />
          {logBody}
        </DrillBlock>
        <hr className="border-ggc-line my-2 w-full border-0 border-t" />
        <DrillBlock
          title="Tracking links from offers, shops & brands"
          titleRef={trackingTitleRef}
          big
          desc="Links this member opened from Shop Now, newest first."
        >
          {trackingBody}
        </DrillBlock>
      </div>
    </PageContainer>
  );
}
