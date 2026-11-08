"use client";

import { useEffect, useRef, useState } from "react";

import { downloadCsv, toCsv } from "@/lib/csvExport";
import type { Referral } from "@/types/adminModules";

import { EMPTY_VALUE, formatMoney } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import FilterBar from "../ui/FilterBar";
import MemberCell from "../ui/MemberCell";
import { memberWords } from "../ui/memberWords";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import {
  CURRENCY,
  REFERRAL_CSV_COLUMNS,
  serverWords,
} from "./referralProgramModel";
import { RefusalWords, useTryAgainFocus } from "./tryAgainFocus";
import { useReferralList } from "./useReferralProgramData";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const SEARCH_DEBOUNCE_MS = 300;

type Props = {
  /** The friend open in the side panel. */
  selectedId: string | null;
  onOpen: (row: Referral) => void;
};

/**
 * D3 (#3667): the kit's MemberCell, the username over the user ID; with no
 * username, the user ID alone with "Copy user ID". A row with no user ID shows
 * the dash.
 */
function MemberName({ name, id }: { name: string; id: string }) {
  if (id) return <MemberCell name={name} id={id} />;
  return (
    <span className="text-ggc-body text-ggc-ink-muted">{EMPTY_VALUE}</span>
  );
}

function referralColumns(
  maxConversions: number,
  onOpen: (row: Referral) => void,
): DataTableColumn<Referral>[] {
  return [
    {
      key: "inviter",
      header: "Inviter",
      width: "204px",
      cell: (row) => <MemberName name={row.inviterName} id={row.inviterId} />,
    },
    {
      key: "friend",
      header: "Friend",
      width: "204px",
      cell: (row) => <MemberName name={row.friendName} id={row.friendId} />,
    },
    {
      key: "joined",
      header: "Friend joined",
      width: "128px",
      cell: (row) => <DateTimeCell value={row.createdAt} />,
    },
    {
      key: "conversions",
      header: "Conversions",
      width: "120px",
      cell: (row) => (
        <TextCell>{`${row.conversions} of ${maxConversions}`}</TextCell>
      ),
    },
    {
      key: "earned",
      header: "Inviter earned",
      width: "minmax(0, 1fr)",
      type: "money",
      cell: (row) => (
        <TextCell
          strong
          sub={
            row.pending > 0
              ? `${formatMoney(row.pending, CURRENCY)} waiting for the partner`
              : undefined
          }
        >
          {formatMoney(row.earned, CURRENCY)}
        </TextCell>
      ),
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`View referral of ${memberWords(row.friendName, row.friendId)}`}
          onClick={() => onOpen(row)}
        >
          View
        </Button>
      ),
    },
  ];
}

/** Board 1A's Referrals: search, Export CSV, the table and the pager (GET /admin/referrals). */
export default function ReferralsTable({ selectedId, onOpen }: Props) {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);

  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(searchInput.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  // A new search starts at page 1 (set during render, guarded, as ConversionListsPage does).
  const [searched, setSearched] = useState(search);
  if (searched !== search) {
    setSearched(search);
    setPage(1);
  }

  const listQ = useReferralList(page, pageSize, search);
  const rows = listQ.data?.data ?? [];
  const headingRef = useRef<HTMLHeadingElement>(null);
  const refusalRef = useRef<HTMLParagraphElement>(null);
  // Try again sends focus to the refusal words or the Referrals heading,
  // never the page body (#5281 L3).
  const pressedTryAgain = useTryAgainFocus(listQ.isFetching);

  function exportCsv() {
    downloadCsv(
      "referrals.csv",
      toCsv(
        rows.map((row) => ({ ...row })),
        REFERRAL_CSV_COLUMNS,
      ),
    );
  }

  let body;
  if (listQ.isError) {
    body = isRefusal(listQ.error) ? (
      <RefusalWords ref={refusalRef} error={listQ.error} />
    ) : (
      <StateBlock
        variant="error"
        what="referrals"
        reason={serverWords(listQ.error)}
        onRetry={() => {
          pressedTryAgain({
            home: () => headingRef.current,
            words: () => refusalRef.current,
          });
          void listQ.refetch();
        }}
      />
    );
  } else if (
    !listQ.data ||
    // The last list's answer stays on screen while this one loads; its
    // emptiness is not this list's (#5812 review r3, M1).
    (listQ.isPlaceholderData && listQ.data.total === 0)
  ) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading referrals"
      />
    );
  } else if (listQ.data.total === 0) {
    body = search ? (
      <StateBlock
        variant="empty"
        title={`No friend matches "${search}"`}
        text="Search by the friend's username, email or whole user ID."
        onClearFilters={() => {
          setSearchInput("");
          // Settled at once, not a typing pause later.
          setSearch("");
        }}
      />
    ) : (
      <StateBlock
        variant="empty"
        title="No referrals yet"
        text="Friends who sign up from an invite show here. This list covers Thailand only."
      />
    );
  } else {
    body = (
      <DataTable
        title="Referrals"
        columns={referralColumns(listQ.data.maxConversions, onOpen)}
        rows={rows}
        rowKey={(row) => row.id}
        selectedKey={selectedId}
        minWidth={900}
        stacked={{
          title: (row) =>
            `Referral of ${memberWords(row.friendName, row.friendId)}`,
          facts: ["inviter", "friend", "joined", "earned"],
          action: "action",
        }}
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
    <section
      aria-labelledby="referrals-heading"
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          ref={headingRef}
          id="referrals-heading"
          tabIndex={-1}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Referrals
        </h2>
        {listQ.data ? (
          <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
            {`${rows.length} of ${listQ.data.total}`}
          </span>
        ) : null}
        <div className="ml-auto">
          <Button
            variant="secondary"
            size="header"
            icon="download"
            disabled={rows.length === 0}
            onClick={exportCsv}
          >
            Export CSV
          </Button>
        </div>
      </div>
      <FilterBar
        searchLabel="Search referrals"
        searchPlaceholder="Friend's username, email or user ID"
        searchValue={searchInput}
        onSearchChange={setSearchInput}
      />
      {body}
    </section>
  );
}
