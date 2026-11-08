"use client";

import type {
  AdminV2StrandedAccount,
  AdminV2StrandedAccountsResponse,
} from "@gogocash/contracts";
import {
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { STRANDED_SEARCH_NOT_APPLIED_MESSAGE } from "@/lib/api/adminV2MoneyHomeApi";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import { distinctTitles } from "../ui/distinctTitles";
import FilterBar from "../ui/FilterBar";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import IdCopy from "../ui/IdCopy";
import Notice from "../ui/Notice";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import WhoOwnsItDialog from "./WhoOwnsItDialog";
import {
  accountLabel,
  contestedFrames,
  countLine,
  isSearchNotApplied,
  largestBalanceFirst,
  listLine,
  maskedEmail,
  maskedPhone,
  mayLinkContested,
  searchLine,
  searchProblem,
  serverWords,
  thbText,
} from "./contestedModel";
import {
  useStrandedAccounts,
  useStrandedSearch,
  type StrandedSearch,
} from "./useContestedData";

const SUBTITLE =
  "MyCashback accounts with a balance that no member is linked to. Link one only when you have verified who owns it, for example from the MyCashback registration email.";

const NOT_ALLOWED =
  "Seeing who claims an account and linking it need head-office access and withdrawal approval.";

const SEARCH_HINT =
  "Finds a whole account ID, email, buyer ID or phone number, never part of one. Each search is logged as a personal-data read.";

const MUTED = "text-ggc-body text-ggc-ink-muted m-0";

/** Said before the reason when a search shows no results: ignored or refused. */
const NO_RESULTS = "No search results.";

/**
 * Every press of Search since the admin app loaded. Module state, not
 * component state, so it survives leaving the page and coming back: each
 * press gets a query key no earlier press had, so it is its own request and
 * the API logs it once. A count kept per visit started again at 1, and a
 * press made while the last visit's search was still loading joined that
 * request, with no log row of its own (#5309).
 */
let searchPresses = 0;

/**
 * MyCashback contested, redesign page 14 (#4197), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=contested on /users/mycashback/contested.
 *
 * Boards: 1A the two frames, the server search and the accounts, largest
 * balance first, with a pager; 1B to 1D in WhoOwnsItDialog; 1E loading; 1F
 * nothing waiting; 1G could not load. Same API as the classic panel (#2889):
 * the list, then the preview and the adjudication. Every role reads the
 * list, so a refusal shows the server's words; only a head-office admin with
 * withdrawal approval gets "See who claims it" and Link. The search (#4195
 * BE-29) is a personal-data read the API logs: it is sent only when Search is
 * pressed, never through the address bar, and a server that ignores it never
 * has its whole list shown as results.
 */
export default function ContestedPage() {
  const { isHq, apiRole, can } = usePermissions();
  const mayLink = mayLinkContested(isHq, apiRole, can);
  const query = useStrandedAccounts();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [draft, setDraft] = useState("");
  const searchArea = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState<StrandedSearch | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [resultsPage, setResultsPage] = useState(1);
  const [resultsPageSize, setResultsPageSize] =
    useState<number>(DEFAULT_PAGE_SIZE);
  const [opened, setOpened] = useState<AdminV2StrandedAccount | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const results = useStrandedSearch(search);

  const list = query.data;
  const sorted = useMemo(() => largestBalanceFirst(list?.rows ?? []), [list]);
  const found = useMemo(
    () => largestBalanceFirst(results.data?.rows ?? []),
    [results.data],
  );

  function open(row: AdminV2StrandedAccount) {
    // The pop-up is modal: while it is open no other account can replace it.
    if (opened !== null) return;
    setDone(null);
    setOpened(row);
  }

  function ask(q: string) {
    searchPresses += 1;
    setSearch({ q, press: searchPresses });
    setResultsPage(1);
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The text checked is the text sent: trimmed, as the API receives it.
    const q = draft.trim();
    const problem = searchProblem(q);
    if (problem) {
      setSearchError(problem);
      return;
    }
    setSearchError(null);
    if (!q) {
      setSearch(null);
      return;
    }
    ask(q);
  }

  // Clear search, Clear filters and the search's Try again each go away
  // once pressed: focus the search box, never the page body.
  function focusSearchBox() {
    searchArea.current
      ?.querySelector<HTMLInputElement>('input[type="search"]')
      ?.focus();
  }

  function clearSearch() {
    setDraft("");
    setSearch(null);
    setSearchError(null);
    focusSearchBox();
  }

  let body: ReactNode;
  if (query.isError) {
    body = isRefusal(query.error) ? (
      <p className={MUTED}>{serverWords(query.error)}</p>
    ) : (
      <StateBlock
        variant="error"
        what="MyCashback accounts"
        reason={serverWords(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (query.isPending || !list) {
    body = (
      <>
        <StateBlock
          variant="loading"
          shape="frames"
          count={2}
          label="Loading account counts"
        />
        <StateBlock
          variant="loading"
          shape="rows"
          count={5}
          label="Loading MyCashback accounts"
        />
      </>
    );
  } else if (list.rows.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="Nothing waiting"
        text="No MyCashback account with a balance is waiting for an owner."
      />
    );
  } else {
    const fullList = (
      <AccountsSection
        headingId="contested-list-heading"
        heading="Accounts"
        title="MyCashback accounts"
        list={list}
        rows={sorted}
        line={listLine(list)}
        mayLink={mayLink}
        openedId={opened?.account_id ?? null}
        onOpen={open}
        page={page}
        pageSize={pageSize}
        onPage={setPage}
        onPageSize={(size) => {
          setPageSize(size);
          setPage(1);
        }}
      />
    );
    // What a screen reader hears once a search has its answer. A failed
    // search says nothing here: its "Could not load" box is an alert.
    let said = "";
    let listArea: ReactNode;
    if (search === null) {
      listArea = fullList;
    } else if (results.isError && isSearchNotApplied(results.error)) {
      said = `${NO_RESULTS} ${STRANDED_SEARCH_NOT_APPLIED_MESSAGE}`;
      // The server sent its whole list: it is shown as the list, never as results.
      listArea = (
        <>
          <Notice tone="rule">{STRANDED_SEARCH_NOT_APPLIED_MESSAGE}</Notice>
          {fullList}
        </>
      );
    } else if (results.isError && isRefusal(results.error)) {
      said = `${NO_RESULTS} ${serverWords(results.error)}`;
      listArea = <p className={MUTED}>{serverWords(results.error)}</p>;
    } else if (results.isError) {
      listArea = (
        <StateBlock
          variant="error"
          what="search results"
          reason={serverWords(results.error)}
          onRetry={() => {
            focusSearchBox();
            ask(search.q);
          }}
        />
      );
    } else if (!results.data) {
      listArea = (
        <StateBlock
          variant="loading"
          shape="rows"
          count={3}
          label="Searching MyCashback accounts"
        />
      );
    } else if (results.data.rows.length === 0) {
      said = `Search results: ${countLine(results.data)}`;
      listArea = (
        <StateBlock
          variant="empty"
          title="No account matches this search"
          text="Search finds a whole account ID, email, buyer ID or phone number, never part of one."
          onClearFilters={clearSearch}
        />
      );
    } else {
      said = `Search results: ${countLine(results.data)}`;
      listArea = (
        <AccountsSection
          headingId="contested-results-heading"
          heading="Search results"
          title="Search results"
          list={results.data}
          rows={found}
          line={searchLine(results.data)}
          mayLink={mayLink}
          openedId={opened?.account_id ?? null}
          onOpen={open}
          page={resultsPage}
          pageSize={resultsPageSize}
          onPage={setResultsPage}
          onPageSize={(size) => {
            setResultsPageSize(size);
            setResultsPage(1);
          }}
        />
      );
    }
    body = (
      <>
        {mayLink ? null : <p className={MUTED}>{NOT_ALLOWED}</p>}
        <SummaryFrames totals={contestedFrames(list)} />
        <form
          onSubmit={submitSearch}
          className="flex flex-wrap items-end gap-3"
        >
          <div ref={searchArea} className="min-w-0 flex-auto">
            <FilterBar
              searchLabel="Search MyCashback accounts"
              searchPlaceholder="Account ID, email, buyer ID or phone"
              searchValue={draft}
              onSearchChange={setDraft}
            />
          </div>
          <Button type="submit" variant="secondary">
            Search
          </Button>
          {search ? (
            <Button variant="secondary" onClick={clearSearch}>
              Clear search
            </Button>
          ) : null}
        </form>
        <p className={MUTED}>{SEARCH_HINT}</p>
        {searchError ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {searchError}
          </p>
        ) : null}
        {/* Always on the page while the list shows, so each search's
            answer is announced (WCAG 4.1.3): a live region drawn with its
            first words is often not read. Every press shows the loading
            rows first, so the region empties before each answer and the
            same answer twice is announced twice. */}
        <p role="status" className="sr-only">
          {said}
        </p>
        {listArea}
      </>
    );
  }

  // While the pop-up is open the page behind it is inert: nothing on it can
  // be focused or pressed, so no other account can replace the pop-up.
  return (
    <div
      inert={mayLink && opened !== null}
      className="relative flex min-w-0 flex-col gap-6"
    >
      <PageHeader
        title="MyCashback contested"
        icon="warning"
        tile="warning"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {done ? <Notice tone="confirmation">{done}</Notice> : null}
      {body}
      {mayLink && opened ? (
        <WhoOwnsItDialog
          key={opened.account_id}
          account={opened}
          onClose={() => setOpened(null)}
          onLinked={(message) => {
            setDone(message);
            setOpened(null);
            // A new logged search only when the admin asks for one.
            setSearch(null);
            void query.refetch();
          }}
          onAnswered={() => void query.refetch()}
        />
      ) : null}
    </div>
  );
}

/** A heading with its count, the order line and the accounts table with its pager. */
function AccountsSection({
  headingId,
  heading,
  title,
  list,
  rows,
  line,
  mayLink,
  openedId,
  onOpen,
  page,
  pageSize,
  onPage,
  onPageSize,
}: {
  headingId: string;
  heading: string;
  title: string;
  list: Pick<AdminV2StrandedAccountsResponse, "rows" | "total" | "truncated">;
  rows: readonly AdminV2StrandedAccount[];
  line: string;
  mayLink: boolean;
  openedId: string | null;
  onOpen: (row: AdminV2StrandedAccount) => void;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * pageSize, current * pageSize);
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          id={headingId}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          {heading}
        </h2>
        <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
          {countLine(list)}
        </span>
      </div>
      <p className={MUTED}>{line}</p>
      <DataTable
        title={title}
        columns={accountColumns(mayLink, onOpen)}
        rows={pageRows}
        rowKey={(row) => row.account_id}
        selectedKey={openedId}
        minWidth={880}
        stacked={accountStacked(pageRows, mayLink)}
        pager={{
          page: current,
          pageSize,
          total: rows.length,
          onPageChange: onPage,
          onPageSizeChange: onPageSize,
        }}
      />
    </section>
  );
}

/**
 * Below 768px an account is a card (#5707 S12): headed by its account (the
 * buyer ID, or the account ID when it has none, as the table and See who
 * claims it name it), with the phone, the email and the balance under it, and
 * See who claims it as its action for an admin who may link. The account with
 * its Copy button sits under More details. Two accounts with one buyer ID add
 * the account ID, so two cards never share a heading. An admin who may not
 * link has no Action column, so the card names no action.
 */
function accountStacked(
  rows: readonly AdminV2StrandedAccount[],
  mayLink: boolean,
): DataTableStacked<AdminV2StrandedAccount> {
  return {
    title: distinctTitles(
      rows,
      (row) => `MyCashback account ${accountLabel(row)}`,
      (row) => `ID ${row.account_id}`,
    ),
    facts: ["phone", "email", "balance"],
    ...(mayLink ? { action: "action" } : {}),
  };
}

function accountColumns(
  mayLink: boolean,
  onOpen: (row: AdminV2StrandedAccount) => void,
): DataTableColumn<AdminV2StrandedAccount>[] {
  const columns: DataTableColumn<AdminV2StrandedAccount>[] = [
    {
      key: "account",
      header: "Account",
      width: "240px",
      cell: (row) => (
        <IdCopy
          id={accountLabel(row)}
          copyLabel={`Copy account ${accountLabel(row)}`}
          size="id-body"
        />
      ),
    },
    {
      key: "phone",
      header: "Phone",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell>{maskedPhone(row.phone)}</TextCell>,
    },
    {
      key: "email",
      header: "Email",
      width: "minmax(0, 1.4fr)",
      cell: (row) => <TextCell>{maskedEmail(row.email)}</TextCell>,
    },
    {
      key: "balance",
      header: "Balance",
      width: "150px",
      type: "money",
      cell: (row) => <TextCell strong>{thbText(row.balance_thb)}</TextCell>,
    },
  ];
  if (!mayLink) return columns;
  return [
    ...columns,
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "170px",
      align: "end",
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`See who claims it, account ${accountLabel(row)}`}
          onClick={() => onOpen(row)}
        >
          See who claims it
        </Button>
      ),
    },
  ];
}
