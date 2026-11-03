"use client";

/**
 * Given rewards — server history with Type / Given by / Date / search (#4178).
 * Mounted on the redesign Rewards page behind `rewards`.
 */

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import {
  getRewardGivers,
  getRewardHistory,
  type RewardHistoryRow,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import FilterBar from "../ui/FilterBar";
import StateBlock from "../ui/StateBlock";
import {
  dateFilterBounds,
  GIVEN_REWARDS_DATE_OPTIONS,
  GIVEN_REWARDS_KIND_OPTIONS,
  GIVEN_REWARDS_PAGE_SIZE,
  normalizeRewardSearch,
  rewardKindLabel,
  type GivenRewardsDateFilter,
  type GivenRewardsKindFilter,
} from "./givenRewardsModel";
import { isRefusal, moneyText } from "./rewardsModel";

const SEARCH_DEBOUNCE_MS = 300;

type Props = {
  /** Bumped after a grant so the list reloads. */
  refreshToken?: number;
  /** The Type filter, when the page's type frames also set it (#4373). */
  kind?: GivenRewardsKindFilter;
  onKindChange?: (kind: GivenRewardsKindFilter) => void;
  /** The reward just given, tinted in the list (its `source_id`). */
  highlightId?: string | null;
};

function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/**
 * Shared one-record history: every admin's grants from every browser.
 */
export default function GivenRewards({
  refreshToken = 0,
  kind: kindProp,
  onKindChange,
  highlightId = null,
}: Props) {
  const [ownKind, setOwnKind] = useState<GivenRewardsKindFilter>("");
  const kind = kindProp ?? ownKind;
  const setKind = onKindChange ?? setOwnKind;
  const [givenBy, setGivenBy] = useState("");
  const [dateFilter, setDateFilter] = useState<GivenRewardsDateFilter>("");
  const [searchInput, setSearchInput] = useState("");
  const searchDebounced = useDebounced(searchInput, SEARCH_DEBOUNCE_MS);
  const q = normalizeRewardSearch(searchDebounced);

  const dates = useMemo(() => dateFilterBounds(dateFilter), [dateFilter]);

  // Back to page 1 whenever a filter changes, a type frame above the list
  // included (#4373), without an effect.
  const filterKey = `${kind}|${givenBy}|${dateFilter}|${q ?? ""}`;
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  if (paging.key !== filterKey) {
    setPaging({ key: filterKey, page: 1 });
  }
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ key: filterKey, page: next });

  const giversQ = useQuery({
    queryKey: ["admin", "rewards", "givers"],
    queryFn: getRewardGivers,
    staleTime: 60_000,
    retry: false,
  });

  const historyQ = useQuery({
    queryKey: [
      "admin",
      "rewards",
      "history",
      page,
      kind,
      givenBy,
      dateFilter,
      q ?? "",
      refreshToken,
    ],
    queryFn: () =>
      getRewardHistory({
        page,
        limit: GIVEN_REWARDS_PAGE_SIZE,
        ...(kind ? { kind } : {}),
        ...(givenBy ? { given_by: givenBy } : {}),
        ...(dates.from ? { from: dates.from } : {}),
        ...(dates.to ? { to: dates.to } : {}),
        ...(q ? { q } : {}),
      }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const rows = historyQ.data?.data ?? [];
  const total = historyQ.data?.meta.total ?? 0;
  const filtered = Boolean(kind || givenBy || dateFilter || q);

  const giverOptions = useMemo(() => {
    const list = giversQ.data ?? [];
    return [
      { value: "", label: "Anyone" },
      ...list.map((giver) => ({ value: giver.id, label: giver.name })),
    ];
  }, [giversQ.data]);

  const columns: DataTableColumn<RewardHistoryRow>[] = [
    {
      key: "paid",
      header: "Paid date",
      width: "96px",
      cell: (row) =>
        row.given_at ? (
          <DateTimeCell value={row.given_at} />
        ) : (
          <TextCell>—</TextCell>
        ),
    },
    {
      key: "member",
      header: "Member",
      width: "204px",
      cell: (row) => {
        const name = row.username?.trim();
        const id = row.user_id?.trim();
        if (id) {
          return (
            <TextCell
              strong={Boolean(name)}
              id={{ value: id, copyLabel: `Copy member ID ${id}` }}
            >
              {name || id}
            </TextCell>
          );
        }
        return <TextCell>{name || "—"}</TextCell>;
      },
    },
    {
      key: "type",
      header: "Type",
      width: "100px",
      cell: (row) => <TextCell>{rewardKindLabel(row.reward_kind)}</TextCell>,
    },
    {
      key: "reference",
      header: "Reference",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell>{row.reference?.trim() || "—"}</TextCell>,
    },
    {
      key: "amount",
      header: "Amount",
      width: "88px",
      cell: (row) => (
        <TextCell strong>{moneyText(row.amount, row.currency)}</TextCell>
      ),
    },
    {
      key: "given_by",
      header: "Given by",
      width: "116px",
      cell: (row) => (
        <TextCell>{row.given_by?.trim() || "Not recorded"}</TextCell>
      ),
    },
    {
      key: "reason",
      header: "Reason",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell>{row.reason?.trim() || "—"}</TextCell>,
    },
  ];

  return (
    <section
      aria-labelledby="given-rewards-heading"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          id="given-rewards-heading"
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          Given rewards
        </h2>
        {historyQ.data ? (
          <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
            {`${rows.length} of ${total}`}
          </span>
        ) : null}
        <div className="ml-auto">
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              void historyQ.refetch();
              void giversQ.refetch();
            }}
          >
            Refresh
          </Button>
        </div>
      </div>
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Every reward, newest first, with the admin who gave it and why. Kept on
        the server, not in this browser.
      </p>

      <FilterBar
        searchLabel="Search given rewards"
        searchPlaceholder="Member, member ID, reason or reference"
        searchValue={searchInput}
        onSearchChange={(value) => {
          setSearchInput(value);
          setPage(1);
        }}
        filters={[
          {
            label: "Type",
            value: kind,
            options: GIVEN_REWARDS_KIND_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
            })),
            onChange: (value) => {
              setKind(value as GivenRewardsKindFilter);
              setPage(1);
            },
          },
          {
            label: "Given by",
            value: givenBy,
            options: giverOptions,
            onChange: (value) => {
              setGivenBy(value);
              setPage(1);
            },
          },
          {
            label: "Date",
            value: dateFilter,
            options: GIVEN_REWARDS_DATE_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
            })),
            onChange: (value) => {
              setDateFilter(value as GivenRewardsDateFilter);
              setPage(1);
            },
          },
        ]}
      />

      {giversQ.isError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {`Could not load the Given by list. ${getApiErrorMessage(giversQ.error)}`}
        </p>
      ) : null}

      {historyQ.isLoading && !historyQ.data ? (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading given rewards"
        />
      ) : historyQ.isError && isRefusal(historyQ.error) ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {getApiErrorMessage(historyQ.error)}
        </p>
      ) : historyQ.isError ? (
        <StateBlock
          variant="error"
          what="given rewards"
          reason={getApiErrorMessage(historyQ.error)}
          onRetry={() => {
            void historyQ.refetch();
          }}
        />
      ) : rows.length === 0 ? (
        <StateBlock
          variant="empty"
          title={filtered ? "No rewards match these filters" : "Nothing yet"}
          text={
            filtered
              ? "Clear a filter, or search with another member, reason or reference."
              : "Rewards given here show up for every admin."
          }
        />
      ) : (
        <DataTable
          title="Given rewards"
          columns={columns}
          rows={rows}
          rowKey={(row) => `${row.source}:${row.source_id}`}
          isHighlighted={(row) => row.source_id === highlightId}
          minWidth={1000}
          pager={{
            page,
            pageSize: GIVEN_REWARDS_PAGE_SIZE,
            total,
            onPageChange: setPage,
          }}
        />
      )}
    </section>
  );
}
