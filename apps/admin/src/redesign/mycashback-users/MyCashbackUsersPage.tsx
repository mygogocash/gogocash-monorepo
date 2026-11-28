"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useMemberListSearch } from "@/hooks/useHandedSearch";
import { usePermissions } from "@/hooks/usePermissions";
import { getMyCashbackUsersSummary } from "@/lib/api/adminV2SharedApi";
import { listMyCashbackUsers } from "@/lib/api/myCashbackUsersApi";
import { LINKED_SEARCH_NOT_KEPT } from "@/lib/linkedSearchHandoff";
import { isHqCountrySet, meetsApiRoleFloor } from "@/lib/rbac";
import { formatPhoneDisplay } from "@/utils/helper";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import FilterBar from "../ui/FilterBar";
import StateBlock from "../ui/StateBlock";
import { useAddressView } from "../ui/useAddressView";
import SummaryFrames from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import {
  mcbPagePatch,
  mcbSizePatch,
  mcbSortPatch,
  mcbStatusPatch,
  mcbViewCorrection,
  parseMcbPageSize,
  parseMcbSort,
  parseMcbStatus,
} from "./myCashbackAddress";
import MyCashbackAccountPanel, {
  McbStatusPills,
} from "./MyCashbackAccountPanel";
import {
  SORT_OPTIONS,
  accountListBalance,
  accountName,
  capSearch,
  emptyCopy,
  frameTypes,
  listQuery,
  parseSort,
  pressedFrame,
  sortCaption,
  summaryQuery,
  type McbFilters,
  type McbFrame,
  type McbRow,
} from "./myCashbackUsersModel";

/** The react-query root for this page's reads. */
const QUERY_ROOT = ["mycashback-users", "v2"] as const;
const SEARCH_DEBOUNCE_MS = 300;
const CONTESTED_PATH = "/users/mycashback/contested";
const LIST_PATH = "/users/mycashback";

/**
 * Below 768px an account is a card (#5707 S12): headed by its name and its
 * MyCashback ID, with its status beside the heading, the email, the phone and
 * the balance under it, and View as its action. The Member column (name and ID
 * with Copy) sits under More details.
 */
const ACCOUNT_STACKED: DataTableStacked<McbRow> = {
  title: (row) => `MyCashback account of ${accountName(row)}, ${row._id}`,
  status: "status",
  facts: ["email", "phone", "balance"],
  action: "action",
};

/**
 * MyCashback users (redesign tab 24, #4210). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=mycashback-users on `/users/mycashback`.
 *
 * Boards: 1A MyCashback users, 1B One account opened, 1C No match,
 * 1D Loading, 1E Could not load. Support finds an old MyCashback account, sees
 * its balance and whether a GoGoCash member is linked to it: pick linked, not
 * linked or banned, search, open the account. Read only. The three counts are
 * served (#4361); the panel's Open member reaches the page today's View info
 * opens; what no read gives yet waits on the server.
 *
 * Accounts from the old app have no country, so the server shows them to head
 * office only; any other admin is told why instead of an empty list.
 */
export default function MyCashbackUsersPage() {
  const searchParams = useSearchParams();
  const { countrySet = "all", apiRole, can } = usePermissions();
  const canFetch = isHqCountrySet(countrySet);
  // MyCashback contested as the menu shows it: withdraw:approve, with the
  // approver floor (AppSidebarContent).
  const canOpenContested = meetsApiRoleFloor(apiRole, "approver", () =>
    can("withdraw:approve"),
  );

  // A link from the global search, cut to what the server takes:
  // `?search=<id>`, or a typed email, phone or name handed over in memory
  // (`?ref=`, #5862 P-L4), which is gone after a reload (`searchLost`).
  // Read once per address, so a search the tab later drops from memory does
  // not clear this page's filter (#5862 review L2).
  const handedSearch = useMemberListSearch(searchParams);
  const searchLost = handedSearch.lost;
  const searchFromUrl = capSearch(handedSearch.search).trim();
  // The frame, the sort, the page, Show and the open account are in the
  // address (#5707 S13, with the founder's ruling of 28 Nov 2026): fixed
  // words, numbers and an account id. The words typed into Search stay in
  // this component. `search` and `ref` are the handoff's, and no write here
  // names them.
  const address = useAddressView();
  const { replace, openRecord, closeRecord, dropRecord } = address;
  const [searchInput, setSearchInput] = useState(searchFromUrl);
  const [search, setSearch] = useState(searchFromUrl);
  const filters: McbFilters = {
    search,
    status: parseMcbStatus(address.params),
    sort: parseMcbSort(address.params),
  };
  const pageSize = parseMcbPageSize(address.params);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // The address page was chosen under one search. The render after a new
  // search still has the old address page, so it reads page 1; the old page
  // stays ignored until the address page changes. A deep link's page stays.
  const [pageSearch, setPageSearch] = useState(search);
  const [seenPage, setSeenPage] = useState(address.page);
  if (address.page !== seenPage) {
    setSeenPage(address.page);
    setPageSearch(search);
  }
  const page = pageSearch === search ? address.page : 1;

  // A new link to this page while it is open takes its search, from page 1.
  const [seenSearch, setSeenSearch] = useState(searchFromUrl);
  if (searchFromUrl !== seenSearch) {
    setSeenSearch(searchFromUrl);
    setSearchInput(searchFromUrl);
    setSearch(searchFromUrl);
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      const next = searchInput.trim();
      setSearch((was) => (was === next ? was : next));
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const patch = mcbViewCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  // The first run is the address the page opened on. A later search only
  // drops the page; the typed words are not written.
  const searchSeen = useRef<string | null>(null);
  useEffect(() => {
    if (searchSeen.current === search) return;
    const first = searchSeen.current === null;
    searchSeen.current = search;
    if (first) return;
    replace(mcbPagePatch(1));
  }, [search, replace]);

  const params = listQuery(filters, page, pageSize);
  const listQ = useQuery({
    queryKey: [...QUERY_ROOT, "list", params],
    queryFn: () => listMyCashbackUsers(params),
    enabled: canFetch,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const countsParams = summaryQuery(filters);
  const countsQ = useQuery({
    queryKey: [...QUERY_ROOT, "summary", countsParams],
    queryFn: () => getMyCashbackUsersSummary(countsParams),
    enabled: canFetch,
    retry: false,
  });

  const rows: readonly McbRow[] = canFetch
    ? ((listQ.data?.data ?? []) as McbRow[])
    : [];
  const total = canFetch ? (listQ.data?.pagination?.total ?? 0) : 0;
  // The open account as the list sends it now; the panel closes when it
  // leaves the page, rather than showing an older copy.
  const openedId = address.openId;
  const opened = openedId
    ? (rows.find((row) => row._id === openedId) ?? null)
    : null;
  // Once a new page or filter has loaded without it, or failed to load, drop
  // it from the address, so it does not open again on its own when the list
  // comes back to it. While the next read runs, the previous rows (with the
  // open account) stay.
  const listSettled =
    listQ.isError || (listQ.isSuccess && !listQ.isPlaceholderData);
  const missingOpen =
    openedId !== null && opened === null && listSettled ? openedId : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  // A deep link or Back to a page the list no longer fills steps back to
  // page 1 once the read has settled.
  const stalePage =
    canFetch &&
    listQ.isSuccess &&
    !listQ.isPlaceholderData &&
    page > 1 &&
    rows.length === 0;
  useEffect(() => {
    if (stalePage) replace(mcbPagePatch(1));
  }, [stalePage, replace]);

  const pickFrame = (next: McbFrame | "") => replace(mcbStatusPatch(next));
  const clearFilters = () => {
    setSearchInput("");
    setSearch("");
    replace(mcbStatusPatch(""));
  };
  // Board 1C: the search only. A pressed frame stays pressed, on screen.
  const clearSearch = () => {
    setSearchInput("");
    setSearch("");
  };
  const copyId = async (id: string) => {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(id);
      setToast({ title: "MyCashback ID copied", text: id });
    } catch {
      setToast({ title: "Could not copy", text: `Copy it by hand: ${id}` });
    }
  };

  const columns: readonly DataTableColumn<McbRow>[] = [
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1.4fr)",
      cell: (row) => (
        <TextCell
          strong
          id={{ value: row._id, copyLabel: `Copy MyCashback ID ${row._id}` }}
        >
          {accountName(row)}
        </TextCell>
      ),
    },
    {
      key: "email",
      header: "Email",
      width: "minmax(0, 1.2fr)",
      cell: (row) => <TextCell>{row.email?.trim() || EMPTY_VALUE}</TextCell>,
    },
    {
      key: "phone",
      header: "Phone",
      width: "140px",
      cell: (row) => (
        <TextCell>
          {formatPhoneDisplay(row.phoneNumber) || EMPTY_VALUE}
        </TextCell>
      ),
    },
    {
      key: "balance",
      header: "Balance",
      width: "140px",
      type: "money",
      cell: (row) => {
        const [first, ...more] = accountListBalance(row);
        return (
          <TextCell strong sub={more.length > 0 ? more.join(" · ") : undefined}>
            {first}
          </TextCell>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      width: "120px",
      cell: (row) => <McbStatusPills row={row} />,
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "72px",
      align: "end",
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`View MyCashback account of ${accountName(row)}`}
          onClick={() => openRecord(row._id)}
        >
          View
        </Button>
      ),
    },
  ];

  const pressed = pressedFrame(filters.status);
  const countsLoading = !countsQ.data && !countsQ.isError;
  // The frames are the page's only status filter, so once drawn they stay on
  // screen, pressable, whatever the counts do: with a dash (never 0, never
  // the last search's numbers) while they load or after they fail. Board 1D's
  // grey frames show only before the frames are first drawn, so a frame the
  // keyboard is on is never swapped for a skeleton under it.
  const [framesDrawn, setFramesDrawn] = useState(false);
  const framesLoading = countsLoading && !pressed && !framesDrawn;
  if (canFetch && !framesLoading && !framesDrawn) {
    setFramesDrawn(true);
  }

  let frames: ReactNode = null;
  if (canFetch) {
    const counts = framesLoading ? (
      <StateBlock
        variant="loading"
        shape="frames"
        count={3}
        label="Loading the account counts"
      />
    ) : (
      <>
        <SummaryFrames
          totals={[]}
          types={frameTypes(
            countsQ.isError ? null : (countsQ.data?.summary?.counts ?? null),
          )}
          pressedKey={pressed}
          onToggle={(key) =>
            pickFrame(filters.status === key ? "" : (key as McbFrame))
          }
        />
        {countsLoading ? (
          <span role="status" className="sr-only">
            Loading the account counts
          </span>
        ) : null}
      </>
    );
    frames = (
      <div className="flex flex-col gap-2">
        {counts}
        {/* Board 1A draws "37 still hold money" on Not linked. No count
            carries it yet: greyed, never a number. The kit's frame is a
            button, so neither this nor the link can sit inside it. The
            pointer to MyCashback contested shows to whoever the menu shows
            that page to. */}
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
          <div
            role="group"
            aria-label="Not linked accounts that still hold money"
          >
            <StateBlock variant="waiting">
              <span className="text-ggc-caption text-ggc-ink-faint">
                {`${EMPTY_VALUE} not linked accounts still hold money`}
              </span>
            </StateBlock>
          </div>
          {canOpenContested ? (
            <ButtonLink variant="text" href={CONTESTED_PATH}>
              See MyCashback contested
            </ButtonLink>
          ) : null}
        </div>
        <ErrorLine
          error={countsQ.isError ? countsQ.error : null}
          op="read"
          about="Could not load the account counts."
          onRetry={() => void countsQ.refetch()}
          onReload={() => void countsQ.refetch()}
          listHref={LIST_PATH}
        />
      </div>
    );
  }

  let body: ReactNode;
  if (!canFetch) {
    body = (
      <StateBlock
        variant="empty"
        title="MyCashback accounts are for head office"
        text="Accounts from the old MyCashback app have no country, so only a head office admin sees them."
      />
    );
  } else if (
    // Pending and a failed read share one line, so a wait's status region is
    // already there. An empty list kept from the last read while the next one
    // runs stays on the loading branch: its "nothing for X" would speak for
    // filters the server has not answered.
    listQ.isPending ||
    (listQ.isPlaceholderData && rows.length === 0) ||
    listQ.isError
  ) {
    const listWaiting =
      listQ.isPending || (listQ.isPlaceholderData && rows.length === 0);
    body = (
      <>
        {listWaiting ? (
          <StateBlock
            variant="loading"
            shape="rows"
            count={6}
            label="Loading MyCashback accounts"
          />
        ) : null}
        <ErrorLine
          error={listQ.isError ? listQ.error : null}
          op="read"
          about="Could not load the MyCashback accounts."
          onRetry={() => void listQ.refetch()}
          onReload={() => void listQ.refetch()}
          listHref={LIST_PATH}
        />
      </>
    );
  } else if (rows.length === 0) {
    const copy = emptyCopy(filters);
    body = (
      <StateBlock
        variant="empty"
        title={copy.title}
        text={copy.text}
        onClearFilters={copy.clear === "filters" ? clearFilters : undefined}
        // Board 1C says "Clear search"; the kit's own button says "Clear
        // filters", so the drawn words go in its action slot. Under a pressed
        // frame, "Show every status" comes first: it keeps the search and
        // lets go of the frame that may hide the account.
        action={
          copy.clear === "search" ? (
            <>
              {copy.showEveryStatus ? (
                <Button variant="secondary" onClick={() => pickFrame("")}>
                  Show every status
                </Button>
              ) : null}
              <Button variant="secondary" onClick={clearSearch}>
                Clear search
              </Button>
            </>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <DataTable
        title="MyCashback users"
        columns={columns}
        rows={rows}
        rowKey={(row) => row._id}
        selectedKey={opened?._id ?? null}
        stacked={ACCOUNT_STACKED}
        pager={{
          page,
          pageSize,
          total,
          onPageChange: (next) => replace(mcbPagePatch(next)),
          onPageSizeChange: (size) => replace(mcbSizePatch(size)),
        }}
      />
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="MyCashback users"
        icon="users"
        subtitle="Members from the old MyCashback app and their balances. A balance is withdrawn in GoGoCash once the account is linked to a member."
      />

      {frames}

      <section
        aria-label="MyCashback accounts"
        aria-busy={canFetch && listQ.isFetching}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-col gap-0.5">
          <h2 className="text-ggc-section-title m-0 font-bold">
            MyCashback users
          </h2>
          {canFetch ? (
            <span className="text-ggc-body text-ggc-ink-muted">
              {sortCaption(filters.sort)}
            </span>
          ) : null}
        </div>
        {/* Outside head office nothing is read, so no Search or Sort is
            offered that would change nothing. */}
        {canFetch ? (
          <FilterBar
            searchLabel="Search MyCashback accounts"
            searchPlaceholder="Name, email, phone or MyCashback ID"
            searchValue={searchInput}
            onSearchChange={(value) => setSearchInput(capSearch(value))}
            filters={[
              {
                label: "Sort",
                value: filters.sort,
                options: SORT_OPTIONS,
                onChange: (value) => replace(mcbSortPatch(parseSort(value))),
              },
            ]}
          />
        ) : null}
        {canFetch && searchLost && !filters.search ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {LINKED_SEARCH_NOT_KEPT}
          </p>
        ) : null}
        {body}
      </section>

      <DetailPanelDock>
        <MyCashbackAccountPanel
          row={opened}
          onClose={() => closeRecord()}
          onCopyId={(id) => void copyId(id)}
        />
      </DetailPanelDock>

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
