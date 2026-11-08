"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

import { useNowMs } from "@/components/flash-sale/useNowMs";
import { usePermissions } from "@/hooks/usePermissions";
import { creditQuestPrize } from "@/lib/api/adminV2MembersQuestApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isValidRewardMemberId } from "@/lib/rewardGrantCommand";
import {
  fetchAdminQuests,
  fetchQuestLeaderboard,
  questLeaderboardQueryKey,
  questListQueryKey,
} from "@/lib/query/questQueries";
import type { QuestLeaderboardRow } from "@/types/quest";

import PageHeader from "../PageHeader";
import { EMPTY_VALUE, formatDateTimeParts } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FormField from "../ui/FormField";
import { CopyButton } from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import { memberWords } from "../ui/memberWords";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import WinnerPayPanel from "./WinnerPayPanel";
import {
  bonusLine,
  canPayQuestPrize,
  defaultQuestId,
  isQuestPrizeCurrency,
  listReadAfterLock,
  orderedQuests,
  paidWords,
  prizeCurrency,
  prizeWords,
  questOptionLabel,
  questPrizeKey,
  questPrizeRequest,
  staleListLine,
  WINNERS_PAGE_SIZES,
  winnerEmails,
  winnersGate,
  winnersOrderFixedAt,
} from "./questWinnersModel";

const TITLE = "Winners";
const SUBTITLE =
  "Who won each quest, whether it is safe to announce, and whether every prize was paid.";

type PayTarget = {
  questId: string;
  questLabel: string;
  row: QuestLeaderboardRow;
};
type Paging = { questId: string; page: number; pageSize: number };
type Note = {
  tone: "confirmation" | "rule";
  text: string;
  /**
   * Take focus when shown: after a pay, the panel closes and its opener (the
   * row's Pay into wallet) goes once the row reads Paid, so focus would fall
   * to the page body.
   */
  focus?: boolean;
};

/** How a sentence or a button names the winner (D3, #3667). */
function winnerWords(row: QuestLeaderboardRow): string {
  return memberWords(row.username, row.user_id);
}

function rowKey(row: QuestLeaderboardRow): string {
  return `${row.rank}:${row.user_id}`;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader title={TITLE} icon="star" subtitle={SUBTITLE} />
      {children}
    </div>
  );
}

/**
 * Page 61 · Winners (#4251). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-winners
 * on `/quest/winners`.
 *
 * Boards: 1A Winners, 1B Not final yet, 1C Pay a prize into the wallet,
 * 1D Nobody has points yet, 1E Could not load.
 */
export default function QuestWinnersPage() {
  // Re-read every 30 s, so a settling round turns final without a reload.
  const nowMs = useNowMs(30_000);
  // The round the page opens on is chosen once: a new round starting while
  // the page is open does not swap the list under the admin.
  const [openedAtMs] = useState(nowMs);
  const queryClient = useQueryClient();
  const { role, apiRole, isHq } = usePermissions();
  const { data: session, status: sessionStatus } = useSession();
  const adminId =
    sessionStatus === "authenticated" ? (session?.user?.id ?? "") : "";
  // The credit is head office only ("Minting stays HQ-only."), whatever the role.
  const mayPay = isHq && canPayQuestPrize(role, apiRole) && adminId !== "";

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
    retry: false,
    // The gate reads the quest's stored dates. The admin client does not
    // refetch on mount, so a quest cached before its pay date was stored or
    // moved would open the emails on the old date when the admin comes back.
    refetchOnMount: "always",
  });
  const quests = useMemo(() => orderedQuests(listQ.data ?? []), [listQ.data]);
  const [picked, setPicked] = useState("");
  const questId = quests.some((quest) => quest._id === picked)
    ? picked
    : defaultQuestId(quests, openedAtMs);
  const quest = quests.find((row) => row._id === questId) ?? null;

  const boardQ = useQuery({
    queryKey: questLeaderboardQueryKey(questId),
    queryFn: () => fetchQuestLeaderboard(questId),
    enabled: questId !== "",
    retry: false,
  });

  const gate = quest ? winnersGate(quest, nowMs) : null;
  // A final round's emails need a list read after its lock (review round 3).
  const listCurrent =
    quest !== null && listReadAfterLock(quest, boardQ.dataUpdatedAt, nowMs);
  const readBeforeLock =
    gate?.final === true && boardQ.data !== undefined && !listCurrent;
  // Such a list is read again on its own, once per round and lock: the page
  // left open across the lock, or a list cached before it and served again on
  // return. A failed read keeps the error block and its Try again.
  const lockMs = quest ? (winnersOrderFixedAt(quest)?.getTime() ?? 0) : 0;
  const rereadKey =
    readBeforeLock && !boardQ.isFetching && !boardQ.isError
      ? `${questId}@${lockMs}`
      : "";
  const rereadFor = useRef("");
  useEffect(() => {
    if (rereadKey === "" || rereadFor.current === rereadKey) return;
    rereadFor.current = rereadKey;
    void queryClient.refetchQueries({
      queryKey: questLeaderboardQueryKey(questId),
      exact: true,
    });
  }, [rereadKey, questId, queryClient]);

  const [paging, setPaging] = useState<Paging>({
    questId: "",
    page: 1,
    pageSize: WINNERS_PAGE_SIZES[0],
  });
  const page = paging.questId === questId ? paging.page : 1;
  const pageSize = paging.pageSize;

  const [payTarget, setPayTarget] = useState<PayTarget | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [note, setNote] = useState<(Note & { questId: string }) | null>(null);
  const noteRef = useRef<HTMLDivElement>(null);

  // Runs after the pay panel's own close hands focus back to its opener.
  useEffect(() => {
    if (note?.focus) noteRef.current?.focus();
  }, [note]);

  /** Reloads the paid quest's own list, whichever quest is on screen. */
  function reloadBoard(target: PayTarget) {
    void queryClient.invalidateQueries({
      queryKey: questLeaderboardQueryKey(target.questId),
    });
  }

  const payM = useMutation({
    mutationFn: async ({
      target,
      reason,
    }: {
      target: PayTarget;
      reason: string;
    }) => {
      const { row } = target;
      const currency = prizeCurrency(row);
      if (!isQuestPrizeCurrency(currency)) {
        throw new Error(`Prizes in ${currency} cannot be paid from this page.`);
      }
      return creditQuestPrize(
        questPrizeRequest(target.questId, row, currency, reason),
        {
          idempotencyKey: questPrizeKey(target.questId, row.rank, row.user_id),
          expectedAdminId: adminId,
        },
      );
    },
    onSuccess: (_answer, { target }) => {
      const { row } = target;
      setPayTarget(null);
      setPayError(null);
      setNote({
        questId: target.questId,
        tone: "confirmation",
        text: `Paid ${prizeWords(row)} into ${winnerWords(row)}'s wallet for rank ${row.rank}.`,
        focus: true,
      });
      reloadBoard(target);
    },
    onError: (error, { target }) => {
      setPayError(
        getApiErrorMessage(error, "Could not pay this prize into the wallet."),
      );
      setAttempt((count) => count + 1);
      // "That rank now belongs to a different member. Reload the list." and
      // every other refusal may mean the list on screen is stale.
      reloadBoard(target);
    },
  });

  if (listQ.isLoading) {
    return (
      <Shell>
        <StateBlock variant="loading" shape="rows" label="Loading quests" />
      </Shell>
    );
  }

  if (listQ.isError) {
    return (
      <Shell>
        <StateBlock
          variant="error"
          what="quests"
          reason={getApiErrorMessage(
            listQ.error,
            "The quest list did not load. Please try again.",
          )}
          onRetry={() => void listQ.refetch()}
        />
      </Shell>
    );
  }

  if (!quest || !gate) {
    return (
      <Shell>
        <StateBlock
          variant="empty"
          title="No quests yet"
          text="Create a quest first; its winners show here once members earn points."
        />
      </Shell>
    );
  }

  const board = boardQ.data;
  const rows = [...(board?.data ?? [])].sort((a, b) => a.rank - b.rank);
  const fromOtherRound = board?.data_source === "latest_available";
  const emailsOpen = gate.final && !fromOtherRound && listCurrent;
  const line = readBeforeLock ? staleListLine(quest) : gate.line;
  /** What an email cell says while the emails stay off. */
  const hiddenEmailWords = !gate.final
    ? "Hidden until final"
    : fromOtherRound
      ? "From another round"
      : "Hidden until the list reloads";
  // A failed reload keeps the last rows in the cache; the error block replaces
  // the table, so the copy-all control goes with it.
  const emails = emailsOpen && !boardQ.isError ? winnerEmails(rows) : [];
  const questLabel = questOptionLabel(quest);
  const shownNote = note && note.questId === questId ? note : null;

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, pages);
  const pageRows = rows.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  /**
   * What the Paid cell offers a payer under the pill: the button for a THB or
   * USD prize, one muted line for any other currency (the credit takes THB
   * and USD only), nothing otherwise. A row without a valid member id gets
   * nothing, as in the classic payout cell: the credit refuses it.
   */
  function payOffer(row: QuestLeaderboardRow): "pay" | "elsewhere" | null {
    if (!mayPay || !emailsOpen || paidWords(row) !== "Unpaid") return null;
    if (!isValidRewardMemberId(row.user_id)) return null;
    return isQuestPrizeCurrency(prizeCurrency(row)) ? "pay" : "elsewhere";
  }

  // The panel's prize must still be the row's prize: after "The prize on that
  // rank no longer matches" the reload shows the new amount, and the panel
  // must not offer the old one again.
  const stillPayable = payTarget
    ? payTarget.questId === questId &&
      emailsOpen &&
      rows.some(
        (row) =>
          row.rank === payTarget.row.rank &&
          row.user_id === payTarget.row.user_id &&
          row.reward === payTarget.row.reward &&
          prizeCurrency(row) === prizeCurrency(payTarget.row) &&
          paidWords(row) === "Unpaid",
      )
    : false;
  // Why the panel's Pay is off, in one line. After a refusal the list reloads:
  // until it has, and while it has failed, the rows on screen are the ones the
  // server just refused, so Pay waits instead of sending a second credit.
  const payHold = boardQ.isError
    ? "The list did not load again. Close this panel and pick the row once it loads."
    : boardQ.isFetching
      ? "Reading the list again before another go."
      : stillPayable
        ? null
        : "The list changed since you opened this prize. Close this panel and pick the row again.";

  async function copyAllEmails() {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(emails.join(", "));
      setNote({
        questId,
        tone: "confirmation",
        text: `Copied ${emails.length} winner ${emails.length === 1 ? "email" : "emails"}.`,
      });
    } catch {
      setNote({
        questId,
        tone: "rule",
        text: "Could not copy the emails. Copy each one from the list.",
      });
    }
  }

  const columns: DataTableColumn<QuestLeaderboardRow>[] = [
    {
      key: "rank",
      header: "Rank",
      width: "64px",
      cell: (row) => <TextCell strong>{row.rank}</TextCell>,
    },
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1.2fr)",
      cell: (row) => <MemberCell name={row.username} id={row.user_id} />,
    },
    {
      key: "email",
      header: "Email",
      width: "minmax(0, 1.3fr)",
      cell: (row) => {
        if (!emailsOpen) {
          return (
            <span className="text-ggc-body text-ggc-ink-muted">
              {hiddenEmailWords}
            </span>
          );
        }
        const email = row.email?.trim();
        if (!email) return <TextCell>{EMPTY_VALUE}</TextCell>;
        return (
          <span className="flex max-w-full items-center gap-0.5">
            <span className="text-ggc-body text-ggc-ink [overflow-wrap:anywhere]">
              {email}
            </span>
            <CopyButton
              value={email}
              label={`Copy email of ${winnerWords(row)}`}
            />
          </span>
        );
      },
    },
    {
      key: "points",
      header: "Points",
      width: "minmax(0, 1.5fr)",
      cell: (row) => (
        <TextCell sub={bonusLine(row)}>
          {Number(row.point || 0).toLocaleString("en-US")}
        </TextCell>
      ),
    },
    {
      key: "prize",
      header: "Prize",
      width: "128px",
      type: "money",
      cell: (row) => (
        <TextCell strong={row.reward > 0}>
          {row.reward > 0 ? prizeWords(row) : EMPTY_VALUE}
        </TextCell>
      ),
    },
    {
      key: "paid",
      header: "Paid",
      width: "minmax(0, 1fr)",
      cell: (row) => {
        const words = paidWords(row);
        const offer = payOffer(row);
        return (
          <span className="flex flex-col items-start gap-2">
            {words === "Paid" ? (
              <StatusPill status="Paid" />
            ) : words === "No prize" ? (
              <StatusPill label="No prize" tone="neutral" />
            ) : (
              <StatusPill label="Unpaid" tone="warning" />
            )}
            {offer === "pay" ? (
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Pay into wallet for rank ${row.rank}, ${winnerWords(row)}`}
                // One credit at a time: the panel, its "Paying…" and the
                // server's answer stay on the member being paid.
                disabled={payM.isPending}
                onClick={() => {
                  setPayError(null);
                  setPayTarget({ questId, questLabel, row });
                }}
              >
                Pay into wallet
              </Button>
            ) : offer === "elsewhere" ? (
              <span className="text-ggc-body text-ggc-ink-muted">
                {`Prizes in ${prizeCurrency(row)} are paid outside this page.`}
              </span>
            ) : null}
          </span>
        );
      },
    },
  ];

  const fromDates = fromOtherRound
    ? `${formatDateTimeParts(board?.source_start_date ?? "").date} to ${formatDateTimeParts(board?.source_end_date ?? "").date}`
    : "";

  return (
    <Shell>
      <FormField
        as="select"
        label="Quest"
        className="max-w-md"
        value={questId}
        // While a credit is in flight the page stays on its quest, so the
        // reload and the confirmation land on the round that was paid.
        disabled={payM.isPending}
        options={quests.map((row) => ({
          value: row._id,
          label: questOptionLabel(row),
        }))}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => {
          setPicked(event.target.value);
          setPayTarget(null);
          setPayError(null);
        }}
      />

      <Notice tone={line.tone}>{line.text}</Notice>

      {fromOtherRound ? (
        <Notice tone="rule">
          {`No points in this round's own dates, so this list is from ${fromDates}. Emails and Pay into wallet stay off.`}
        </Notice>
      ) : null}

      {shownNote?.tone === "rule" ? (
        // The amber Notice has no role of its own; a failed copy is announced.
        <div role="alert">
          <Notice ref={noteRef} tabIndex={-1} tone="rule">
            {shownNote.text}
          </Notice>
        </div>
      ) : shownNote ? (
        <Notice ref={noteRef} tabIndex={-1} tone={shownNote.tone}>
          {shownNote.text}
        </Notice>
      ) : null}

      <section aria-label="Winners list" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
            Winners
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="text"
              disabled={boardQ.isFetching}
              onClick={() => void boardQ.refetch()}
            >
              Refresh
            </Button>
            {emails.length > 0 ? (
              <Button
                variant="secondary"
                icon="copy"
                onClick={() => void copyAllEmails()}
              >
                Copy all winner emails
              </Button>
            ) : null}
          </div>
        </div>

        {boardQ.isLoading ? (
          <StateBlock variant="loading" shape="rows" label="Loading winners" />
        ) : boardQ.isError ? (
          <StateBlock
            variant="error"
            what="winners"
            reason={getApiErrorMessage(
              boardQ.error,
              "The winners list did not load. Please try again.",
            )}
            onRetry={() => void boardQ.refetch()}
          />
        ) : rows.length === 0 ? (
          <StateBlock
            variant="empty"
            title="Nobody has points yet"
            text="Winners show here once members earn points in this quest."
          />
        ) : (
          <DataTable
            title="Winners"
            columns={columns}
            rows={pageRows}
            rowKey={rowKey}
            selectedKey={payTarget ? rowKey(payTarget.row) : null}
            minWidth={960}
            stacked={{
              title: (row) => `Rank ${row.rank}, ${winnerWords(row)}`,
              // The heading names the member, so the member's user ID and
              // its Copy go under More details, never the rank alone.
              facts: ["rank", "email", "points", "prize"],
              action: "paid",
            }}
            pager={{
              page: currentPage,
              pageSize,
              total: rows.length,
              pageSizeOptions: WINNERS_PAGE_SIZES,
              onPageChange: (next) =>
                setPaging({ questId, page: next, pageSize }),
              onPageSizeChange: (size) =>
                setPaging({ questId, page: 1, pageSize: size }),
            }}
          />
        )}
      </section>

      <DetailPanelDock>
        {payTarget ? (
          <WinnerPayPanel
            // #4368: one panel per winner, so a reason typed for one winner
            // never carries over to another winner's credit.
            key={`${payTarget.questId}:${payTarget.row.rank}:${payTarget.row.user_id}`}
            row={payTarget.row}
            questLabel={payTarget.questLabel}
            hold={payHold}
            busy={payM.isPending}
            error={payError}
            attempt={attempt}
            onPay={(reason) => {
              setPayError(null);
              payM.mutate({ target: payTarget, reason });
            }}
            onClose={() => {
              setPayTarget(null);
              setPayError(null);
            }}
          />
        ) : null}
      </DetailPanelDock>
    </Shell>
  );
}
