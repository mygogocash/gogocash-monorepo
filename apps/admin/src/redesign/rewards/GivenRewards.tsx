"use client";

/**
 * Given rewards: the server's list with Type, Given by, Date, Status and
 * search (#4178; #4373 slice 2b). Mounted on the redesign Rewards page
 * behind `rewards`.
 *
 * Slice 2b (#3504 S2b): the Status filter (Given, today's list, by default;
 * or a later payout's state, or all), in the server's order, never sorted
 * here (`status=scheduled` is the next payout first); a later payout's time
 * as its Paid date, with its state under the amount; and Cancel on a
 * scheduled payout, only for the roles the cancel route admits. A cancel
 * only stops a payout: the server moves no money, and the list is read again
 * after every answer. The country scope is the server's.
 */

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { AdminV2RewardHistoryStatus } from "@gogocash/contracts";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getRewardGivers,
  getRewardHistory,
  type RewardHistoryRow,
} from "@/lib/api/adminModulesApi";
import { cancelScheduledReward } from "@/lib/api/adminV2RewardCancelApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { useDebouncedState } from "../member/useDebounced";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import CountBadge from "../ui/CountBadge";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import FilterBar from "../ui/FilterBar";
import FormField from "../ui/FormField";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  CANCEL_SESSION_CHANGED,
  CANCEL_UNPROVEN,
  dateFilterBounds,
  GIVEN_REWARDS_DATE_OPTIONS,
  GIVEN_REWARDS_INTRO,
  GIVEN_REWARDS_KIND_OPTIONS,
  GIVEN_REWARDS_STATUS_OPTIONS,
  SCHEDULED_INTRO,
  cancelConsequence,
  cancelDoneWords,
  cancelProven,
  cancelReasonProblem,
  cancelRefusedAsFinal,
  normalizeRewardSearch,
  rewardKindLabel,
  rewardMemberName,
  rewardRowStatus,
  rewardRowTime,
  rewardStatusNote,
  rewardStatusTag,
  type GivenRewardsDateFilter,
  type GivenRewardsKindFilter,
  type RewardStatusTag,
} from "./givenRewardsModel";
import { mayGiveReward, moneyText } from "./rewardsModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import FoldIn from "../ui/FoldIn";

const SEARCH_DEBOUNCE_MS = 300;

/** The kit's tones for a later payout's state; Scheduled is a guide pill. */
const TAG_TONE = {
  Cancelled: "neutral",
  "Not given": "warning",
  Failed: "danger",
} as const;

type Props = {
  /** Bumped after a grant so the list reloads. */
  refreshToken?: number;
  /** The Type filter, when the page's type frames also set it (#4373). */
  kind?: GivenRewardsKindFilter;
  onKindChange?: (kind: GivenRewardsKindFilter) => void;
  /** The reward just given, tinted in the list (its `source_id`). */
  highlightId?: string | null;
};

/** A later payout's state under its amount (`Rewards.dc.html:1720` draws Scheduled). */
function statusPill(tag: RewardStatusTag): ReactNode {
  if (tag === "Scheduled") return <StatusPill status="Scheduled" />;
  return <StatusPill label={tag} tone={TAG_TONE[tag]} />;
}

function isCancellable(row: RewardHistoryRow): boolean {
  return rewardRowStatus(row) === "scheduled" && Boolean(row.scheduled_id);
}

/**
 * Shared one-record history: every admin's grants from every browser, and
 * the later payouts by state.
 */
export default function GivenRewards({
  refreshToken = 0,
  kind: kindProp,
  onKindChange,
  highlightId = null,
}: Props) {
  const queryClient = useQueryClient();
  const { data: session, status: sessionStatus } = useSession();
  const { role, apiRole, isHq } = usePermissions();
  const ownerId = session?.user?.id ?? "";
  // The cancel route's guard is Give's: a head-office Super Admin or the
  // Accountant (`@Roles('superadmin') @MoneyApproval()`, head office).
  const mayCancel =
    sessionStatus === "authenticated" &&
    ownerId !== "" &&
    mayGiveReward(role, apiRole, isHq);
  const [ownKind, setOwnKind] = useState<GivenRewardsKindFilter>("");
  const kind = kindProp ?? ownKind;
  const setKind = onKindChange ?? setOwnKind;
  const [givenBy, setGivenBy] = useState("");
  const [dateFilter, setDateFilter] = useState<GivenRewardsDateFilter>("");
  const [status, setStatus] = useState<AdminV2RewardHistoryStatus>("given");
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [searchDebounced, settleSearch] = useDebouncedState(
    searchInput,
    SEARCH_DEBOUNCE_MS,
  );
  const q = normalizeRewardSearch(searchDebounced);
  const [target, setTarget] = useState<RewardHistoryRow | null>(null);
  const [cancelOwner, setCancelOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [alertWords, setAlertWords] = useState<string | null>(null);

  // The cancel is bound to the admin who opened it (the 2b-2 money review,
  // LOW-3): a session that changes to another admin closes the dialog.
  // Adjusted during render, as RewardsPage's held key is, so no effect sets
  // state. The page says why, since the dialog that would say it is gone
  // (#5377).
  if (target !== null && cancelOwner !== ownerId) {
    setTarget(null);
    setDialogError(null);
    setAlertWords(CANCEL_SESSION_CHANGED);
  }
  // One cancel per press: set inside the click handler, before any render.
  const cancelling = useRef(false);
  // Whether the dialog is still open when a cancel's answer comes, so a
  // refusal after a session change shows on the page, not in a closed dialog.
  const dialogOpen = useRef(false);
  useEffect(() => {
    dialogOpen.current = target !== null;
  }, [target]);
  const doneRef = useRef<HTMLDivElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);

  // Back to page 1 whenever a filter changes, a type frame above the list
  // included (#4373), without an effect.
  const filterKey = `${kind}|${givenBy}|${dateFilter}|${status}|${q ?? ""}`;
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  if (paging.key !== filterKey) {
    setPaging({ key: filterKey, page: 1 });
  }
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ key: filterKey, page: next });
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);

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
      pageSize,
      kind,
      givenBy,
      dateFilter,
      status,
      q ?? "",
      refreshToken,
    ],
    queryFn: () => {
      // Read from the clock when the list is read, so a Refresh after
      // midnight moves Last 7 or 30 days on to today (#5377).
      const dates = dateFilterBounds(dateFilter);
      return getRewardHistory({
        page,
        limit: pageSize,
        ...(kind ? { kind } : {}),
        ...(givenBy ? { given_by: givenBy } : {}),
        ...(dates.from ? { from: dates.from } : {}),
        ...(dates.to ? { to: dates.to } : {}),
        ...(q ? { q } : {}),
        // Given is the server's default (today's list): sent only for another.
        ...(status !== "given" ? { status } : {}),
      });
    },
    placeholderData: keepPreviousData,
    retry: false,
  });

  // In the server's order, as it came: the page never sorts the rows.
  const rows = historyQ.data?.data ?? [];
  const total = historyQ.data?.meta.total ?? 0;
  const filtered = Boolean(
    kind || givenBy || dateFilter || q || status !== "given",
  );
  const clearFilters = () => {
    setKind("");
    setGivenBy("");
    setDateFilter("");
    setStatus("given");
    setSearchInput("");
    // No read goes out with the old search a typing pause later.
    settleSearch("");
    setPage(1);
  };

  // Each cancel outcome takes focus, so it is read out and focus never drops.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  useEffect(() => {
    if (alertWords) alertRef.current?.focus();
  }, [alertWords]);

  const giverOptions = useMemo(() => {
    const list = giversQ.data ?? [];
    return [
      { value: "", label: "Anyone" },
      ...list.map((giver) => ({ value: giver.id, label: giver.name })),
    ];
  }, [giversQ.data]);

  function openCancel(row: RewardHistoryRow) {
    setDone(null);
    setAlertWords(null);
    setDialogError(null);
    setCancelOwner(ownerId);
    setTarget(row);
  }

  function closeCancel() {
    if (cancelling.current) return;
    setTarget(null);
    setDialogError(null);
  }

  async function confirmCancel(reason: string) {
    const row = target;
    if (cancelling.current || row === null || !row.scheduled_id) return;
    const problem = cancelReasonProblem(reason);
    if (problem) {
      setDialogError(problem);
      return;
    }
    cancelling.current = true;
    setBusy(true);
    setDialogError(null);
    try {
      const answer = await cancelScheduledReward(
        row.scheduled_id,
        reason.trim(),
        cancelOwner,
      );
      setTarget(null);
      if (cancelProven(answer, row.scheduled_id)) {
        setAlertWords(null);
        setDone(cancelDoneWords(row));
      } else {
        setAlertWords(CANCEL_UNPROVEN);
      }
    } catch (error) {
      if (cancelRefusedAsFinal(error)) {
        // Paid, cancelled, not given or failed already: the server's words.
        setTarget(null);
        setAlertWords(getApiErrorMessage(error));
      } else {
        const words = getApiErrorMessage(error, "Could not cancel the reward.");
        // A session change closed the dialog while this was on its way: its
        // words go on the page, never into a dialog no one sees (#5377).
        if (dialogOpen.current) setDialogError(words);
        else setAlertWords(words);
      }
    } finally {
      cancelling.current = false;
      setBusy(false);
      // Read again after every answer, so the row shows its state now.
      void queryClient.invalidateQueries({ queryKey: ["admin", "rewards"] });
    }
  }

  const baseColumns: DataTableColumn<RewardHistoryRow>[] = [
    {
      key: "paid",
      header: "Paid date",
      width: "96px",
      cell: (row) => {
        const time = rewardRowTime(row);
        return time ? <DateTimeCell value={time} /> : <TextCell>—</TextCell>;
      },
    },
    {
      key: "member",
      header: "Member",
      width: "204px",
      cell: (row) => {
        const name = row.username?.trim();
        const id = row.user_id?.trim();
        // D3: the username over the ID with its Copy; with no username the
        // kit cell shows the ID alone, once, with "Copy user ID".
        if (id) return <MemberCell name={name} id={id} />;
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
      type: "money",
      cell: (row) => {
        const tag = rewardStatusTag(row);
        return (
          <TextCell strong sub={tag ? statusPill(tag) : undefined}>
            {moneyText(row.amount, row.currency)}
          </TextCell>
        );
      },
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
      cell: (row) => (
        <TextCell sub={rewardStatusNote(row) ?? undefined}>
          {row.reason?.trim() || "—"}
        </TextCell>
      ),
    },
  ];
  const actionColumn: DataTableColumn<RewardHistoryRow> = {
    key: "action",
    header: "Action",
    hideHeader: true,
    width: "96px",
    align: "end",
    cell: (row) =>
      isCancellable(row) ? (
        <Button
          variant="secondary"
          onClick={() => openCancel(row)}
          disabled={busy}
          aria-label={`Cancel the payout to ${rewardMemberName(row)}`}
        >
          Cancel
        </Button>
      ) : null,
  };
  const columns =
    mayCancel && rows.some(isCancellable)
      ? [...baseColumns, actionColumn]
      : baseColumns;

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
        <CountBadge
          value={historyQ.data ? `${rows.length} of ${total}` : undefined}
          // The previous filter's page is held while the next one loads
          // (keepPreviousData): its count is not this list's (review L5).
          loading={historyQ.isPlaceholderData}
          failed={historyQ.isError}
        />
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
        {status === "scheduled" ? SCHEDULED_INTRO : GIVEN_REWARDS_INTRO}
      </p>
      {done ? (
        <Notice ref={doneRef} tabIndex={-1} tone="confirmation">
          {done}
        </Notice>
      ) : null}
      {alertWords ? (
        <p
          ref={alertRef}
          tabIndex={-1}
          role="alert"
          className="text-ggc-body text-ggc-danger m-0"
        >
          {alertWords}
        </p>
      ) : null}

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
        onMoreFilters={() => setMoreOpen((open) => !open)}
      />
      {moreOpen || status !== "given" ? (
        <FoldIn>
          <div role="group" aria-label="More filters">
            <FormField
              as="select"
              label="Status"
              id="given-rewards-status"
              value={status}
              options={GIVEN_REWARDS_STATUS_OPTIONS}
              onChange={(event) => {
                setMoreOpen(true);
                setStatus(event.target.value as AdminV2RewardHistoryStatus);
                setPage(1);
              }}
            />
          </div>
        </FoldIn>
      ) : null}

      {giversQ.isError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {`Could not load the Given by list. ${getApiErrorMessage(giversQ.error)}`}
        </p>
      ) : null}

      {(historyQ.isLoading && !historyQ.data) ||
      // The last list's answer stays on screen while this one loads; its
      // emptiness is not this list's (#5812 review r3, M1).
      (historyQ.isPlaceholderData && rows.length === 0) ? (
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
          onClearFilters={filtered ? clearFilters : undefined}
        />
      ) : (
        <DataTable
          title="Given rewards"
          columns={columns}
          rows={rows}
          rowKey={(row) => `${row.source}:${row.source_id}`}
          isHighlighted={(row) => row.source_id === highlightId}
          minWidth={1000}
          stacked={{
            title: (row) =>
              `Reward to ${rewardMemberName(row)}, ${row.source_id}`,
            facts: ["paid", "member", "amount", "reason"],
            action: columns.includes(actionColumn) ? "action" : undefined,
          }}
          pager={{
            page,
            pageSize,
            total,
            onPageChange: setPage,
            onPageSizeChange: (size: number) => {
              setPageSize(size);
              setPage(1);
            },
          }}
        />
      )}
      <ConfirmDialog
        open={target !== null}
        title="Cancel this scheduled reward?"
        consequence={target ? cancelConsequence(target) : ""}
        confirmLabel="Cancel the payout"
        tone="danger"
        reason={{ required: true, label: "Why it is cancelled" }}
        busy={busy}
        error={dialogError}
        onConfirm={(reason) => void confirmCancel(reason)}
        onCancel={closeCancel}
      />
    </section>
  );
}
