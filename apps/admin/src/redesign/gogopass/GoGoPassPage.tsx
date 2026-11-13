"use client";

import type {
  AdminV2GoGoPassMember,
  AdminV2GoGoPassSummaryResponse,
} from "@gogocash/contracts";
import {
  keepPreviousData,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { isAdminApiConfigured } from "@/lib/adminApiMode";
import {
  getGoGoPassMembers,
  getGoGoPassSummary,
} from "@/lib/api/adminV2MembersQuestApi";
import { useFeatureStatus } from "@/lib/api/featureStatusApi";

import { EMPTY_VALUE, formatMoney } from "../format";
import { useDebouncedState } from "../member/useDebounced";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import FilterBar from "../ui/FilterBar";
import KeyValueList from "../ui/KeyValueList";
import MemberCell from "../ui/MemberCell";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import GoGoPassMemberPanel from "./GoGoPassMemberPanel";
import {
  GOGOPASS_QUERY_ROOT,
  GOGOPASS_STATUS_OPTIONS,
  gogopassBenefitLines,
  gogopassMemberName,
  gogopassMembersQuery,
  gogopassStatusPill,
  gogopassStoreWords,
  gogopassSwitch,
  isRouteNotLive,
  parseStatusFilter,
  type GoGoPassStatusFilter,
} from "./gogopassModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const SUBTITLE =
  "Watch the paid GoGoPass pilot: how full it is, what members used, and one member's membership. Read only.";

const MEMBERS_HEADING_ID = "gogopass-members-heading";
const LIST_HREF = "/gogopass";

/**
 * Page 28 · GoGoPass (#4214). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=gogopass.
 * Read only for every role.
 *
 * Boards: 1A frames, what a member gets and the members table; 1B one
 * member opened; 1C switched off; 1D no members yet; 1E loading; 1F could
 * not load. A GoGoPass read that answers 404 has no live route yet (#4209):
 * that part shows greyed "Waiting on the server", never 0 or empty.
 */
export default function GoGoPassPage() {
  const featureStatus = useFeatureStatus();
  const gate = gogopassSwitch(featureStatus);

  let body: ReactNode;
  if (gate.state === "loading" || gate.state === "error") {
    body = (
      <>
        {gate.state === "loading" ? <PageLoading /> : null}
        <ErrorLine
          error={gate.state === "error" ? featureStatus.error : null}
          op="read"
          about="Could not load the GoGoPass switch."
          onRetry={() => void featureStatus.refetch()}
          onReload={() => void featureStatus.refetch()}
          listHref={LIST_HREF}
        />
      </>
    );
  } else if (gate.state === "off") {
    body = <StateBlock variant="off" switchName={gate.label} />;
  } else {
    body = <GoGoPassLive />;
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="GoGoPass"
        icon="gogopass"
        tile="plus"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {body}
    </div>
  );
}

/** Board 1E while the switch is still being read: no GoGoPass read yet. */
function PageLoading() {
  return (
    <>
      <FramesLoading />
      <MembersSection>
        <div aria-busy="true" className="flex min-w-0 flex-col">
          <RowsLoading />
        </div>
      </MembersSection>
    </>
  );
}

function FramesLoading() {
  return (
    <StateBlock
      variant="loading"
      shape="frames"
      count={3}
      label="Loading the GoGoPass pilot"
    />
  );
}

function RowsLoading() {
  return (
    <StateBlock
      variant="loading"
      shape="rows"
      count={5}
      label="Loading GoGoPass members"
    />
  );
}

function MembersSection({ children }: { children: ReactNode }) {
  return (
    <section
      aria-labelledby={MEMBERS_HEADING_ID}
      className="flex min-w-0 flex-col gap-3"
    >
      <h2
        id={MEMBERS_HEADING_ID}
        className="text-ggc-card-title text-ggc-ink m-0 font-bold"
      >
        Members
      </h2>
      {children}
    </section>
  );
}

/** The page once the switch reads on: the pilot, the members, one member. */
function GoGoPassLive() {
  const summaryQ = useQuery({
    queryKey: [...GOGOPASS_QUERY_ROOT, "summary"],
    queryFn: getGoGoPassSummary,
  });

  // Search, status, page and the open member stay in this component, never
  // in the URL: the list shows usernames.
  const [searchInput, setSearchInput] = useState("");
  // Clear filters settles the search at once (`settleSearch`), so no read
  // goes out with the old search and no status (review L1 on #5134).
  const [search, settleSearch] = useDebouncedState(searchInput.trim());
  const [status, setStatus] = useState<GoGoPassStatusFilter>("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  // Any new search or status starts at page 1 (render-time adjust, as
  // MissingConversionsPage does; no effect).
  const filterKey = `${status}|${search}`;
  const [pagedFor, setPagedFor] = useState(filterKey);
  if (pagedFor !== filterKey) {
    setPagedFor(filterKey);
    setPage(1);
  }
  // Bumped to read the list again rather than serve it from the cache.
  const [listRead, setListRead] = useState(0);
  const [openMember, setOpenMember] = useState<AdminV2GoGoPassMember | null>(
    null,
  );

  const query = gogopassMembersQuery({ search, status, page, pageSize });
  const listQ = useQuery({
    queryKey: [...GOGOPASS_QUERY_ROOT, "members", query, listRead],
    queryFn: () => getGoGoPassMembers(query),
    placeholderData: keepPreviousData,
  });
  // A page past the end (review L2 on #5134): the list shrank after the pager
  // was drawn (a member expired or was anonymized), so this page has no rows
  // but the total is above 0. Go back to page 1 and read it again: the cached
  // page 1 still has the old total, and its Next would lead here again.
  if (
    page > 1 &&
    listQ.isSuccess &&
    !listQ.isPlaceholderData &&
    listQ.data.data.length === 0 &&
    listQ.data.meta.total > 0
  ) {
    setPage(1);
    setListRead((count) => count + 1);
  }

  const columns = memberColumns(setOpenMember);
  const filterBar = (
    <FilterBar
      searchLabel="Search members"
      searchPlaceholder="Username or member ID"
      searchValue={searchInput}
      onSearchChange={setSearchInput}
      filters={[
        {
          label: "Status",
          value: status,
          options: GOGOPASS_STATUS_OPTIONS,
          onChange: (value) => setStatus(parseStatusFilter(value)),
        },
      ]}
    />
  );

  const listData = listQ.data;
  const routeNotLive = listQ.isError && isRouteNotLive(listQ.error);
  // The last list's No match is not this list's answer (#5812 review r3, M1).
  const listWaiting =
    !routeNotLive &&
    (listQ.isPending ||
      listQ.isError ||
      (listQ.isPlaceholderData && listData?.meta.total === 0));
  let list: ReactNode;
  if (routeNotLive) {
    list = null;
  } else if (listWaiting) {
    list = (
      <>
        {listQ.isError ? null : <RowsLoading />}
        <ErrorLine
          error={listQ.isError ? listQ.error : null}
          op="read"
          about="Could not load GoGoPass members."
          onRetry={() => void listQ.refetch()}
          onReload={() => void listQ.refetch()}
          listHref={LIST_HREF}
        />
      </>
    );
  } else if (listData && listData.meta.total === 0) {
    // The total decides, not this page's rows: a page past the end has none.
    list =
      search !== "" || status !== "" ? (
        <StateBlock
          variant="empty"
          title="No members match this search"
          text="Check the username or member ID, or pick another status."
          onClearFilters={() => {
            setSearchInput("");
            settleSearch("");
            setStatus("");
          }}
        />
      ) : (
        <StateBlock
          variant="empty"
          title="No members yet"
          text="Members show here once they buy GoGoPass in the app store."
        />
      );
  } else if (listData && listData.data.length === 0 && listQ.isFetching) {
    // No rows to show yet, but members exist: page 1 is on its way.
    list = <RowsLoading />;
  } else if (listData) {
    list = (
      <DataTable
        title="Members"
        columns={columns}
        rows={listData.data}
        rowKey={(row) => row.userId}
        selectedKey={openMember?.userId ?? null}
        minWidth={900}
        stacked={{
          title: (row) =>
            `GoGoPass member ${gogopassMemberName(row) ?? row.userId}`,
          status: "status",
          facts: ["joined", "store", "withdrawals"],
          action: "view",
        }}
        pager={{
          page,
          pageSize: pageSize,
          total: listData.meta.total,
          onPageChange: setPage,
          onPageSizeChange: (size: number) => {
            setPageSize(size);
            setPage(1);
          },
        }}
        pagerPlacement="inside"
      />
    );
  } else {
    list = <RowsLoading />;
  }

  return (
    <>
      <PilotPart query={summaryQ} />

      <MembersSection>
        {listQ.isError && isRouteNotLive(listQ.error) ? (
          <StateBlock variant="waiting">
            <div className="flex min-w-0 flex-col gap-3">
              {filterBar}
              <DataTable
                title="Members"
                columns={columns}
                rows={[]}
                rowKey={(row) => row.userId}
                minWidth={900}
                // No `stacked`: this greyed table has no rows, and its column
                // heads are what shows what will appear, at 390 too (#5707).
              />
            </div>
          </StateBlock>
        ) : (
          <>
            {filterBar}
            <div aria-busy={listQ.isFetching} className="flex min-w-0 flex-col">
              {list}
            </div>
          </>
        )}
      </MembersSection>

      <DetailPanelDock>
        <GoGoPassMemberPanel
          member={openMember}
          onClose={() => setOpenMember(null)}
        />
      </DetailPanelDock>
    </>
  );
}

/** The 3 frames and what a member gets: one read, one part. */
function PilotPart({
  query,
}: {
  query: UseQueryResult<AdminV2GoGoPassSummaryResponse>;
}) {
  if (query.isError && isRouteNotLive(query.error)) {
    return (
      <StateBlock variant="waiting">
        <div className="flex flex-col gap-5">
          <SummaryFrames totals={pilotFrames(null)} />
          <Benefits summary={null} />
        </div>
      </StateBlock>
    );
  }
  if (query.isPending || query.isError) {
    return (
      <>
        {query.isPending ? <FramesLoading /> : null}
        <ErrorLine
          error={query.isError ? query.error : null}
          op="read"
          about="Could not load the GoGoPass pilot."
          onRetry={() => void query.refetch()}
          onReload={() => void query.refetch()}
          listHref={LIST_HREF}
        />
      </>
    );
  }
  return (
    <>
      <SummaryFrames totals={pilotFrames(query.data)} />
      <Benefits summary={query.data} />
    </>
  );
}

/** Numbers exactly as the API sends them; null draws the frames with a dash. */
function pilotFrames(
  summary: AdminV2GoGoPassSummaryResponse | null,
): SummaryTotal[] {
  if (!summary) {
    return [
      { label: "Members in the pilot", value: EMPTY_VALUE, unit: "" },
      { label: "Free withdrawals this month", value: EMPTY_VALUE, unit: "" },
      { label: "Extra Quest points given", value: EMPTY_VALUE, unit: "" },
    ];
  }
  const { pilotMembers, pilotCap, feesWaived } = summary;
  return [
    {
      label: "Members in the pilot",
      value: pilotMembers,
      unit: `of ${pilotCap}`,
      barLabel: `${pilotMembers} of ${pilotCap} pilot places taken`,
      // The bar's grey part is the places left; it is drawn, never printed.
      segments: [
        { value: pilotMembers, color: "green" },
        { value: Math.max(0, pilotCap - pilotMembers), color: "grey" },
      ],
    },
    {
      label: "Free withdrawals this month",
      value: summary.freeWithdrawalsUsed,
      unit: "used",
      sub: `${formatMoney(feesWaived.amount, feesWaived.currency)} waived`,
    },
    {
      label: "Extra Quest points given",
      value: summary.extraQuestPoints,
      unit: summary.extraQuestPoints === 1 ? "point" : "points",
    },
  ];
}

/** Read only: the benefits and the cap are fixed in the server code. */
function Benefits({
  summary,
}: {
  summary: AdminV2GoGoPassSummaryResponse | null;
}) {
  const lines = summary ? gogopassBenefitLines(summary.benefits) : null;
  return (
    <KeyValueList
      title="What a member gets"
      labelWidth={140}
      parts={[
        {
          items: [
            { label: "Quest points", value: lines?.quest ?? EMPTY_VALUE },
            {
              label: "Free withdrawals",
              value: lines?.withdrawals ?? EMPTY_VALUE,
            },
            {
              label: "Pilot cap",
              value: summary ? `${summary.pilotCap} members` : EMPTY_VALUE,
            },
          ],
        },
      ]}
    />
  );
}

function memberColumns(
  onView: (row: AdminV2GoGoPassMember) => void,
): DataTableColumn<AdminV2GoGoPassMember>[] {
  return [
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1.4fr)",
      // D3: the username over the ID; the kit cell shows the ID alone, with
      // "Copy user ID", when there is none.
      cell: (row) => (
        <MemberCell name={gogopassMemberName(row)} id={row.userId} />
      ),
    },
    {
      key: "joined",
      header: "Joined",
      width: "120px",
      cell: (row) => <DateTimeCell value={row.joinedAt} />,
    },
    {
      key: "store",
      header: "Bought in",
      width: "120px",
      cell: (row) => <TextCell>{gogopassStoreWords(row.store)}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "130px",
      cell: (row) => <StatusPill {...gogopassStatusPill(row.status)} />,
    },
    {
      key: "withdrawals",
      header: "Free withdrawals used",
      width: "160px",
      cell: (row) => <TextCell>{row.freeWithdrawalsUsed}</TextCell>,
    },
    {
      key: "view",
      header: "View",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (row) => (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`View ${gogopassMemberName(row) ?? row.userId}`}
          onClick={() => onView(row)}
        >
          View
        </Button>
      ),
    },
  ];
}
