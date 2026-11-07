"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";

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
  BANNER_ARTWORK_WARNING,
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
  questStartLine,
  questTitle,
  rankPrizesSaveError,
  rankPrizesSavePayload,
  rankPrizesStage,
  rankPrizesStageNow,
  rankRemoval,
  refusalCode,
  saveWasRefused,
  savedPrizeKey,
  sortedPrizes,
  withAddedRank,
  withPrize,
} from "./rankPrizesModel";

/**
 * The open side panel. An edit remembers what its rank held when it opened
 * (`savedPrizeKey`), so a list read again under it shows whether that rank
 * changed meanwhile; an add remembers the rank it opened for, so a list read
 * again under it (after a save whose outcome is unknown, say) never quietly
 * moves the typed prize to the next rank. `gone` is an edit whose rank left
 * the list: nothing is drawn for it, and a refusal it was showing moves to
 * the page.
 */
type Panel =
  | { kind: "add"; rank: number }
  | { kind: "edit"; rank: number; saved: string }
  | { kind: "gone"; rank: number }
  | { kind: "payout" };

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
  /** The saved rank an edit or a removal changes; none for an add. */
  rank?: number;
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
const SUBTITLE =
  "How much each winning rank gets when the quest ends, and when it is paid.";
const LOCK_READ_OFF = "Saves are off until the lock read works.";
const LIST_READ_OFF = "Saves are off until the quest list loads again.";
const REREAD_OFF = "Saves are off until the saved prizes are read again.";
const READING_LOCKS =
  "Reading the edit locks: the edit controls show once that is done.";
const QUEST_GONE =
  "That quest is no longer in your list. Pick another quest to see its prizes.";
/** setTimeout's longest wait; a longer one would fire at once. */
const MAX_TIMER_MS = 2_147_483_647;
const ALERT = "text-ggc-body text-ggc-danger m-0";
/**
 * The redesigned pages' root (Winners, Conversion lists): the body sits in
 * the frame's page column and scrolls with it; only the side panel goes into
 * DetailPanelDock, rendered last.
 */
const ROOT = "relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5";
/**
 * The prize table's narrowest width. Board 1A caps the list at 640px, so the
 * table fits inside it (Rank 96px and the 120px lock or Edit column, with
 * room for "1,000,000.00 THB"), and the lock icons and each row's Edit show
 * without a sideways scroll. Narrower screens scroll the table sideways.
 */
const TABLE_MIN_WIDTH = 400;

/** "Rank 6 added: …" read after a quest's name: "In GGQ …, rank 6 added: …". */
function inQuest(quest: ResponseQuestDate, done: string): string {
  return `In ${questTitle(quest)}, ${done.charAt(0).toLowerCase()}${done.slice(1)}`;
}

/** Sentences that may be missing, joined; null when there are none. */
function joinWords(...parts: (string | null | undefined)[]): string | null {
  const words = parts.filter(Boolean).join(" ");
  return words || null;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className={ROOT}>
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
 * ("<quest> is running": asks first, with the pool now and after), 1D Could
 * not save ("Prizes were not saved. Nothing changed.", then the server's
 * words; the typed prize stays, and the page reads the list again in place of
 * the board's Reload). 1D's "Nothing changed" is said only when the server
 * refused the save: a timeout or a 5xx may have saved, so the page says so,
 * closes any ask, and keeps saves off until the list is read again; an open
 * Add a rank that the list read again moves on says so and starts empty, so
 * a retry never adds the same prize twice. Wording and order follow the
 * boards; where the kit cannot draw a board part (the THB suffix in the prize
 * box, the 1C pool rows, the 1D dialog) the nearest kit part carries the same
 * words. Saving prizes is Super Admin only on the server
 * (`@Roles('superadmin')`), so only a Super Admin sees an edit control, as in
 * the classic editor.
 *
 * Only the side panels go into DetailPanelDock: the page body stays in the
 * frame's page column, so a long prize list scrolls with the page.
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
  /** A refusal with no open panel or ask to show it in. */
  const [pageError, setPageError] = useState<string | null>(null);
  /**
   * A save whose outcome is unknown may have landed: no save goes until the
   * list and the locks are read again. Holds the number of the re-read that
   * is on its way, so an older re-read finishing never lifts a newer one.
   */
  const [rereading, setRereading] = useState<number | null>(null);
  const rereadCount = useRef(0);

  // The quest on screen when a save comes back. A save is pinned to the quest
  // it was started for: its answer never closes, asks over, or fills in a
  // panel of another quest the admin moved to meanwhile.
  const shownQuestId = quest?._id ?? null;
  const shownQuestRef = useRef<string | null>(shownQuestId);
  useEffect(() => {
    shownQuestRef.current = shownQuestId;
  }, [shownQuestId]);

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
      if (shownQuestRef.current === pending.quest._id) {
        setAsking(null);
        setPanel(null);
        setSaveError(null);
        setPageError(null);
        setNotice(pending.done);
      } else {
        // The admin is on another quest now: leave its panel and what was
        // typed there alone, and say which quest this save changed.
        setNotice(inQuest(pending.quest, pending.done));
      }
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(saved._id),
      });
    },
    onError: (error, { pending, acknowledgeLive }) => {
      // The quest may have started, or another admin saved, meanwhile: read
      // the list and the locks again, so the next try is built from what the
      // server holds now.
      const reread = Promise.all([
        queryClient.invalidateQueries({ queryKey: questListQueryKey }),
        queryClient.invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(pending.quest._id),
        }),
      ]);
      const refused = saveWasRefused(error);
      if (!refused) {
        // No clear answer: the save may have landed. Hold every save until
        // the page holds what the server holds now (invalidation settles
        // whether the reads succeed or fail; a failed read keeps saves off
        // on its own).
        rereadCount.current += 1;
        const count = rereadCount.current;
        setRereading(count);
        void reread.then(() =>
          setRereading((current) => (current === count ? null : current)),
        );
      }
      if (shownQuestRef.current !== pending.quest._id) {
        // Never ask over, or write into, another quest's page: say on the
        // page which quest was not saved.
        setPageError(
          rankPrizesSaveError(
            error,
            revisionsEnabled,
            questTitle(pending.quest),
          ),
        );
        return;
      }
      const code = refusalCode(error);
      if (
        refused &&
        code === LIVE_CHANGE_UNCONFIRMED &&
        pending.ask &&
        !acknowledgeLive
      ) {
        // It started between the lock read and the save: ask first (1C).
        setSaveError(null);
        setAsking({ pending, dialog: pending.ask, acknowledgeLive: true });
        return;
      }
      // The agreed change was built from an old list, or may have saved:
      // close the ask, so the next try is built from the list read again.
      if (!refused || code === REVISION_CONFLICT) setAsking(null);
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
    setPageError(null);
  }

  const pickerOptions = pickerQuests(quests).map((row) => ({
    value: row._id,
    label: questPickerLabel(row),
  }));

  // What the last save did, or why it was not saved, when no panel or ask is
  // open to say it.
  const pageMessages = (
    <>
      {notice ? <Notice tone="confirmation">{notice}</Notice> : null}
      {pageError ? (
        <p role="alert" className={ALERT}>
          {pageError}
        </p>
      ) : null}
    </>
  );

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
        {pageMessages}
        <Notice tone="rule">{QUEST_GONE}</Notice>
      </Shell>
    );
  }

  if (!quest) {
    return (
      <Shell>
        {mayWrite ? (
          <StateBlock
            variant="empty"
            title="No quests yet"
            text="Create a quest first, then come back to set its prizes."
          />
        ) : (
          <StateBlock variant="empty" title="No quests to show" />
        )}
      </Shell>
    );
  }

  const stage = rankPrizesStage(quest, capabilities, nowMs);
  const frozenNow =
    stage === "frozen"
      ? frozenWords(
          prizesFrozenBy(quest, capabilities, nowMs),
          revisionsEnabled,
          // Only a Super Admin can create a revision or a quest.
          mayWrite,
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
  const editableStage = stage === "before" || stage === "running";
  const canEdit = mayWrite && readsDone && editableStage;
  // Said while the page's own reads are on their way, so a Super Admin never
  // meets a read-only page with no reason (and a read that hangs says so).
  const readingLocks =
    mayWrite &&
    editableStage &&
    !readsDone &&
    !listReadFailed &&
    !lockReadFailed;
  const rankToAdd = nextRank(prizes);
  const canAdd = canEdit && rankToAdd <= MAX_RANK;
  const saving = saveM.isPending;
  // The save on its way is for the quest on screen. It is pinned to the panel
  // it came from as well as to its quest: until it is back no other panel
  // opens and its own panel stays (Esc and the close button wait too), so its
  // answer always lands where it was made. A save whose quest left the list
  // answers on the page instead, and never holds the quest picked next.
  const savingHere = saving && saveM.variables?.pending.quest._id === quest._id;
  const name = questTitle(quest);
  const questLine = questStartLine(quest, nowMs);

  const editing =
    panel?.kind === "edit"
      ? (prizes.find((row) => row.rank === panel.rank) ?? null)
      : null;
  // The list read again no longer has the open rank (another admin removed
  // it, or the ladder renumbered): close its panel. The refusal it was
  // showing stays, on the page (`strandedError`), whichever of the two lands
  // first, so it never vanishes with the panel.
  if (panel?.kind === "edit" && !editing) {
    setPanel({ kind: "gone", rank: panel.rank });
  }
  // A refusal with no panel or ask to show it in shows on the page. Besides
  // a gone rank, that is a save whose quest left the list on its way (which
  // closed its panel) and came back before the answer.
  const strandedError =
    !saveError || asking
      ? null
      : panel?.kind === "gone"
        ? `Rank ${panel.rank} is no longer in this quest's prizes. ${saveError}`
        : panel === null
          ? saveError
          : null;
  // The open rank holds another prize now: the panel shows that prize again
  // and says so, so one more Save never overwrites a prize nobody opened.
  const changedNote =
    panel?.kind === "edit" && editing && savedPrizeKey(editing) !== panel.saved
      ? `Rank ${editing.rank} changed while you were editing: it is now ${prizeWords(Number(editing.reward), editing.currency)}. Check it, then save again.`
      : null;

  // The open Add a rank was opened for another rank: the list read again
  // moved on under it (a save whose outcome was unknown landed, or another
  // admin added or removed a rank). The panel starts again empty and says so.
  const addMovedNote =
    panel?.kind === "add" && panel.rank !== rankToAdd
      ? `The prize list changed while this panel was open: it now adds rank ${rankToAdd}, not rank ${panel.rank}. Check the list, then type the prize again.`
      : null;

  /**
   * Why an open panel or ask cannot save right now; the typed value stays.
   * `rank` is the saved rank an edit or a removal changes.
   */
  function blockedReason(rank?: number): string | null {
    if (listReadFailed) return LIST_READ_OFF;
    if (rereading !== null) return REREAD_OFF;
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
    setPageError(null);
  }

  function openEdit(prize: QuestReward) {
    open({ kind: "edit", rank: prize.rank, saved: savedPrizeKey(prize) });
  }

  function close() {
    if (savingHere) return;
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
    if (!canEdit || rereading !== null) return;
    setSaveError(null);
    setPageError(null);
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
      // Board 1C. The kit dialog takes one consequence, so the board's pool
      // rows read as its next sentence, and the classic editor's banner
      // warning (kept by the founder, 2 Nov) as its last.
      ask: {
        title: `${name} is running`,
        consequence: `Members are competing for these prizes. Prizes already saved cannot be changed or removed while the quest runs. You can still add a new rank. Prize pool now ${poolWords(prizes)}; after adding rank ${rankToAdd} (${prizeWords(amount)}), ${poolWords(after)}. ${BANNER_ARTWORK_WARNING}`,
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
      rank: prize.rank,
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
      rank,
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
      // No amount changes here, so no banner-artwork warning (founder, 2 Nov
      // 2026, second batch): it stays on the Add a rank ask only.
      ask: {
        title: `${name} is running`,
        consequence: `Members are competing for these prizes. Every prize stays as saved, and the prize pool stays at ${poolWords(prizes)}; only how and when the prizes are paid changes.`,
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
      type: "money",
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
            disabled={savingHere}
            onClick={() => openEdit(row)}
          >
            Edit
          </Button>
        ) : null,
    },
  ];

  // What an open ask cannot do right now: Confirm sends nothing and says why.
  const askOff = asking ? blockedReason(asking.pending.rank) : null;

  return (
    <div className={ROOT}>
      <PageHeader title={TITLE} icon="gift" subtitle={SUBTITLE} />

      {/* Off while a save is on its way: its answer belongs to this quest. */}
      <FormField
        as="select"
        label="Quest"
        className="max-w-md"
        value={selectedId}
        options={pickerOptions}
        disabled={saving}
        onChange={(event) => pickQuest(event.target.value)}
      />

      {pageMessages}
      {strandedError ? (
        <p role="alert" className={ALERT}>
          {strandedError}
        </p>
      ) : null}

      {listReadFailed ? (
        <StateBlock
          variant="error"
          what="the latest quest list"
          reason={getApiErrorMessage(listQ.error, LIST_READ_OFF)}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {stage === "frozen" ? <Notice tone="rule">{frozenNow}</Notice> : null}
      {stage === "ended" ? (
        <Notice tone="rule">
          This quest has ended. The prizes are fixed, so nothing here can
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
      {readingLocks ? (
        <p role="status" className="text-ggc-body text-ggc-ink-muted m-0">
          {READING_LOCKS}
        </p>
      ) : null}

      {/* Board 1A: the section head carries its Edit action. */}
      <section aria-label="How prizes are paid" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
            How prizes are paid
          </h2>
          {canEdit ? (
            <Button
              variant="secondary"
              size="header"
              aria-label="Edit how prizes are paid"
              disabled={savingHere}
              onClick={() => open({ kind: "payout" })}
            >
              Edit
            </Button>
          ) : null}
        </div>
        <KeyValueList
          parts={[
            {
              items: [
                { label: "Who pays", value: payout.paid },
                { label: "When", value: payout.when },
                { label: "Payout time", value: payout.at },
              ],
            },
          ]}
        />
      </section>

      <section aria-label="Prize list" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
              {quest.name?.trim()
                ? `Prizes in ${name}`
                : "Prizes in this quest"}
            </h2>
            {stage === "running" ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                {`The quest has started, so saved prizes are locked.${canAdd ? " You can still add a rank." : ""}`}
              </p>
            ) : null}
          </div>
          {canAdd ? (
            <Button
              variant="secondary"
              size="header"
              icon="plus"
              disabled={savingHere}
              onClick={() => open({ kind: "add", rank: rankToAdd })}
            >
              Add a rank
            </Button>
          ) : null}
        </div>
        {/* Board 1A: the list and its pool are at most 640px wide. */}
        <div className="flex max-w-[640px] flex-col gap-3">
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
              title="Rank prizes"
              columns={columns}
              rows={prizes}
              rowKey={(row) => String(row.rank)}
              selectedKey={
                panel?.kind === "edit" ? String(panel.rank) : undefined
              }
              minWidth={TABLE_MIN_WIDTH}
              stacked={{
                title: (row) => `Rank ${row.rank} prize`,
                facts: ["rank", "prize"],
                action: "action",
              }}
            />
          )}
          <KeyValueList
            parts={[
              { items: [{ label: "Prize pool", value: poolWords(prizes) }] },
            ]}
          />
        </div>
      </section>

      {/* Only the side panel docks: the page body above scrolls with the
          frame's page column. */}
      <DetailPanelDock>
        {panel?.kind === "add" ? (
          <RankPrizePanel
            key={`add-${quest._id}`}
            mode="add"
            rank={rankToAdd}
            questLine={questLine}
            saving={saving}
            error={asking ? null : saveError}
            blockedReason={
              blockedReason() ??
              (rankToAdd > MAX_RANK
                ? `A quest takes at most ${MAX_RANK} ranks.`
                : null)
            }
            changedNote={addMovedNote}
            onSave={addRank}
            onClose={close}
          />
        ) : null}

        {editing ? (
          <RankPrizePanel
            key={`edit-${quest._id}-${editing.rank}`}
            mode="edit"
            rank={editing.rank}
            questLine={questLine}
            current={Number(editing.reward)}
            currency={editing.currency}
            saving={saving}
            error={asking ? null : saveError}
            blockedReason={blockedReason(editing.rank)}
            changedNote={changedNote}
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
      </DetailPanelDock>

      <ConfirmDialog
        open={Boolean(asking)}
        title={asking?.dialog.title ?? ""}
        consequence={asking?.dialog.consequence ?? ""}
        confirmLabel={asking?.dialog.confirmLabel ?? ""}
        tone={asking?.dialog.tone}
        busy={saving}
        error={asking ? joinWords(saveError, askOff) : null}
        onConfirm={() => {
          // Saves are off (a read failed or is due, or the quest moved on):
          // the dialog says why, and nothing is sent.
          if (!asking || askOff) return;
          // A refusal from the last try never shows over this one.
          setSaveError(null);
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
    </div>
  );
}
