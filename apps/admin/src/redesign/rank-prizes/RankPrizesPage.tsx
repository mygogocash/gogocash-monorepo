"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import type { RewardDistributionDraft } from "@/components/quest/questRewardEditor";
import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  fetchAdminQuests,
  fetchQuestEffectiveTasks,
  questEffectiveTasksQueryKey,
  questListQueryKey,
  saveQuestRewards,
} from "@/lib/query/questQueries";
import type { QuestReward, ResponseQuestDate } from "@/types/quest";

import { FrameIcon } from "../frame/frameIcons";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import PayoutPanel from "./PayoutPanel";
import RankPrizePanel from "./RankPrizePanel";
import {
  LIVE_CHANGE_UNCONFIRMED,
  MAX_RANK,
  REVISION_CONFLICT,
  defaultQuestId,
  distributionFromQuest,
  frozenWords,
  lockedRanks,
  nextRank,
  nextStageChangeAt,
  payoutSummary,
  pickerQuests,
  poolWords,
  prizeWords,
  prizesFrozenBy,
  questPickerLabel,
  rankPrizesSaveError,
  rankPrizesSavePayload,
  rankPrizesStage,
  rankPrizesStageNow,
  rankRemoval,
  refusalCode,
  sortedPrizes,
  withAddedRank,
  withPrize,
} from "./rankPrizesModel";

type Panel =
  { kind: "add" } | { kind: "edit"; rank: number } | { kind: "payout" };

/** What a dialog asks before a save goes. */
type Ask = {
  title: string;
  consequence: string;
  confirmLabel: string;
  tone?: "primary" | "danger";
};

/** One save, as the page sends it, with the words for after and for asking. */
type PendingSave = {
  /**
   * The quest as the page read it at the click. Its prizes and its config
   * revision travel together, so a save built from an old list meets the
   * server's revision check rather than overwrite a newer one.
   */
  quest: ResponseQuestDate;
  prizes: QuestReward[];
  distribution: RewardDistributionDraft;
  /** The confirmation once it saved: "Rank 6 added: 150.00 THB." */
  done: string;
  /**
   * Board 1C: what the admin agrees to before a running quest changes.
   * Agreeing sends the server's consent.
   */
  ask: Ask | null;
  /**
   * Asked at any stage, without consent: a removal saves at once and moves
   * the ranks below it up.
   */
  confirm?: Ask;
};

/** The open dialog: the save it holds, its words, and whether it is consent. */
type Asking = { pending: PendingSave; dialog: Ask; acknowledgeLive: boolean };

const TITLE = "Rank prizes";
const SUBTITLE = "Set how much each winning rank gets and when it is paid.";
const LOCK_READ_OFF = "Saves are off until the lock read works.";
const LIST_READ_OFF = "Saves are off until the quest list loads again.";
const QUEST_GONE =
  "That quest is no longer in your list. Pick another quest to see its prizes.";
/** setTimeout's longest wait; a longer one would fire at once. */
const MAX_TIMER_MS = 2_147_483_647;

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-6 p-6">
      <PageHeader title={TITLE} icon="gift" subtitle={SUBTITLE} />
      {children}
    </div>
  );
}

/**
 * Page 62 · Rank prizes (#4252), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=rank-prizes
 * on `/quest/rank-prizes`.
 *
 * Boards: 1A Rank prizes, 1B Add a rank, 1C Add a rank to a running quest
 * (asks first, with the pool before and after), 1D Could not save (the
 * server's words; the typed prize stays). Saving prizes is Super Admin only on
 * the server (`@Roles('superadmin')`), so only a Super Admin sees an edit
 * control, as in the classic editor.
 *
 * This is a money page, so it never works from a quest list or a lock read
 * another page cached: both are read again when it opens, and edits wait for
 * those reads.
 */
export default function RankPrizesPage() {
  const [openedAtMs] = useState(() => Date.now());
  const [nowMs, setNowMs] = useState(openedAtMs);
  const [tick, setTick] = useState(0);
  const { role } = usePermissions();
  const mayWrite = role === "super_admin";
  const queryClient = useQueryClient();

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
    retry: false,
    // The app's client keeps a list fresh for 2 minutes and never reads it
    // again on mount; Quest tasks and the classic quest page share this key.
    staleTime: 0,
    refetchOnMount: "always",
  });
  const quests = listQ.data ?? [];
  // The quest the admin picked or opened a panel on; until then the page
  // shows the default one. Once set, it never falls back to another quest:
  // if it drops out of a list read again, the page says so (QUEST_GONE).
  const [questId, setQuestId] = useState("");
  const selectedId = questId || defaultQuestId(quests, openedAtMs);
  const quest = quests.find((row) => row._id === selectedId) ?? null;
  const questGone = questId !== "" && quest === null && quests.length > 0;

  const locksQ = useQuery({
    queryKey: questEffectiveTasksQueryKey(selectedId),
    queryFn: () => fetchQuestEffectiveTasks(selectedId),
    enabled: quest !== null,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const capabilities = locksQ.data?.capabilities;
  const revisionsEnabled =
    locksQ.data?.revision_workflow?.workflow_enabled === true;

  // A page left open moves on at the quest's start and end on its own: the
  // saved prizes lock at the start, and the locks are read again then.
  const nextChange = quest ? nextStageChangeAt(quest, nowMs) : null;
  useEffect(() => {
    if (nextChange === null) return;
    const wait = Math.min(Math.max(nextChange - Date.now(), 0), MAX_TIMER_MS);
    const timer = setTimeout(() => {
      const now = Date.now();
      setNowMs(now);
      setTick((count) => count + 1);
      if (now >= nextChange && selectedId) {
        void queryClient.invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(selectedId),
        });
      }
    }, wait);
    return () => clearTimeout(timer);
  }, [nextChange, tick, selectedId, queryClient]);

  const [panel, setPanel] = useState<Panel | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The quest an open panel or ask belongs to has left the list: close them
  // now, so nothing typed for it can be saved to another quest.
  if (questGone && (panel !== null || asking !== null)) {
    setPanel(null);
    setAsking(null);
    setSaveError(null);
  }

  const saveM = useMutation({
    mutationFn: ({
      pending,
      acknowledgeLive,
    }: {
      pending: PendingSave;
      acknowledgeLive: boolean;
    }) =>
      saveQuestRewards(
        pending.quest._id,
        rankPrizesSavePayload({
          quest: pending.quest,
          prizes: pending.prizes,
          distribution: pending.distribution,
          acknowledgeLive,
        }),
      ),
    onSuccess: (saved, { pending }) => {
      queryClient.setQueryData<ResponseQuestDate[]>(
        questListQueryKey,
        (current = []) =>
          current.map((row) =>
            row._id === saved._id ? { ...row, ...saved } : row,
          ),
      );
      setAsking(null);
      setPanel(null);
      setSaveError(null);
      setNotice(pending.done);
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(saved._id),
      });
    },
    onError: (error, { pending, acknowledgeLive }) => {
      // The quest may have started, or another admin saved, meanwhile: read
      // the list and the locks again, so the next try is built from what the
      // server holds now.
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(pending.quest._id),
      });
      const code = refusalCode(error);
      if (code === LIVE_CHANGE_UNCONFIRMED && pending.ask && !acknowledgeLive) {
        // It started between the lock read and the save: ask first (1C).
        setSaveError(null);
        setAsking({ pending, dialog: pending.ask, acknowledgeLive: true });
        return;
      }
      // The agreed change was built from an old list: close the ask, so the
      // next try is built from the list read again.
      if (code === REVISION_CONFLICT) setAsking(null);
      setSaveError(rankPrizesSaveError(error, revisionsEnabled));
    },
  });

  if (listQ.isLoading) {
    return (
      <Shell>
        <StateBlock variant="loading" shape="rows" label="Loading quests" />
      </Shell>
    );
  }

  const listReadFailed = listQ.isError;

  // Only a list never read replaces the page. A list read again that fails
  // keeps the page, the open panel and what was typed (below).
  if (listQ.isLoadingError) {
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

  function pickQuest(id: string) {
    setQuestId(id);
    setPanel(null);
    setAsking(null);
    setSaveError(null);
    setNotice(null);
  }

  const pickerOptions = pickerQuests(quests).map((row) => ({
    value: row._id,
    label: questPickerLabel(row),
  }));

  if (questGone) {
    return (
      <Shell>
        <FormField
          as="select"
          label="Quest"
          className="max-w-md"
          value=""
          options={[
            { value: "", label: "Pick a quest", disabled: true },
            ...pickerOptions,
          ]}
          onChange={(event) => pickQuest(event.target.value)}
        />
        <Notice tone="rule">{QUEST_GONE}</Notice>
      </Shell>
    );
  }

  if (!quest) {
    return (
      <Shell>
        <StateBlock
          variant="empty"
          title="No quests yet"
          text="Create a quest first, then come back to set its prizes."
        />
      </Shell>
    );
  }

  const stage = rankPrizesStage(quest, capabilities, nowMs);
  const frozenNow =
    stage === "frozen"
      ? frozenWords(
          prizesFrozenBy(quest, capabilities, nowMs),
          revisionsEnabled,
        )
      : "";
  const prizes = sortedPrizes(quest.rewards);
  const distribution = distributionFromQuest(quest);
  const payout = payoutSummary(quest, distribution);
  const locked = lockedRanks(quest, stage);
  const lockReadFailed = locksQ.isError;
  // Edits wait for this page's own reads of the list and the locks, and stop
  // while the list cannot be read again: a page that guessed would offer a
  // box the server refuses.
  const readsDone =
    listQ.isFetchedAfterMount &&
    !listReadFailed &&
    locksQ.isFetchedAfterMount &&
    locksQ.isSuccess;
  const canEdit =
    mayWrite && readsDone && (stage === "before" || stage === "running");
  const rankToAdd = nextRank(prizes);
  const canAdd = canEdit && rankToAdd <= MAX_RANK;
  const saving = saveM.isPending;

  /** Why an open panel cannot save right now; the typed value stays. */
  function blockedReason(rank?: number): string | null {
    if (listReadFailed) return LIST_READ_OFF;
    if (!readsDone) return LOCK_READ_OFF;
    if (stage === "ended") {
      return "This quest has ended, so nothing here can change.";
    }
    if (stage === "frozen") return frozenNow;
    if (rank !== undefined && locked.has(rank)) {
      return `Rank ${rank} is locked: the quest has started.`;
    }
    return null;
  }

  function open(next: Panel) {
    // Pin the quest: a panel never moves to another quest on its own.
    if (quest) setQuestId(quest._id);
    setPanel(next);
    setSaveError(null);
    setNotice(null);
  }

  function close() {
    setPanel(null);
    setSaveError(null);
  }

  /**
   * Adding a rank or changing how prizes are paid on a running quest asks
   * first; the server wants that consent. The stage is read again at the
   * click, so a page left open across the start still asks. Prize edits never
   * ask: once the quest starts they are locked, and the server says so. A
   * removal always asks, without consent: it saves at once and renumbers.
   */
  function send(pending: PendingSave) {
    if (!canEdit) return;
    setSaveError(null);
    const stageNow = rankPrizesStageNow(pending.quest, capabilities);
    if (pending.ask && stageNow === "running") {
      setAsking({ pending, dialog: pending.ask, acknowledgeLive: true });
      return;
    }
    if (pending.confirm) {
      setAsking({ pending, dialog: pending.confirm, acknowledgeLive: false });
      return;
    }
    saveM.mutate({ pending, acknowledgeLive: false });
  }

  function addRank(amount: number) {
    if (!quest) return;
    const after = withAddedRank(prizes, amount);
    send({
      quest,
      prizes: after,
      distribution,
      done: `Rank ${rankToAdd} added: ${prizeWords(amount)}.`,
      ask: {
        title: "Add a rank to a running quest?",
        consequence: `Saved prizes stay locked and members keep competing for them. The prize pool goes from ${poolWords(prizes)} to ${poolWords(after)}.`,
        confirmLabel: `Add rank ${rankToAdd}`,
      },
    });
  }

  function savePrize(prize: QuestReward, amount: number) {
    if (!quest) return;
    send({
      quest,
      prizes: withPrize(prizes, prize.rank, amount),
      distribution,
      done: `Rank ${prize.rank} saved: ${prizeWords(amount, prize.currency)}.`,
      ask: null,
    });
  }

  function removeRank(rank: number) {
    if (!quest) return;
    const removal = rankRemoval(prizes, rank);
    send({
      quest,
      prizes: removal.after,
      distribution,
      done: removal.done,
      ask: null,
      confirm: {
        title: `Remove rank ${rank}?`,
        consequence: removal.consequence,
        confirmLabel: `Remove rank ${rank}`,
        tone: "danger",
      },
    });
  }

  function savePayout(next: RewardDistributionDraft) {
    if (!quest) return;
    send({
      quest,
      prizes,
      distribution: next,
      done: "How prizes are paid is saved.",
      ask: {
        title: "Change how prizes are paid on a running quest?",
        consequence: `Members are already competing. Every prize stays as saved, and the prize pool stays at ${poolWords(prizes)}; only how and when the prizes are paid changes.`,
        confirmLabel: "Change how prizes are paid",
      },
    });
  }

  const columns: DataTableColumn<QuestReward>[] = [
    {
      key: "rank",
      header: "Rank",
      width: "96px",
      cell: (row) => <TextCell strong>{row.rank}</TextCell>,
    },
    {
      key: "prize",
      header: "Prize",
      width: "minmax(0, 1fr)",
      cell: (row) => (
        <TextCell>{prizeWords(Number(row.reward), row.currency)}</TextCell>
      ),
    },
    {
      key: "action",
      header: "Lock or edit",
      hideHeader: true,
      width: "120px",
      align: "end",
      cell: (row) =>
        locked.has(row.rank) ? (
          <span className="text-ggc-caption text-ggc-ink-muted inline-flex items-center gap-1">
            <FrameIcon name="lock" size={16} strokeWidth={2} />
            <span className="sr-only">Locked</span>
          </span>
        ) : canEdit ? (
          <Button
            variant="text"
            aria-label={`Edit rank ${row.rank}`}
            onClick={() => open({ kind: "edit", rank: row.rank })}
          >
            Edit
          </Button>
        ) : null,
    },
  ];

  const editing =
    panel?.kind === "edit"
      ? (prizes.find((row) => row.rank === panel.rank) ?? null)
      : null;

  return (
    <DetailPanelDock>
      <div className="flex min-h-0 flex-1 flex-col gap-6 p-6">
        <PageHeader title={TITLE} icon="gift" subtitle={SUBTITLE} />

        <FormField
          as="select"
          label="Quest"
          className="max-w-md"
          value={selectedId}
          options={pickerOptions}
          onChange={(event) => pickQuest(event.target.value)}
        />

        {notice ? <Notice tone="confirmation">{notice}</Notice> : null}

        {listReadFailed ? (
          <StateBlock
            variant="error"
            what="the latest quest list"
            reason={getApiErrorMessage(listQ.error, LIST_READ_OFF)}
            onRetry={() => void listQ.refetch()}
          />
        ) : null}

        {stage === "running" ? (
          <Notice tone="rule">
            Saved prizes are locked while the quest runs: members are competing
            for them.{canAdd ? " You can still add a rank." : ""}
          </Notice>
        ) : null}
        {stage === "frozen" ? <Notice tone="rule">{frozenNow}</Notice> : null}
        {stage === "ended" ? (
          <Notice tone="rule">
            This quest has ended. The prizes are settled, so nothing here can
            change.
          </Notice>
        ) : null}

        {mayWrite && lockReadFailed ? (
          <StateBlock
            variant="error"
            what="edit locks"
            reason={getApiErrorMessage(locksQ.error, LOCK_READ_OFF)}
            onRetry={() => void locksQ.refetch()}
          />
        ) : null}

        <section
          aria-label="How prizes are paid"
          className="flex flex-col gap-3"
        >
          <KeyValueList
            title="How prizes are paid"
            parts={[
              {
                items: [
                  { label: "Paid", value: payout.paid },
                  { label: "When", value: payout.when },
                  { label: "Payout time", value: payout.at },
                ],
              },
            ]}
          />
          {canEdit ? (
            <div>
              <Button
                variant="secondary"
                onClick={() => open({ kind: "payout" })}
              >
                Edit how prizes are paid
              </Button>
            </div>
          ) : null}
        </section>

        <section aria-label="Prize list" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
              Prizes
            </h2>
            {canAdd ? (
              <Button icon="plus" onClick={() => open({ kind: "add" })}>
                Add a rank
              </Button>
            ) : null}
          </div>
          {prizes.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No prizes yet"
              text={
                canAdd
                  ? "Add a rank so the winners have something to win."
                  : "No prizes were set for this quest."
              }
            />
          ) : (
            <DataTable
              title="Prizes"
              columns={columns}
              rows={prizes}
              rowKey={(row) => String(row.rank)}
              selectedKey={
                panel?.kind === "edit" ? String(panel.rank) : undefined
              }
            />
          )}
          <KeyValueList
            parts={[
              { items: [{ label: "Prize pool", value: poolWords(prizes) }] },
            ]}
          />
        </section>
      </div>

      {panel?.kind === "add" ? (
        <RankPrizePanel
          key={`add-${quest._id}`}
          mode="add"
          rank={rankToAdd}
          prizes={prizes}
          saving={saving}
          error={asking ? null : saveError}
          blockedReason={
            blockedReason() ??
            (rankToAdd > MAX_RANK
              ? `A quest takes at most ${MAX_RANK} ranks.`
              : null)
          }
          onSave={addRank}
          onClose={close}
        />
      ) : null}

      {editing ? (
        <RankPrizePanel
          key={`edit-${quest._id}-${editing.rank}`}
          mode="edit"
          rank={editing.rank}
          current={Number(editing.reward)}
          currency={editing.currency}
          prizes={prizes}
          saving={saving}
          error={asking ? null : saveError}
          blockedReason={blockedReason(editing.rank)}
          onSave={(amount) => savePrize(editing, amount)}
          onRemove={() => removeRank(editing.rank)}
          removeOffReason={
            prizes.length <= 1
              ? "A quest needs at least one prize, so its only rank stays."
              : null
          }
          onClose={close}
        />
      ) : null}

      {panel?.kind === "payout" ? (
        <PayoutPanel
          key={`payout-${quest._id}`}
          saved={quest}
          current={distribution}
          saving={saving}
          error={asking ? null : saveError}
          blockedReason={blockedReason()}
          onSave={savePayout}
          onClose={close}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(asking)}
        title={asking?.dialog.title ?? ""}
        consequence={asking?.dialog.consequence ?? ""}
        confirmLabel={asking?.dialog.confirmLabel ?? ""}
        tone={asking?.dialog.tone}
        busy={saving}
        error={asking ? saveError : null}
        onConfirm={() => {
          if (!asking) return;
          saveM.mutate({
            pending: asking.pending,
            acknowledgeLive: asking.acknowledgeLive,
          });
        }}
        onCancel={() => {
          setAsking(null);
          setSaveError(null);
        }}
      />
    </DetailPanelDock>
  );
}
