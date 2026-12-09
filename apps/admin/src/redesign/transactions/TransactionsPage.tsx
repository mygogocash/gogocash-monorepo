"use client";

import type {
  AdminV2TransactionRow,
  AdminV2TransactionType,
} from "@gogocash/contracts";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getTransactionList } from "@/lib/api/adminV2MoneyHomeApi";
import { getPlatformActivity } from "@/lib/api/adminV2SharedApi";
import { downloadCsv } from "@/lib/csvExport";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { canFetchForCountrySet } from "@/lib/rbac";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import RangeToggle, { FILED_RANGES } from "../ui/RangeToggle";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import { useAddressView } from "../ui/useAddressView";
import TransactionPanel, {
  TransactionStatus,
  type FlagRequest,
} from "./TransactionPanel";
import {
  exportTransactionsCsv,
  getTransactionRecord,
  setTransactionFlag,
} from "./transactionsApi";
import {
  parseTransactionsView,
  transactionsFlaggedPatch,
  transactionsPagePatch,
  transactionsRangePatch,
  transactionsSizePatch,
  transactionsStatusPatch,
  transactionsTypePatch,
  transactionsViewCorrection,
} from "./transactionsAddress";
import {
  FLAG_OPTIONS,
  NO_FILTERS,
  STATUS_OPTIONS,
  TRANSACTIONS_QUERY_ROOT,
  TYPE_OPTIONS,
  canExportTransactions,
  canFlagTransactions,
  countQuery,
  exportCutLine,
  exportFileName,
  exportNote,
  exportQuery,
  flagActivityKey,
  flagActivityQuery,
  flagNote,
  isFiltered,
  listQuery,
  mayStillRemove,
  savedRow,
  transactionMoney,
  transactionWhat,
  type TransactionFilters,
  type TypeFilter,
} from "./transactionsModel";

const SEARCH_DEBOUNCE_MS = 300;
const COUNT = new Intl.NumberFormat("en-US");
const NO_ANSWER = "The server did not answer.";
/** The UTF-8 byte-order mark, so a spreadsheet reads Thai and Vietnamese. */
const BOM = "\uFEFF";

const FRAMES: readonly {
  key: AdminV2TransactionType;
  label: string;
  color: SummaryType["color"];
  one: string;
  many: string;
}[] = [
  {
    key: "conversion",
    label: "Cashback conversions",
    color: "mint",
    one: "conversion",
    many: "conversions",
  },
  {
    key: "withdrawal",
    label: "Withdrawals",
    color: "blue",
    one: "withdrawal",
    many: "withdrawals",
  },
];

/**
 * Below 768px a transaction is a card (#5707 S12): headed by what it is and
 * its ID, with when, the member and the amount, its status beside the heading
 * and View as its action. No h2 sits between the page's h1 and the list, so
 * the cards are h2.
 */
const TRANSACTION_STACKED: DataTableStacked<AdminV2TransactionRow> = {
  title: (row) => `${transactionWhat(row)} ${row._id}`,
  status: "status",
  facts: ["when", "member", "amount"],
  action: "action",
  headingLevel: 2,
};

type FlagWrite = {
  row: AdminV2TransactionRow;
  request: FlagRequest;
};

/**
 * Remove flag's second look found the flag changed since the panel read it,
 * so nothing was sent (review round 3, F3).
 */
class FlagChangedError extends Error {
  constructor() {
    super(
      "It changed while this panel was open, so nothing was sent. The flag is shown again as stored now.",
    );
  }
}

/**
 * Reads the stored record and the newest flag event again, then throws
 * unless the flag is still the admin's flag the panel showed
 * (`mayStillRemove`). A read that fails throws its own error: nothing is
 * sent on a guess. The server's own refusal to clear a system flag is #5305.
 */
async function checkStillAdmins(
  row: AdminV2TransactionRow,
  shownReason: string | null,
): Promise<void> {
  const [record, activity] = await Promise.all([
    getTransactionRecord(row._id),
    getPlatformActivity(flagActivityQuery(row._id)),
  ]);
  if (!mayStillRemove(record, row._id, activity.data ?? [], shownReason)) {
    throw new FlagChangedError();
  }
}

type ExportRun = {
  query: ReturnType<typeof exportQuery>;
  /** The list's total for the same filters, so the toast can say the file was cut. */
  matched: number;
};

/**
 * Transactions (redesign page 16, #4199). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=transactions on `/transactions`.
 *
 * Boards: 1A Transactions, 1B One opened, flag a dispute, 1C Flagged,
 * 1D Loading, 1E No match, 1F Could not load. Support finds what happened in
 * one member's wallet (cashback in, withdrawals out) and flags it when the
 * member disputes it. Conversions and withdrawals come from one list route
 * (`GET /admin/transactions`), newest first; each amount stays in its own
 * currency and nothing on the page adds amounts.
 */
export default function TransactionsPage() {
  const queryClient = useQueryClient();
  const { apiRole, can, countrySet = "all", isHq } = usePermissions();
  const canFetch = canFetchForCountrySet(countrySet);
  const mayFlag = canFlagTransactions(apiRole, can);
  const mayExport = canExportTransactions(apiRole);

  // Type, status, filed range, flagged-only, page and Show are in the address
  // (#5707 S13), and so is the open transaction's ID. A search stays here: it
  // can be a User ID, an account or a bank name. Every write patches the
  // current address, so a key this page does not own stays.
  const address = useAddressView();
  const { replace, openRecord, closeRecord, dropRecord } = address;
  const openId = address.openId;
  const { type, status, range, flaggedOnly, pageSize } = parseTransactionsView(
    address.params,
  );

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  // The address page was chosen under one search. For a render after a new
  // search the address still names the old page, and the API logs a search by
  // User ID with its page (#5303), so that render reads page 1. The old page
  // stays ignored until the address page changes; a deep link's page stays.
  const [pageSearch, setPageSearch] = useState(search);
  const [seenPage, setSeenPage] = useState(address.page);
  if (address.page !== seenPage) {
    setSeenPage(address.page);
    setPageSearch(search);
  }
  const page = pageSearch === search ? address.page : 1;

  // The row as it was opened, or as the server answered a flag write on it.
  // It is kept while the address names it, so a re-read that takes it off the
  // list (Remove flag on a flagged-only list) leaves the panel open until the
  // admin closes it. A click renders once before its address lands, so the
  // kept row also stands in while `openId` is still the previous one. The
  // address naming another transaction or none forgets it.
  const [kept, setKept] = useState<AdminV2TransactionRow | null>(null);
  const [shownOpenId, setShownOpenId] = useState(openId);
  if (openId !== shownOpenId) {
    setShownOpenId(openId);
    if (kept !== null && kept._id !== openId) setKept(null);
  }
  const [toast, setToast] = useState<ToastMessage | null>(null);

  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(searchInput.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const patch = transactionsViewCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  // The first run is the address the page opened on. A later search only
  // drops the page. The typed words are not written.
  const searchSeen = useRef<string | null>(null);
  useEffect(() => {
    if (searchSeen.current === search) return;
    const first = searchSeen.current === null;
    searchSeen.current = search;
    if (first) return;
    replace({ page: null });
  }, [search, replace]);

  const filters: TransactionFilters = {
    search,
    type,
    status,
    range,
    flaggedOnly,
  };

  const listParams = listQuery(filters, page, pageSize);
  const listQ = useQuery({
    queryKey: [...TRANSACTIONS_QUERY_ROOT, "list", listParams, countrySet],
    queryFn: () => getTransactionList(listParams),
    enabled: canFetch,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const conversionCount = countQuery(filters, "conversion");
  const withdrawalCount = countQuery(filters, "withdrawal");
  const conversionsQ = useQuery({
    queryKey: [
      ...TRANSACTIONS_QUERY_ROOT,
      "count",
      conversionCount,
      countrySet,
    ],
    queryFn: () => getTransactionList(conversionCount),
    enabled: canFetch,
    retry: false,
  });
  const withdrawalsQ = useQuery({
    queryKey: [
      ...TRANSACTIONS_QUERY_ROOT,
      "count",
      withdrawalCount,
      countrySet,
    ],
    queryFn: () => getTransactionList(withdrawalCount),
    enabled: canFetch,
    retry: false,
  });

  const rows: readonly AdminV2TransactionRow[] = canFetch
    ? (listQ.data?.data ?? [])
    : [];
  const total = canFetch ? (listQ.data?.meta?.total ?? 0) : 0;
  // The last answer is not this read's: the previous page's rows stay on
  // screen while this one loads.
  const settled = listQ.isSuccess && !listQ.isPlaceholderData;

  // A deep link or a Back opens a row the list on screen has. No other record
  // is read for an ID in the address: one the list does not have is dropped
  // once the list has answered. A bad `open` leaves through `useAddressView`.
  const fromList =
    openId === null ? null : (rows.find((row) => row._id === openId) ?? null);
  if (fromList !== null && kept === null) setKept(fromList);
  const keptHere = kept !== null && (openId === null || kept._id === openId);
  const opened = keptHere ? kept : fromList;
  const missingOpen =
    settled && openId !== null && opened === null ? openId : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  // A page past the end (a removed flag took the last row out of the
  // flagged-only list): step back to the last page that has rows.
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const stalePage = canFetch && settled && page > lastPage;
  useEffect(() => {
    if (stalePage) replace(transactionsPagePatch(lastPage));
  }, [stalePage, lastPage, replace]);

  // A write that ends with the flag read again (saved, or found changed by
  // Remove flag's second look) redraws the panel's flag block and takes away
  // the pressed button; the block then takes focus. Counted per row, so a
  // write that ends after another row opened moves nothing.
  const [redrawn, setRedrawn] = useState<Readonly<Record<string, number>>>({});

  // Reads the row's flag again: who flagged it is dropped, never drawn again;
  // the rest (the list, the counts, the stored record) is read again.
  const readFlagAgain = (row: AdminV2TransactionRow) => {
    setRedrawn((was) => ({ ...was, [row._id]: (was[row._id] ?? 0) + 1 }));
    queryClient.removeQueries({ queryKey: flagActivityKey(row._id) });
    void queryClient.invalidateQueries({ queryKey: TRANSACTIONS_QUERY_ROOT });
  };

  // One flag write at a time, whichever transaction is open. The ref drops a
  // second press that lands before the page draws the first one as running.
  const writing = useRef(false);
  const flagWrite = useMutation({
    onSettled: () => {
      writing.current = false;
    },
    mutationFn: async ({ row, request }: FlagWrite) => {
      if (!request.flagged) {
        await checkStillAdmins(row, request.shownReason);
      }
      return setTransactionFlag({
        id: row._id,
        type: row.type,
        flagged: request.flagged,
        reason: request.note,
      });
    },
    onSuccess: (answer, { row, request }) => {
      const saved = savedRow(answer, row, request.flagged, request.note);
      setKept((was) => (was?._id === row._id ? saved : was));
      setToast(
        request.flagged
          ? {
              title: "Flag saved",
              text: `Flagged: ${transactionWhat(row)} · ${row._id}`,
            }
          : {
              title: "Flag removed",
              text: `${transactionWhat(row)} · ${row._id}`,
            },
      );
      readFlagAgain(row);
    },
    onError: (error, { row }) => {
      if (error instanceof FlagChangedError) readFlagAgain(row);
    },
  });

  // The filters and the count the admin sees when pressing Export.
  const exporter = useMutation({
    mutationFn: ({ query, matched }: ExportRun) =>
      exportTransactionsCsv(query).then((csv) => ({ csv, matched })),
    onSuccess: ({ csv, matched }) => {
      const fileName = exportFileName(new Date());
      downloadCsv(fileName, csv.startsWith(BOM) ? csv : `${BOM}${csv}`);
      const cut = exportCutLine(matched);
      setToast({
        title: "Export done",
        text: cut ? `${fileName}. ${cut}` : fileName,
      });
    },
  });

  const filtered = isFiltered(filters);
  const flagError =
    opened && flagWrite.isError && flagWrite.variables?.row._id === opened._id
      ? getApiErrorMessage(flagWrite.error, NO_ANSWER)
      : null;

  // A finished write's failure is cleared on a new row; a running one is
  // kept, so its result still arrives and the buttons stay off.
  const forgetFinishedWrite = () => {
    if (!flagWrite.isPending) flagWrite.reset();
  };
  const sendFlag = (row: AdminV2TransactionRow, request: FlagRequest) => {
    if (writing.current) return;
    writing.current = true;
    flagWrite.mutate({ row, request });
  };
  const open = (row: AdminV2TransactionRow) => {
    forgetFinishedWrite();
    setKept(row);
    openRecord(row._id);
  };
  const close = () => {
    forgetFinishedWrite();
    setKept(null);
    closeRecord();
  };
  const pickType = (next: TypeFilter) => {
    replace(transactionsTypePatch(next));
  };
  const clearFilters = () => {
    setSearchInput(NO_FILTERS.search);
    setSearch(NO_FILTERS.search);
    replace({
      type: null,
      status: null,
      range: null,
      flagged: null,
      page: null,
    });
  };

  const columns: readonly DataTableColumn<AdminV2TransactionRow>[] = [
    {
      key: "when",
      header: "Date",
      width: "96px",
      cell: (row) => <DateTimeCell value={row.date} />,
    },
    {
      key: "member",
      header: "Member",
      width: "220px",
      cell: (row) => {
        const id = row.user_id?.trim() ?? "";
        // D3: these rows carry no username, so the User ID is the member.
        return id ? (
          <IdCopy id={id} copyLabel={`Copy user ID ${id}`} />
        ) : (
          <TextCell>{EMPTY_VALUE}</TextCell>
        );
      },
    },
    {
      key: "what",
      header: "Transaction",
      width: "minmax(0, 1.3fr)",
      cell: (row) => (
        <TextCell
          strong
          sub={row.type === "conversion" ? "Cashback conversion" : undefined}
          id={{
            value: row._id,
            copyLabel: `Copy transaction ID ${row._id}`,
          }}
        >
          {transactionWhat(row)}
        </TextCell>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      width: "150px",
      type: "money",
      cell: (row) => (
        <TextCell
          strong
          sub={row.type === "conversion" ? "Partner's commission" : undefined}
        >
          {transactionMoney(row)}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(0, 1fr)",
      cell: (row) => <StatusCell row={row} />,
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "72px",
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`View transaction ${row._id}`}
          onClick={() => open(row)}
        >
          View
        </Button>
      ),
    },
  ];

  let frames: ReactNode = null;
  if (canFetch) {
    if (conversionsQ.isError || withdrawalsQ.isError) {
      frames = (
        <StateBlock
          variant="error"
          what="the counts"
          reason={getApiErrorMessage(
            conversionsQ.error ?? withdrawalsQ.error,
            NO_ANSWER,
          )}
          onRetry={() => {
            void conversionsQ.refetch();
            void withdrawalsQ.refetch();
          }}
        />
      );
    } else if (!conversionsQ.data || !withdrawalsQ.data) {
      frames = (
        <StateBlock
          variant="loading"
          shape="frames"
          count={FRAMES.length}
          label="Loading the counts"
        />
      );
    } else {
      const counts: Record<AdminV2TransactionType, number> = {
        conversion: conversionsQ.data.meta?.total ?? 0,
        withdrawal: withdrawalsQ.data.meta?.total ?? 0,
      };
      frames = (
        <SummaryFrames
          totals={[]}
          types={FRAMES.map((frame) => ({
            key: frame.key,
            label: frame.label,
            color: frame.color,
            value: COUNT.format(counts[frame.key]),
            unit: counts[frame.key] === 1 ? frame.one : frame.many,
            title: `Show only ${frame.label.toLowerCase()}`,
            pressedTitle: "Show every type",
          }))}
          pressedKey={type || null}
          onToggle={(next) =>
            pickType(type === next ? "" : (next as AdminV2TransactionType))
          }
        />
      );
    }
  }

  // The count belongs to these filters only once the list read for them has
  // answered; until then Export waits, so its note and toast never quote the
  // previous filters' count.
  const note = mayExport && canFetch && settled ? exportNote(total) : null;

  let body: ReactNode;
  if (!canFetch) {
    body = (
      <StateBlock
        variant="empty"
        title="No country to show"
        text="Your admin account has no country in its scope. Ask a super admin to add one."
      />
    );
  } else if (
    listQ.isPending ||
    // The last list's answer stays on screen while this one loads; its
    // emptiness is not this list's (#5812 review r3, M1).
    (listQ.isPlaceholderData && rows.length === 0)
  ) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading transactions"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="transactions"
        reason={getApiErrorMessage(listQ.error, NO_ANSWER)}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else if (rows.length === 0) {
    body = filtered ? (
      <StateBlock
        variant="empty"
        title="No transactions match these filters"
        text="Check the User ID or the shop name, or clear the filters to see every transaction."
        onClearFilters={clearFilters}
      />
    ) : (
      <StateBlock
        variant="empty"
        title="No transactions yet"
        text="Cashback conversions and withdrawals show here."
      />
    );
  } else {
    body = (
      <DataTable
        title="Transactions"
        columns={columns}
        rows={rows}
        rowKey={(row) => row._id}
        selectedKey={opened?._id ?? null}
        stacked={TRANSACTION_STACKED}
        pager={{
          page,
          pageSize,
          total,
          onPageChange: (next) => replace(transactionsPagePatch(next)),
          onPageSizeChange: (size) => replace(transactionsSizePatch(size)),
        }}
      />
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        timeZoneNote="viewer"
        title="Transactions"
        icon="receipt"
        subtitle="Find what happened in one member's wallet: cashback in, withdrawals out. Flag one when the member disputes it."
      />

      {frames}

      <section
        aria-label="Transactions"
        aria-busy={listQ.isFetching}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-[1_1_640px]">
            <FilterBar
              searchLabel="Search transactions"
              searchPlaceholder="Shop, account or bank name, or a whole User ID"
              searchValue={searchInput}
              onSearchChange={setSearchInput}
              filters={[
                {
                  label: "Type",
                  value: type,
                  options: TYPE_OPTIONS,
                  onChange: (value) => pickType(value as TypeFilter),
                },
                {
                  label: "Status",
                  value: status,
                  options: STATUS_OPTIONS,
                  onChange: (value) => replace(transactionsStatusPatch(value)),
                },
                {
                  label: "Flags",
                  value: flaggedOnly ? "true" : "",
                  options: FLAG_OPTIONS,
                  onChange: (value) =>
                    replace(transactionsFlaggedPatch(value === "true")),
                },
              ]}
            />
          </div>
          {/* pb-1 matches the FilterBar row's own bottom padding. */}
          <div className="pb-1">
            <RangeToggle
              label="Date range"
              options={FILED_RANGES}
              value={range}
              onChange={(next) => replace(transactionsRangePatch(next))}
            />
          </div>
          {mayExport && canFetch ? (
            <div className="pb-1">
              <Button
                variant="secondary"
                icon="download"
                onClick={() =>
                  exporter.mutate({
                    query: exportQuery(filters),
                    matched: total,
                  })
                }
                disabled={exporter.isPending || !settled}
              >
                Export
              </Button>
            </div>
          ) : null}
        </div>
        {note ? (
          <p className="text-ggc-caption text-ggc-ink-muted m-0 tabular-nums">
            {note}
          </p>
        ) : null}
        {exporter.isError ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {`Could not export. ${getApiErrorMessage(exporter.error, NO_ANSWER)}`}
          </p>
        ) : null}
        {body}
      </section>

      <DetailPanelDock>
        <TransactionPanel
          row={opened}
          onClose={close}
          isHq={isHq}
          flag={
            mayFlag && opened
              ? {
                  onSubmit: (request) => sendFlag(opened, request),
                  pending: flagWrite.isPending,
                  error: flagError,
                  redrawn: redrawn[opened._id] ?? 0,
                }
              : null
          }
        />
      </DetailPanelDock>

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}

/**
 * The status in words; a flagged row adds a red Flagged line under it. The
 * row cannot say who set the flag (a system flag after an admin's removal
 * keeps the removal note), so a stored note is the last admin note, never
 * the flag's reason. The panel says more once Platform activity answers.
 */
function StatusCell({ row }: { row: AdminV2TransactionRow }) {
  const note = flagNote(row);
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <TransactionStatus row={row} />
      {row.flagged ? (
        <>
          <span className="text-ggc-caption text-ggc-danger">Flagged</span>
          {note ? (
            <span className="text-ggc-caption text-ggc-ink-muted [overflow-wrap:anywhere]">
              {`Last admin note: ${note}`}
            </span>
          ) : null}
        </>
      ) : null}
    </span>
  );
}
