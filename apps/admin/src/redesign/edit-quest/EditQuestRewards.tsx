"use client";

import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import {
  questEffectiveTasksQueryKey,
  saveQuestRewards,
} from "@/lib/query/questQueries";
import type {
  QuestMutationCapabilities,
  ResponseQuestDate,
} from "@/types/quest";

import {
  BANNER_ARTWORK_WARNING,
  LIVE_CHANGE_UNCONFIRMED,
  frozenWords,
  nextStageChangeAt,
  poolWords,
  questTitle,
  rankPrizesStageNow,
  refusalCode,
  sortedPrizes,
} from "../rank-prizes/rankPrizesModel";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StatusPill from "../ui/StatusPill";
import { describeError } from "../ui/errorCases";
import {
  noteWriteFailure,
  readQuestsAgain,
  releaseWrite,
  settleWrites,
  useHeldWrite,
  type HeldWrite,
} from "./editQuestHeld";
import { questMoved } from "./editQuestModel";
import {
  PAYOUT_MODES,
  canAddRank,
  draftPoolWords,
  lockedRankProblem,
  payoutWhen,
  rewardsChanged,
  rewardsFromQuest,
  rewardsLocks,
  rewardsOutcome,
  rewardsProblems,
  rewardsSaveInput,
  rewardsSavedWords,
  withNewRank,
  withoutRow,
  type EditQuestRewards,
  type RewardsField,
  type RewardsProblem,
} from "./editQuestRewardsModel";
import { EDIT_QUEST_WRITES } from "./EditQuestTasks";

const WRITE_KEY = [...EDIT_QUEST_WRITES, "rewards", "write"] as const;
/** The longest wait `setTimeout` takes (about 24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;

/** The clock, read in event handlers only (never while drawing). */
function clockNow(): number {
  return Date.now();
}

type Props = {
  quest: ResponseQuestDate;
  editable: boolean;
  capabilities: QuestMutationCapabilities | undefined;
  revisionsEnabled: boolean;
};

/** The write as it went: a running quest's save carries the admin's consent. */
type RewardsWrite = HeldWrite<EditQuestRewards> & { acknowledgeLive: boolean };

/**
 * Edit quest, Rewards step (board 4, step 3). Saves
 * `PATCH /point/admin-quest/:id/rewards` (`@Roles('superadmin')`) with the
 * whole prize list and the way of paying, on the config revision the edit
 * started from. A running quest's save asks first and carries
 * `acknowledge_live_reward_change`; its saved ranks are locked.
 */
export default function EditQuestRewardsStep({
  quest,
  editable,
  capabilities,
  revisionsEnabled,
}: Props) {
  const queryClient = useQueryClient();
  const idBase = useId();
  const held = useHeldWrite(quest._id);
  const heldHere = held?.step === "rewards" ? (held as RewardsWrite) : null;
  const [base, setBase] = useState(() => heldHere?.base ?? quest);
  const [draft, setDraft] = useState<EditQuestRewards>(
    () => heldHere?.draft ?? rewardsFromQuest(quest),
  );
  const [attempted, setAttempted] = useState(false);
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<{ key: number; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<string | null>(null);
  // The save went through but the list could not be read after it: the
  // step offers its own read, which never sends the save again.
  const [unread, setUnread] = useState<"idle" | "reading" | "failed" | null>(
    null,
  );
  const [focusOn, setFocusOn] = useState<"done" | "checked" | "stale" | null>(
    null,
  );
  const doneRef = useRef<HTMLDivElement>(null);
  const checkedRef = useRef<HTMLDivElement>(null);
  const staleRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (focusOn === null) return;
    const target = {
      done: doneRef,
      checked: checkedRef,
      stale: staleRef,
    }[focusOn].current;
    // The stale line can arrive a render later, with the list read.
    if (!target) return;
    target.focus();
    setFocusOn(null);
  });

  // The step moves on at the quest's start and end on its own: the saved
  // ranks lock at the start, and what the quest allows is read again then.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const nextChange = nextStageChangeAt(quest, nowMs);
  useEffect(() => {
    if (nextChange === null) return;
    const wait = Math.min(Math.max(nextChange - Date.now(), 0), MAX_TIMER_MS);
    const timer = setTimeout(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= nextChange) {
        void queryClient.invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(quest._id),
        });
      }
    }, wait);
    return () => clearTimeout(timer);
  }, [nextChange, queryClient, quest._id]);

  const locks = rewardsLocks(quest, capabilities, nowMs);

  const changed = rewardsChanged(draft, base);
  const moved = questMoved(base, quest);
  // A save that left the prizes and the way of paying as they were (another
  // step's own) moves only the revisions: the edit carries on from the latest.
  const ownFieldsMoved = rewardsChanged(rewardsFromQuest(base), quest);
  if (moved && (!changed || !ownFieldsMoved) && held === null) {
    setBase(quest);
    if (!changed) setDraft(rewardsFromQuest(quest));
  }
  const stale = moved && changed && ownFieldsMoved && held === null;

  const problems: RewardsProblem[] = [
    ...rewardsProblems(draft),
    ...[lockedRankProblem(draft, base, locks.ranks)].filter(
      (problem): problem is RewardsProblem => problem !== null,
    ),
  ];
  const fieldProblem = (field: RewardsField) =>
    attempted
      ? (problems.find((problem) => problem.field === field)?.message ?? null)
      : null;
  const fieldId = (field: RewardsField) => `${idBase}-${field}`;

  const save = useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (sent: RewardsWrite) => {
      const saved = await saveQuestRewards(
        sent.base._id,
        rewardsSaveInput(sent.base, sent.draft, sent.acknowledgeLive),
      );
      settleWrites(sent.base._id);
      // The list and what the quest lets you change are read again first.
      // The save's answer stands on its own: a failed read must not undo it.
      const [rows] = await Promise.all([
        readQuestsAgain(queryClient),
        queryClient
          .invalidateQueries({
            queryKey: questEffectiveTasksQueryKey(sent.base._id),
          })
          .catch(() => undefined),
      ]);
      return { saved, rows };
    },
    onMutate: () => {
      setDone(null);
      setChecked(null);
      setUnread(null);
    },
    onError: (error, sent) => {
      if (
        refusalCode(error) === LIVE_CHANGE_UNCONFIRMED &&
        !sent.acknowledgeLive
      ) {
        // It started between the lock read and the save: nothing was
        // written, so ask first, as a click on a running quest does.
        save.reset();
        setNowMs(clockNow());
        setAsking(true);
        void queryClient.invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(sent.base._id),
        });
        return;
      }
      // The answer shows on the step, never behind the ask.
      setAsking(false);
      noteWriteFailure(sent.base._id, sent, error);
    },
    onSuccess: ({ saved, rows }) => {
      const row = rows?.find((item) => item._id === saved._id) ?? null;
      // The list row only when it is at least as new as the save's answer.
      const latest = row && !questMoved(row, saved) ? row : saved;
      setBase(latest);
      setDraft(rewardsFromQuest(latest));
      setAttempted(false);
      setAsking(false);
      setUnread(rows ? null : "idle");
      setDone({
        key: clockNow(),
        text: rows
          ? rewardsSavedWords(latest)
          : `${rewardsSavedWords(latest)} The quest could not be read again, so the page shows what the save answered. Read it again before the next change.`,
      });
      setFocusOn("done");
    },
  });

  const writing = useIsMutating({ mutationKey: EDIT_QUEST_WRITES }) > 0;
  // A rate limit or going offline resends on its own: keep the fields as
  // they were sent until it does.
  const waitingRetry =
    save.isError &&
    ["rateLimited", "offline"].includes(
      describeError(save.error, { op: "write" }).kind,
    );
  const locked = writing || held !== null || checking || waitingRetry;
  const off = !editable || locks.all || locked;

  function patch(next: EditQuestRewards) {
    setDraft(next);
    setDone(null);
    setChecked(null);
  }

  function setRowText(rank: number, text: string) {
    patch({
      ...draft,
      rows: draft.rows.map((row) =>
        row.rank === rank ? { ...row, text } : row,
      ),
    });
  }

  function addRank() {
    const next = withNewRank(draft);
    patch(next);
    const rank = next.rows[next.rows.length - 1]?.rank;
    // The new box takes focus once it is drawn.
    requestAnimationFrame(() =>
      document.getElementById(fieldId(`rank-${rank}`))?.focus(),
    );
  }

  function removeRank(rank: number) {
    patch(withoutRow(draft, rank));
    // The row and its button are gone: the table's heading takes focus.
    document.getElementById(`${idBase}-list`)?.focus();
  }

  function submit() {
    if (!editable || locks.all || locked || stale || !changed) return;
    setAttempted(true);
    const first = problems[0];
    if (first) {
      document
        .getElementById(
          first.field === "list" ? `${idBase}-list` : fieldId(first.field),
        )
        ?.focus();
      return;
    }
    // The stage is read at the click: a page left open across the start
    // still asks first.
    if (rankPrizesStageNow(quest, capabilities) === "running") {
      setAsking(true);
      return;
    }
    save.mutate({ step: "rewards", base, draft, acknowledgeLive: false });
  }

  // Sending again is a write: it needs the role, scope and quest stage of
  // now, not of when the save was first sent.
  const maySendAgain = editable && !locks.all;

  /** Sends the held save again, exactly as it went. */
  function sendAgain() {
    if (!maySendAgain || checking || writing) return;
    const again = heldHere ?? save.variables;
    if (again) save.mutate(again);
  }

  /**
   * Settles a held save with a read made now. Only the save held when the
   * read began is released, so a newer unclear save stays held.
   */
  async function checkHeld() {
    const write = heldHere;
    if (!write || checking || writing) return;
    setChecking(true);
    const rows = await readQuestsAgain(queryClient);
    setChecking(false);
    if (!rows) {
      setChecked(
        "The quest could not be read, so it is still not known whether the save went through. Check again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    releaseWrite(write.base._id, write);
    save.reset();
    const latest = rows.find((row) => row._id === write.base._id);
    if (!latest) return;
    const outcome = rewardsOutcome(write, latest);
    if (outcome === "saved") {
      setBase(latest);
      setDraft(rewardsFromQuest(latest));
      setAttempted(false);
      setDone({ key: clockNow(), text: rewardsSavedWords(latest) });
      setFocusOn("done");
      return;
    }
    setBase(write.base);
    setDraft(write.draft);
    if (outcome === "notSaved") {
      setChecked(
        "It was not saved. Your changes are still here, and Save rewards sends them.",
      );
      setFocusOn("checked");
    } else {
      setFocusOn("stale");
    }
  }

  /** Reads the quest after a save whose own read failed; never resends it. */
  async function readAfterSave() {
    if (unread === "reading") return;
    setUnread("reading");
    const rows = await readQuestsAgain(queryClient);
    setUnread(rows ? null : "failed");
  }

  /** After a conflict: the 409 stays until a read can move the edit on. */
  async function reload() {
    const rows = await readQuestsAgain(queryClient);
    if (!rows) {
      setChecked(
        "The quest could not be read, so the rewards are still the older copy. Reload again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    setChecked(null);
    save.reset();
  }

  function startFromLatest() {
    setBase(quest);
    setDraft(rewardsFromQuest(quest));
    setAttempted(false);
    setChecked(null);
    save.reset();
  }

  const when = payoutWhen(quest, draft);
  const listProblem = fieldProblem("list");
  const savedRanks = new Set(sortedPrizes(base.rewards).map((p) => p.rank));
  const addsRanks = draft.rows.some((row) => !savedRanks.has(row.rank));
  const payoutPill =
    quest.reward_status === true ? (
      <StatusPill status="Paid" />
    ) : draft.mode === "manual" ? (
      <StatusPill label="By hand" tone="neutral" />
    ) : (
      <StatusPill status="Scheduled" />
    );

  return (
    <>
      <form
        aria-label="Rewards"
        noValidate
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
              Rewards
            </h2>
            {payoutPill}
          </div>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            What each rank wins when the quest ends. Paid into the winner's
            wallet on the payout date below.
          </p>
          {done ? (
            <Notice
              key={done.key}
              ref={doneRef}
              tabIndex={-1}
              tone="confirmation"
            >
              {done.text}
            </Notice>
          ) : null}
          {unread ? (
            <div role="status" className="flex flex-col items-start gap-2">
              <p className="text-ggc-body text-ggc-ink m-0">
                {unread === "failed"
                  ? "The quest still could not be read. Try again in a moment."
                  : "The quest has not been read since the save. Read it again before the next change."}
              </p>
              <Button
                type="button"
                variant="secondary"
                disabled={unread === "reading"}
                onClick={() => void readAfterSave()}
              >
                {unread === "reading" ? "Reading…" : "Read the quest again"}
              </Button>
            </div>
          ) : null}
          <div role="status">
            {checked ? (
              <Notice ref={checkedRef} tabIndex={-1} tone="rule" live={false}>
                {checked}
              </Notice>
            ) : null}
          </div>
          {editable && locks.stage === "ended" ? (
            <Notice tone="rule">
              This quest has ended, so its rewards are paid from the final
              standings and can no longer change.
            </Notice>
          ) : null}
          {editable && locks.stage === "frozen" ? (
            <Notice tone="rule">
              {frozenWords(capabilities?.freeze_reason, revisionsEnabled, true)}
            </Notice>
          ) : null}
          {editable && locks.stage === "running" ? (
            <Notice tone="rule">
              The quest is running, so saved ranks are locked. You can still add
              a rank or change when prizes are paid; saving asks first.
            </Notice>
          ) : null}
        </section>

        <div className="grid gap-3 md:grid-cols-3">
          <FormField
            id={fieldId("mode")}
            as="select"
            label="How prizes are paid"
            value={draft.mode}
            disabled={off}
            options={PAYOUT_MODES}
            onChange={(event) =>
              patch({
                ...draft,
                mode:
                  PAYOUT_MODES.find((mode) => mode.value === event.target.value)
                    ?.value ?? draft.mode,
              })
            }
          />
          {draft.mode === "after_days" ? (
            <FormField
              id={fieldId("delay")}
              label="Days after the quest ends"
              inputMode="numeric"
              value={draft.delayText}
              disabled={off}
              state={fieldProblem("delay") ? "invalid" : "default"}
              help={fieldProblem("delay") ?? "1 to 365 days."}
              onChange={(event) =>
                patch({ ...draft, delayText: event.target.value })
              }
            />
          ) : null}
        </div>

        <dl className="m-0 grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-1">
            <dt className="text-ggc-caption text-ggc-ink-muted">Payout date</dt>
            <dd className="text-ggc-body text-ggc-ink m-0 tabular-nums">
              {when.date}
            </dd>
            <dd className="text-ggc-caption text-ggc-ink-faint m-0">
              From the end date, Bangkok time
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-ggc-caption text-ggc-ink-muted">Payout time</dt>
            <dd className="text-ggc-body text-ggc-ink m-0 tabular-nums">
              {when.time}
            </dd>
          </div>
        </dl>

        <section className="flex flex-col gap-3">
          <h3
            id={`${idBase}-list`}
            tabIndex={-1}
            className="text-ggc-body text-ggc-ink m-0 font-bold"
          >
            {draft.rows.length === 1 ? "1 rank" : `${draft.rows.length} ranks`}
          </h3>
          {listProblem ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {listProblem}
            </p>
          ) : null}
          {draft.rows.length > 0 ? (
            <div className="rounded-ggc-xl border-ggc-line overflow-x-auto border">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="text-ggc-caption text-ggc-ink-muted">
                    <th scope="col" className="px-3 py-2 font-medium">
                      Rank
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Reward amount
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Currency
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      <span className="sr-only">Lock or remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {draft.rows.map((row) => {
                    const rowLocked = locks.ranks.has(row.rank);
                    const problem = fieldProblem(`rank-${row.rank}`);
                    return (
                      <tr key={row.rank} className="border-ggc-line border-t">
                        <th
                          scope="row"
                          className="text-ggc-body text-ggc-ink px-3 py-2 font-bold tabular-nums"
                        >
                          {row.rank}
                        </th>
                        <td className="px-3 py-2">
                          <FormField
                            id={fieldId(`rank-${row.rank}`)}
                            label={`Reward for rank ${row.rank}`}
                            hideLabel
                            inputMode="decimal"
                            value={row.text}
                            disabled={off || rowLocked}
                            state={problem ? "invalid" : "default"}
                            help={problem ?? undefined}
                            onChange={(event) =>
                              setRowText(row.rank, event.target.value)
                            }
                          />
                        </td>
                        <td className="text-ggc-body text-ggc-ink px-3 py-2">
                          {row.currency}
                        </td>
                        <td className="px-3 py-2">
                          {rowLocked ? (
                            <StatusPill label="Locked" tone="neutral" />
                          ) : (
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={off}
                              onClick={() => removeRank(row.rank)}
                            >
                              Remove rank {row.rank}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              No ranks yet. Add one so members have something to compete for.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="secondary"
              disabled={off || !canAddRank(draft)}
              onClick={addRank}
            >
              Add a rank
            </Button>
            <p className="text-ggc-body text-ggc-ink m-0">
              Total prize pool{" "}
              <span className="font-bold tabular-nums">
                {draftPoolWords(draft)}
              </span>
            </p>
          </div>
        </section>

        {heldHere && !save.isError ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-ggc-body text-ggc-ink m-0">
              Your last rewards save got no clear answer, so it may have gone
              through. The rewards show what was sent. Check before changing
              anything else.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={checking || writing}
                onClick={() => void checkHeld()}
              >
                {checking ? "Checking…" : "Check if the rewards were saved"}
              </Button>
              {maySendAgain ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={checking || writing}
                  onClick={sendAgain}
                >
                  Send the rewards again
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {stale ? (
          <div className="flex flex-col items-start gap-2">
            <p
              ref={staleRef}
              tabIndex={-1}
              role="alert"
              className="text-ggc-body text-ggc-ink m-0"
            >
              Someone else saved this quest's rewards while you were editing,
              and what is stored now is not your change.
            </p>
            <Button type="button" variant="secondary" onClick={startFromLatest}>
              Start again from the latest
            </Button>
          </div>
        ) : null}

        <ErrorLine
          error={save.error}
          op="write"
          about="Could not save the rewards."
          onRetry={sendAgain}
          onCheck={() => void checkHeld()}
          onReload={() => void reload()}
        />

        {editable ? (
          <div className="border-ggc-line flex flex-wrap items-center justify-end gap-2 border-t pt-4">
            <Button
              type="submit"
              variant="primary"
              disabled={locks.all || locked || stale || !changed}
            >
              {save.isPending ? "Saving…" : "Save rewards"}
            </Button>
          </div>
        ) : null}
      </form>

      <ConfirmDialog
        open={asking}
        title={`${questTitle(quest)} is running`}
        consequence={[
          "Members are competing for these prizes. Prizes already saved cannot be changed or removed while the quest runs.",
          `Prize pool now ${poolWords(sortedPrizes(base.rewards))}; after this save, ${draftPoolWords(draft)}.`,
          addsRanks ? BANNER_ARTWORK_WARNING : "",
        ]
          .filter(Boolean)
          .join(" ")}
        confirmLabel="Save rewards"
        busy={save.isPending}
        onConfirm={() => {
          if (locked) return;
          save.mutate({ step: "rewards", base, draft, acknowledgeLive: true });
        }}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
