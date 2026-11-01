"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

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
  MAX_RANK,
  distributionFromQuest,
  lockedRanks,
  nextRank,
  payoutSummary,
  prizePool,
  prizeWords,
  questPickerLabel,
  rankPrizesSaveError,
  rankPrizesSavePayload,
  rankPrizesStage,
  rankPrizesStageNow,
  sortedPrizes,
  withAddedRank,
  withPrize,
  withoutRank,
} from "./rankPrizesModel";

type Panel =
  { kind: "add" } | { kind: "edit"; rank: number } | { kind: "payout" };

/** One save, as the page sends it, with the words for after and for asking. */
type PendingSave = {
  prizes: QuestReward[];
  distribution: RewardDistributionDraft;
  /** The confirmation once it saved: "Rank 6 added: 150.00 THB." */
  done: string;
  /** Board 1C: what the admin agrees to before a running quest changes. */
  ask: { title: string; consequence: string; confirmLabel: string } | null;
};

const TITLE = "Rank prizes";
const SUBTITLE = "Set how much each winning rank gets and when it is paid.";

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
 */
export default function RankPrizesPage() {
  const [nowMs] = useState(() => Date.now());
  const { role } = usePermissions();
  const mayWrite = role === "super_admin";
  const queryClient = useQueryClient();

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
    retry: false,
  });
  const quests = listQ.data ?? [];
  const [questId, setQuestId] = useState("");
  const selectedId = questId || quests[0]?._id || "";
  const quest = quests.find((row) => row._id === selectedId) ?? null;

  const locksQ = useQuery({
    queryKey: questEffectiveTasksQueryKey(selectedId),
    queryFn: () => fetchQuestEffectiveTasks(selectedId),
    enabled: Boolean(selectedId),
    retry: false,
  });
  const capabilities = locksQ.data?.capabilities;
  const revisionsEnabled =
    locksQ.data?.revision_workflow?.workflow_enabled === true;

  const [panel, setPanel] = useState<Panel | null>(null);
  const [asking, setAsking] = useState<PendingSave | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const saveM = useMutation({
    mutationFn: async ({
      pending,
      acknowledgeLive,
    }: {
      pending: PendingSave;
      acknowledgeLive: boolean;
    }) => {
      if (!quest) throw new Error("Pick a quest first.");
      return saveQuestRewards(
        quest._id,
        rankPrizesSavePayload({
          quest,
          prizes: pending.prizes,
          distribution: pending.distribution,
          acknowledgeLive,
        }),
      );
    },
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
    onError: (error) => {
      setSaveError(rankPrizesSaveError(error, revisionsEnabled));
      // The quest may have started meanwhile: read the locks again, so the
      // next try asks first.
      void locksQ.refetch();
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
  const prizes = sortedPrizes(quest.rewards);
  const pool = prizePool(prizes);
  const distribution = distributionFromQuest(quest);
  const payout = payoutSummary(quest.end_date, distribution);
  const locked = lockedRanks(quest, stage);
  const lockReadFailed = locksQ.isError;
  // Edits wait for the lock read: a page that guessed would offer a box the
  // server refuses.
  const canEdit = mayWrite && locksQ.isSuccess && stage !== "ended";
  const rankToAdd = nextRank(prizes);
  const canAdd = canEdit && rankToAdd <= MAX_RANK;
  const saving = saveM.isPending;

  function open(next: Panel) {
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
   * ask: once the quest starts they are locked, and the server says so.
   */
  function send(pending: PendingSave) {
    if (!quest) return;
    setSaveError(null);
    const stageNow = rankPrizesStageNow(quest, capabilities);
    if (pending.ask && stageNow === "running") {
      setAsking(pending);
      return;
    }
    saveM.mutate({ pending, acknowledgeLive: false });
  }

  function addRank(amount: number) {
    const after = withAddedRank(prizes, amount);
    send({
      prizes: after,
      distribution,
      done: `Rank ${rankToAdd} added: ${prizeWords(amount)}.`,
      ask: {
        title: "Add a rank to a running quest?",
        consequence: `Saved prizes stay locked and members keep competing for them. The prize pool goes from ${prizeWords(pool)} to ${prizeWords(prizePool(after))}.`,
        confirmLabel: `Add rank ${rankToAdd}`,
      },
    });
  }

  function savePrize(rank: number, amount: number) {
    send({
      prizes: withPrize(prizes, rank, amount),
      distribution,
      done: `Rank ${rank} saved: ${prizeWords(amount)}.`,
      ask: null,
    });
  }

  function removeRank(rank: number) {
    send({
      prizes: withoutRank(prizes, rank),
      distribution,
      done: `Rank ${rank} removed.`,
      ask: null,
    });
  }

  function savePayout(next: RewardDistributionDraft) {
    send({
      prizes,
      distribution: next,
      done: "How prizes are paid is saved.",
      ask: {
        title: "Change how prizes are paid on a running quest?",
        consequence: `Members are already competing. Every prize stays as saved, and the prize pool stays at ${prizeWords(pool)}; only how and when the prizes are paid changes.`,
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
      cell: (row) => <TextCell>{prizeWords(Number(row.reward))}</TextCell>,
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
          options={quests.map((row) => ({
            value: row._id,
            label: questPickerLabel(row),
          }))}
          onChange={(event) => {
            setQuestId(event.target.value);
            setPanel(null);
            setAsking(null);
            setSaveError(null);
            setNotice(null);
          }}
        />

        {notice ? <Notice tone="confirmation">{notice}</Notice> : null}

        {stage === "running" ? (
          <Notice tone="rule">
            Saved prizes are locked while the quest runs: members are competing
            for them.{mayWrite ? " You can still add a rank." : ""}
          </Notice>
        ) : null}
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
            reason={getApiErrorMessage(
              locksQ.error,
              "Prize saves stay off until the lock read works.",
            )}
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
              text="Add a rank so the winners have something to win."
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
              { items: [{ label: "Prize pool", value: prizeWords(pool) }] },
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
          prizes={prizes}
          saving={saving}
          error={saveError}
          onSave={(amount) => savePrize(editing.rank, amount)}
          onRemove={() => removeRank(editing.rank)}
          onClose={close}
        />
      ) : null}

      {panel?.kind === "payout" ? (
        <PayoutPanel
          key={`payout-${quest._id}`}
          endDate={quest.end_date}
          current={distribution}
          saving={saving}
          error={asking ? null : saveError}
          onSave={savePayout}
          onClose={close}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(asking)}
        title={asking?.ask?.title ?? ""}
        consequence={asking?.ask?.consequence ?? ""}
        confirmLabel={asking?.ask?.confirmLabel ?? ""}
        busy={saving}
        error={asking ? saveError : null}
        onConfirm={() => {
          if (asking) saveM.mutate({ pending: asking, acknowledgeLive: true });
        }}
        onCancel={() => {
          setAsking(null);
          setSaveError(null);
        }}
      />
    </DetailPanelDock>
  );
}
