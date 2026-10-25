"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { getTrackingLinks } from "@/lib/api/adminModulesApi";

import { FrameIcon } from "../frame/frameIcons";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import StatusPill from "../ui/StatusPill";

import { ACTIVITY_PERIODS } from "./memberActivity";
import { DrillBlock, DrillHeader, LoadError } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import type { MemberLinks } from "./memberLinks";
import {
  trackingLines,
  userLogLines,
  type TrackingLine,
  type UserLogLine,
} from "./memberLogin";
import type { MemberChip } from "./memberModel";

const Mono = ({ children }: { children: string }) => (
  <span className="font-ggc-mono text-ggc-id-body text-ggc-ink [overflow-wrap:anywhere]">
    {children}
  </span>
);

const LOG_COLUMNS: readonly DataTableColumn<UserLogLine>[] = [
  {
    key: "when",
    header: "Date and time",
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
    width: "180px",
    cell: (row) => <Mono>{row.ip}</Mono>,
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
      <span
        title={row.link}
        className="font-ggc-mono text-ggc-id-body text-ggc-ink block min-w-0 truncate"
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

const PAGE_SIZES = [5, 10, 15, 20] as const;

const Note = ({ children }: { children: string }) => (
  <p className="text-ggc-body text-ggc-ink-muted m-0">{children}</p>
);

/** The board's empty list (MemberC, isEmpty): a dashed box, icon and words. */
function EmptyLog() {
  return (
    <div className="border-ggc-line-strong rounded-ggc-xl flex flex-col items-center gap-2 border border-dashed px-6 py-10 text-center">
      <FrameIcon
        name="clock"
        size={28}
        strokeWidth={1.75}
        className="text-ggc-ink-faint"
      />
      <span className="text-ggc-body text-ggc-ink font-bold">
        No login history yet
      </span>
      <span className="text-ggc-body text-ggc-ink-muted max-w-[420px]">
        Sign-ins, sign-outs and IP addresses will show here once a session log
        is connected to the admin.
      </span>
    </div>
  );
}

/**
 * Board 7A, "Login and tracking history" (MemberC, login view): the user log
 * today's page lists, filtered here by Bangkok dates and IP, then the brand
 * links the member opened (#2882), five to a page.
 */
export default function MemberLoginPage({
  userId,
  heading,
  chip,
  links,
  log,
}: {
  userId: string;
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
  log: readonly { action?: string; at?: string; ip?: string }[] | undefined;
}) {
  const [period, setPeriod] = useState("Last 30 days");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const trackingQ = useQuery({
    queryKey: ["admin", "tracking-links", "user", userId, page, pageSize],
    queryFn: () => getTrackingLinks({ userId, page, limit: pageSize }),
  });
  const userLog = userLogLines(log, { period, search }, new Date());
  const tracking = trackingLines(trackingQ.data?.data ?? []);

  let trackingBody;
  if (trackingQ.isPending) {
    trackingBody = <Note>Loading…</Note>;
  } else if (trackingQ.isError) {
    trackingBody = (
      <LoadError
        message="Could not load the tracking links."
        onRetry={() => void trackingQ.refetch()}
      />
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
        pager={{
          page,
          pageSize,
          total: trackingQ.data?.total ?? tracking.length,
          pageSizeOptions: PAGE_SIZES,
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
    <div className="flex flex-col gap-5">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Login and tracking history"
        chip={chip}
      />
      <div className="flex max-w-[1040px] flex-col gap-6">
        <DrillBlock title="User log" chip={userLog.chip || undefined}>
          {(log ?? []).length === 0 ? (
            <EmptyLog />
          ) : (
            <>
              <MemberFilters
                searchLabel="Search user log"
                placeholder="IP address…"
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
              {userLog.lines.length === 0 ? (
                <Note>No sign-ins match these filters.</Note>
              ) : (
                <DataTable
                  title="User log"
                  columns={LOG_COLUMNS}
                  rows={userLog.lines}
                  rowKey={(row) => row.id}
                  minWidth={560}
                />
              )}
            </>
          )}
        </DrillBlock>
        <hr className="border-ggc-line my-2 w-full border-0 border-t" />
        <DrillBlock
          title="Tracking links from offers, shops & brands"
          big
          desc="Links this member opened from Shop Now, newest first."
        >
          {trackingBody}
        </DrillBlock>
      </div>
    </div>
  );
}
