"use client";

import {
  notifyManager,
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";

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
  lockedRanks,
  nextStageChangeAt,
  poolWords,
  questTitle,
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
import { isRefusal } from "../ui/refusal";
import {
  heldNoticeShown,
  isRevisionConflict,
  clearUnsure,
  noteUnread,
  noteUnsure,
  noteWriteFailure,
  resendRefused,
  readQuests,
  readQuestsAgain,
  questListReads,
  useQuestListReads,
  releaseWrite,
  settleWrites,
  useHeldWrite,
  useNeedsRead,
  useUnsureWrite,
  unreadWords,
  type HeldWrite,
} from "./editQuestHeld";
import { configMoved, questMoved } from "./editQuestModel";
import {
  PAYOUT_MODES,
  canAddRank,
  draftPoolWords,
  lockedRankProblem,
  payoutWhen,
  rewardsChanged,
  rewardsFromQuest,
  rewardsLocks,
  type RewardsLocks,
  rewardsOutcome,
  rewardsProblems,
  rewardsSaveInput,
  rewardsReadWords,
  rewardsSavedWords,
  withNewRank,
  withSavedRanksRestored,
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

/** A Check that found the quest without the save, while it stays held. */
const NOT_IN_READ_HELD =
  "Your save was not in the quest just read, but it may still land, so every write on this quest stays off. Check again in a moment, or choose Edit the rewards again: if the first save lands after that, the server refuses the next one as out of date.";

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
  // A save a Check found newer, different terms over: the attempt stays,
  // across a revisit, until the admin starts again from the latest (#7489
  // security review).
  const unsureWrite = useUnsureWrite(
    quest._id,
    "rewards",
  ) as RewardsWrite | null;
  const [base, setBase] = useState(
    () => heldHere?.base ?? unsureWrite?.base ?? quest,
  );
  const [draft, setDraft] = useState<EditQuestRewards>(
    () => heldHere?.draft ?? unsureWrite?.draft ?? rewardsFromQuest(quest),
  );
  // A Check that found the quest without the save keeps the hold: the first
  // save can still land, so nothing else is written until the admin chooses
  // to edit again (#7489 security review).
  const [notSavedHeld, setNotSavedHeld] = useState<RewardsWrite | null>(null);
  // The ask is for sending a held save again, now with the running quest's
  // consent (#7489 security review).
  const [resendAsk, setResendAsk] = useState(false);
  // A save sent before a revisit can fail after it: the hold then appears
  // here, and the fields take what it sent (#7485 review, as in Tasks).
  const [shownHeld, setShownHeld] = useState(heldHere);
  if (heldHere !== shownHeld) {
    setShownHeld(heldHere);
    if (heldHere) {
      setBase(heldHere.base);
      setDraft(heldHere.draft);
    }
  }
  const [attempted, setAttempted] = useState(false);
  const [asking, setAsking] = useState(false);
  // A save refused because the quest has started: the ask waits for the
  // read of what it allows now, then Save runs again from the top.
  const askAfterRead = useRef<false | "save" | "resend">(false);
  const [done, setDone] = useState<{
    key: number;
    text: string;
    unread?: string;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<string | null>(null);
  // The save went through but the list could not be read after it: every
  // write on the quest stays off until a read comes back (the page offers
  // that read once, for every step).
  const needsRead = useNeedsRead(quest._id);
  const [focusOn, setFocusOn] = useState<
    "done" | "checked" | "stale" | "refused" | "stage" | "reading" | null
  >(null);
  // A Check or Reload read the server refused (403): trying it again cannot
  // change the answer, so there is no Check or Reload, and the save stays
  // held (#7489 review).
  const [refusedAt, setRefusedAt] = useState<{
    error: unknown;
    reads: number;
  } | null>(null);
  // A list read that lands after the refusal shows access is back: Check
  // and Reload return, and the save stays held (#7485 review).
  const listReads = useQuestListReads();
  const readRefused = refusedAt !== null && listReads <= refusedAt.reads;
  // The page already draws the list read's refusal: focus goes to it, so the
  // words are said once (#7485 review).
  const refusedRef = {
    get current() {
      return document.querySelector<HTMLElement>(
        "[data-list-refusal] [role='alert']",
      );
    },
  };
  const doneRef = useRef<HTMLDivElement>(null);
  const checkedRef = useRef<HTMLDivElement>(null);
  const staleRef = useRef<HTMLParagraphElement>(null);
  // The ended or frozen notice: a Save pressed as the quest ends lands here
  // (#7489 review).
  const stageRef = useRef<HTMLDivElement>(null);
  // The line that says the quest is read again after its start or end.
  const readingRef = useRef<HTMLParagraphElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusOn === null) return;
    const target = {
      done: doneRef,
      checked: checkedRef,
      stale: staleRef,
      refused: refusedRef,
      stage: stageRef,
      reading: readingRef,
    }[focusOn].current;
    // The stale line can arrive a render later, with the list read.
    if (!target) return;
    target.focus();
    setFocusOn(null);
  });

  // The step moves on at the quest's start and end on its own: the saved
  // ranks lock at the start, and what the quest allows is read again then.
  const [nowMs, setNowMs] = useState(() => Date.now());
  // When the step sees the quest start or end, it reads the capabilities
  // again, and every write waits until that read, the one it sent itself,
  // has settled: the capabilities held now were read before the boundary
  // (#7489 review). Which read it is goes by its own request, never by
  // when an answer landed: an older read can answer in the same millisecond.
  // A later read that replaces it carries the same wait (the cache hands
  // the replaced read the later one's answer). A read that fails ends the
  // wait, and the page then shows the error with nothing writable.
  const stageReads = useRef(0);
  const [stageReadOut, setStageReadOut] = useState(false);
  const stageReadPending = stageReadOut;
  const readAfterStage = useCallback(() => {
    const asked = ++stageReads.current;
    setStageReadOut(true);
    void queryClient
      .invalidateQueries({ queryKey: questEffectiveTasksQueryKey(quest._id) })
      .finally(() =>
        // After the cache has passed the answer on to the page, so the
        // wait never ends on a render that still shows the old locks.
        notifyManager.schedule(() => {
          if (stageReads.current === asked) setStageReadOut(false);
        }),
      );
  }, [queryClient, quest._id]);
  // The reading line goes when the answer lands: focus it held moves on to
  // Save, never to the page body.
  const readingHadFocus = useRef(false);
  useEffect(() => {
    const line = readingRef.current;
    if (line) {
      readingHadFocus.current = document.activeElement === line;
      return;
    }
    if (!readingHadFocus.current) return;
    readingHadFocus.current = false;
    // Only when the line's going dropped focus: an operator who moved on
    // keeps their place (#7489 review).
    if (document.activeElement && document.activeElement !== document.body)
      return;
    // Save only when it is on: a disabled button cannot hold focus. A read
    // that brings a frozen or ended quest lands on its notice (#7489
    // review). A read that fails needs nothing here: the page's error line
    // for it takes focus as it appears.
    const button = saveButtonRef.current;
    (button && !button.disabled ? button : stageRef.current)?.focus();
  });
  const nextChange = nextStageChangeAt(quest, nowMs);
  useEffect(() => {
    if (nextChange === null) return;
    const wait = Math.min(Math.max(nextChange - Date.now(), 0), MAX_TIMER_MS);
    const timer = setTimeout(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= nextChange) readAfterStage();
    }, wait);
    return () => clearTimeout(timer);
    // A wait longer than a timer can hold fires early and moves nowMs on:
    // the effect then arms the rest of the wait (#7489 review).
  }, [nextChange, nowMs, readAfterStage]);

  // The server said the quest runs (a save refused for want of consent).
  // Until the capabilities are read again, the step counts it running,
  // whatever the browser clock or the older capabilities say (#7489 review).
  const [runningSaid, setRunningSaid] = useState<{
    capabilities: QuestMutationCapabilities | undefined;
  } | null>(null);
  const serverSaysRunning =
    runningSaid !== null && runningSaid.capabilities === capabilities;
  function withServerStage(
    current: RewardsLocks,
    running = serverSaysRunning,
  ): RewardsLocks {
    if (!running || current.stage !== "before") return current;
    return {
      stage: "running",
      ranks: lockedRanks(quest, "running"),
      all: current.all,
    };
  }
  const locks = withServerStage(rewardsLocks(quest, capabilities, nowMs));

  const changed = rewardsChanged(draft, base);
  const moved = questMoved(base, quest);
  // A save that left the prizes and the way of paying as they were (another
  // step's own) moves only the revisions: the edit carries on from the latest.
  const ownFieldsMoved = rewardsChanged(rewardsFromQuest(base), quest);
  if (moved && (!changed || !ownFieldsMoved) && held === null) {
    setBase(quest);
    if (!changed) setDraft(rewardsFromQuest(quest));
  }
  const staleCopy = moved && changed && ownFieldsMoved && held === null;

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
      // The capabilities are read after the list, so they answer for the
      // revision the list now shows.
      const rows = await readQuestsAgain(queryClient);
      await queryClient
        .invalidateQueries({
          queryKey: questEffectiveTasksQueryKey(sent.base._id),
        })
        .catch(() => undefined);
      return { saved, rows };
    },
    onMutate: () => {
      setDone(null);
      setChecked(null);
    },
    onError: (error, sent) => {
      if (
        refusalCode(error) === LIVE_CHANGE_UNCONFIRMED &&
        !sent.acknowledgeLive
      ) {
        // It started between the lock read and the save: nothing was
        // written, so ask first, as a click on a running quest does.
        // The ask opens only once what the quest allows now has been read
        // again: the capabilities held were read before the start, and the
        // read may say nothing can change (#7489 review).
        save.reset();
        setRunningSaid({ capabilities });
        setNowMs(clockNow());
        readAfterStage();
        // A held save sent again before the start: its hold stays, and the
        // ask that follows is for sending it again with consent (#7489
        // security review).
        askAfterRead.current =
          heldHere !== null &&
          sent.base === heldHere.base &&
          sent.draft === heldHere.draft
            ? "resend"
            : "save";
        setFocusOn("reading");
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
      setResendAsk(false);
      setNotSavedHeld(null);
      clearUnsure(saved._id, "rewards");
      // A read without the quest, or with an older copy of it, has not seen
      // this save: every write waits for a read that has (#7485 review).
      const readSaw = row !== null && !questMoved(row, saved);
      if (!readSaw) noteUnread(queryClient, latest._id, saved);
      // The notice says what this save stored, from its own answer: a newer
      // list row may already hold someone else's later change (#7489 review).
      // The ask to read again is kept apart: it goes once a read has the
      // save, and the save's own words stay (#7485 review).
      setDone({
        key: clockNow(),
        text: rewardsSavedWords(saved),
        ...(readSaw ? {} : { unread: unreadWords(rows !== null) }),
      });
      setFocusOn("done");
    },
  });
  // Your own save still finishing is not someone else's edit (#7489 review).
  const stale = staleCopy && !save.isPending;

  // A save refused for an older copy (409) would be refused again from the
  // same copy: Save stays off until a read moves the settings revision past
  // it, then Reload or Start again from the latest goes on (#7489 review).
  const onRefusedCopy =
    save.variables !== undefined &&
    isRevisionConflict(save.error) &&
    !configMoved(save.variables.base, quest);
  // The server refused this draft (403): sending it again cannot change
  // that. Save stays off until the draft changes (#7489 review).
  const refusedDraft =
    save.variables !== undefined &&
    isRefusal(save.error) &&
    save.variables.draft === draft;

  const writing = useIsMutating({ mutationKey: EDIT_QUEST_WRITES }) > 0;
  // A rate limit or going offline resends on its own: keep the fields as
  // they were sent until it does.
  const waitingRetry =
    save.isError &&
    ["rateLimited", "offline"].includes(
      describeError(save.error, { op: "write" }).kind,
    );
  const locked =
    writing ||
    held !== null ||
    needsRead ||
    checking ||
    waitingRetry ||
    stageReadPending;
  const off = !editable || locks.all || locked;

  /**
   * The locks of this moment, not of the last render: a timer can lag in a
   * background tab, so a click after the start or the end must not pass on
   * a render made before it (#7489 review). Moves the step on when it has.
   */
  function locksNow(): RewardsLocks {
    const now = clockNow();
    const current = withServerStage(rewardsLocks(quest, capabilities, now));
    if (current.stage !== locks.stage) {
      setNowMs(now);
      // Moving nowMs re-aims the timer, which drops the read the start or
      // end would have made: make it here instead (#7489 review).
      readAfterStage();
    }
    return current;
  }

  /**
   * Puts the locked ranks back as saved, keeping new ranks and the way of
   * paying, so the rest of the edit can still go (#7489 review).
   */
  function restoreSavedRanks() {
    patch(withSavedRanksRestored(draft, base, locks.ranks));
    setAttempted(false);
    document.getElementById(`${idBase}-list`)?.focus();
  }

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
    if (
      !editable ||
      locks.all ||
      locked ||
      stale ||
      onRefusedCopy ||
      refusedDraft ||
      !changed
    )
      return;
    const current = locksNow();
    // The quest ended or froze at the click: nothing is sent, and the
    // notice that says why takes focus (#7489 review).
    if (current.all) {
      setFocusOn("stage");
      return;
    }
    // It started at the click: what it allows now is read first, and Save
    // waits for that answer (#7489 review).
    if (current.stage !== locks.stage) {
      setFocusOn("reading");
      return;
    }
    setAttempted(true);
    const rankProblem = lockedRankProblem(draft, base, current.ranks);
    const first = rankProblem ?? problems[0];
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
    if (current.stage === "running") {
      setAsking(true);
      return;
    }
    save.mutate({ step: "rewards", base, draft, acknowledgeLive: false });
  }

  // The read the refusal asked for has answered: ask now, if what the quest
  // allows still lets the change through. The server has said the quest
  // runs, so the ask opens whatever the browser clock says, and a save
  // without consent is never sent again from here.
  useEffect(() => {
    if (!askAfterRead.current || stageReadPending) return;
    const asked = askAfterRead.current;
    askAfterRead.current = false;
    if (asked === "resend") {
      // The held save, refused because the quest started: the hold stays,
      // and the ask offers to send it again with consent, under the locks
      // the read just gave (#7489 security review).
      if (!heldHere || checking || writing || needsRead) return;
      const now = withServerStage(
        rewardsLocks(quest, capabilities, clockNow()),
        true,
      );
      // The held save changes a saved rank that has locked since: it can
      // never go as it is, whether the read just made says the quest runs or
      // only the server's refusal did. Send again goes, so the list says why
      // and takes focus, as it does for Save; the reading line that held
      // focus is gone (#7489 review, round 3).
      const rankLocked =
        editable &&
        !now.all &&
        lockedRankProblem(heldHere.draft, heldHere.base, now.ranks) !== null;
      if (!maySendAgain && !rankLocked) return;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the read's answer is only known once its update is on the page
      setRunningSaid({ capabilities });
      if (now.all) {
        setFocusOn("stage");
        return;
      }
      if (rankLocked) {
        setAttempted(true);
        document.getElementById(`${idBase}-list`)?.focus();
        return;
      }
      setResendAsk(true);
      setAsking(true);
      return;
    }
    // A read that failed or a step that cannot write: the reading line's
    // hand-off places focus.
    if (!editable || locked || stale || !changed) return;
    // The server's word that the quest runs carries over to the answer just
    // read: the read says what may change, never that it has not started.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the read's answer is only known once its update is on the page
    setRunningSaid({ capabilities });
    const current = withServerStage(
      rewardsLocks(quest, capabilities, clockNow()),
      true,
    );
    if (current.all) {
      setFocusOn("stage");
      return;
    }
    const rankProblem = lockedRankProblem(draft, base, current.ranks);
    if (rankProblem) {
      setAttempted(true);
      document.getElementById(`${idBase}-list`)?.focus();
      return;
    }
    setAsking(true);
  });

  // Sending again is a write: it needs the role, scope and quest stage of
  // now, not of when the save was first sent.
  const maySendAgain =
    editable &&
    !locks.all &&
    // A resend the server refused (403) cannot go through by sending it
    // again: Check stays, Send again goes (#7489 review).
    !isRefusal(save.error) &&
    !resendRefused(heldHere) &&
    (heldHere === null ||
      lockedRankProblem(heldHere.draft, heldHere.base, locks.ranks) === null);

  /**
   * Sends the held save again, exactly as it went, under the locks of now.
   * A rate limit or offline wait calls this when it ends: when the save
   * cannot go, the wait ends without sending and the fields open again.
   */
  function sendAgain() {
    const again = heldHere ?? save.variables;
    const current = locksNow();
    const blocked =
      !maySendAgain ||
      checking ||
      writing ||
      needsRead ||
      (held !== null && held !== heldHere) ||
      (!heldHere && stale) ||
      // A refused save (a rate limit) went on revisions read since moved on
      // by another step's save: resending it would be refused as out of
      // date. The wait ends and the rebased draft waits for Save (#7485
      // review). A held save keeps its own body.
      (!heldHere &&
        save.variables !== undefined &&
        questMoved(save.variables.base, quest)) ||
      !again ||
      // A start or end passed: nothing goes until a read sent after it has
      // answered (#7489 review).
      stageReadPending ||
      current.stage !== locks.stage ||
      current.all ||
      lockedRankProblem(again.draft, again.base, current.ranks) !== null;
    if (blocked) {
      if (!heldHere && save.isError) save.reset();
      return;
    }
    if (current.stage === "running" && !again.acknowledgeLive) {
      // Sent before the start, without the running quest's consent: the
      // server would refuse it as it is. A held save asks first and goes
      // with consent; a rate-limit wait just ends, and Save asks (#7489
      // security review).
      if (heldHere) {
        setResendAsk(true);
        setAsking(true);
      } else if (save.isError) {
        save.reset();
      }
      return;
    }
    save.mutate(again);
  }

  /**
   * The ask's Save for a held save sent again: everything Send again
   * checks, on the locks of now, then the same body with the running
   * quest's consent. The hold stays until that save answers; the revision it
   * carries means a first save that lands meanwhile makes this one refused,
   * never applied twice (#7489 security review).
   */
  function confirmResend() {
    setResendAsk(false);
    const again = heldHere;
    if (
      !again ||
      !maySendAgain ||
      checking ||
      writing ||
      needsRead ||
      stageReadPending
    ) {
      setAsking(false);
      return;
    }
    const current = locksNow();
    if (current.all) {
      setAsking(false);
      setFocusOn("stage");
      return;
    }
    if (current.stage !== locks.stage) {
      setAsking(false);
      setFocusOn("reading");
      return;
    }
    if (lockedRankProblem(again.draft, again.base, current.ranks) !== null) {
      setAsking(false);
      return;
    }
    save.mutate({ ...again, acknowledgeLive: true });
  }

  /**
   * The ask's Save: everything Save checks, again, on the locks of now. An
   * ask raised by the server (the quest started under the save) must not
   * carry a change to a saved rank that has locked since (#7489 review).
   */
  function confirmLive() {
    if (!editable || locked || stale || !changed) {
      setAsking(false);
      if (stageReadPending) setFocusOn("reading");
      return;
    }
    const current = locksNow();
    if (current.all) {
      setAsking(false);
      setFocusOn("stage");
      return;
    }
    // A start or end passed while the ask was open: the save waits for a
    // read of what the quest allows now (#7489 review).
    if (current.stage !== locks.stage) {
      setAsking(false);
      setFocusOn("reading");
      return;
    }
    const rankProblem = lockedRankProblem(draft, base, current.ranks);
    if (rankProblem) {
      setAsking(false);
      setAttempted(true);
      document.getElementById(`${idBase}-list`)?.focus();
      return;
    }
    save.mutate({ step: "rewards", base, draft, acknowledgeLive: true });
  }

  /**
   * Settles a held save with a read made now. Only the save held when the
   * read began is released, so a newer unclear save stays held.
   */
  async function checkHeld() {
    const write = heldHere;
    if (!write || checking || writing) return;
    setChecking(true);
    const { rows, error } = await readQuests(queryClient);
    setChecking(false);
    if (!rows && isRefusal(error)) {
      setChecked(null);
      setRefusedAt({ error, reads: questListReads(queryClient) });
      setFocusOn("refused");
      return;
    }
    if (!rows) {
      setChecked(
        "The quest could not be read, so it is still not known whether the save went through. Check again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    const latest = rows.find((row) => row._id === write.base._id);
    if (!latest) {
      // A read without the quest says nothing about the save: keep it held.
      setChecked(
        "The quest was not in the list just read, so it is still not known whether the save went through. Check again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    const outcome = rewardsOutcome(write, latest);
    if (outcome === "notSaved") {
      // The read shows the save had not landed when it ran, not that it
      // never can: the hold stays, and every write on the quest with it,
      // until the admin chooses to edit again (#7489 security review).
      setBase(write.base);
      setDraft(write.draft);
      setNotSavedHeld(write);
      setChecked(NOT_IN_READ_HELD);
      setFocusOn("checked");
      return;
    }
    // A newer, different copy: the attempt is kept beyond this visit before
    // the hold goes, so no render shows neither (#7489 security review).
    if (outcome !== "saved") noteUnsure(write.base._id, write);
    releaseWrite(write.base._id, write);
    save.reset();
    setNotSavedHeld(null);
    if (outcome === "saved") {
      clearUnsure(write.base._id, "rewards");
      setBase(latest);
      setDraft(rewardsFromQuest(latest));
      setAttempted(false);
      // A read, not the save's own answer: it shows what is stored, not
      // whose save stored it (#7489 security review).
      setDone({ key: clockNow(), text: rewardsReadWords(latest) });
      setFocusOn("done");
      return;
    }
    setBase(write.base);
    setDraft(write.draft);
    setFocusOn("stale");
  }

  /**
   * The admin's choice after a Check that found the quest without the save:
   * the hold goes and the edit opens again. A late first save then moves the
   * config revision, so the next one is refused, never applied twice.
   */
  function editAgain() {
    const write = notSavedHeld;
    if (!write || write !== heldHere) return;
    releaseWrite(write.base._id, write);
    save.reset();
    setNotSavedHeld(null);
    setChecked(
      "Your changes are still here, and Save rewards sends them. If the first save lands meanwhile, the server refuses the second as out of date.",
    );
    setFocusOn("checked");
  }

  /** After a conflict: the 409 stays until a read can move the edit on. */
  async function reload() {
    const { rows, error } = await readQuests(queryClient);
    if (!rows && isRefusal(error)) {
      setChecked(null);
      setRefusedAt({ error, reads: questListReads(queryClient) });
      setFocusOn("refused");
      return;
    }
    if (!rows) {
      setChecked(
        "The quest could not be read, so the rewards are still the older copy. Reload again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    // The settings revision must have moved past the copy the save was
    // refused on, or a Save would be refused the same way: the conflict
    // stays. A General save moves only the campaign revision, which a
    // Rewards save does not check (#7485 review).
    const row = rows.find((item) => item._id === quest._id);
    const refusedOn = save.variables?.base;
    if (
      refusedOn &&
      isRevisionConflict(save.error) &&
      (!row || !configMoved(refusedOn, row))
    ) {
      setChecked(
        "The quest just read is still the copy the save was refused on, so the change is not saved yet. Reload again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    setChecked(null);
    save.reset();
  }

  function startFromLatest() {
    clearUnsure(quest._id, "rewards");
    setBase(quest);
    setDraft(rewardsFromQuest(quest));
    setAttempted(false);
    setChecked(null);
    save.reset();
    // The notice and its button go: the rank list's heading takes focus.
    document.getElementById(`${idBase}-list`)?.focus();
  }

  const when = payoutWhen(quest, draft);
  const listProblem = fieldProblem("list");
  const rankProblemNow = lockedRankProblem(draft, base, locks.ranks);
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
            {draft.mode === "manual"
              ? "What each rank wins when the quest ends. Paid by hand, so there is no payout date."
              : "What each rank wins when the quest ends. Paid into the winner's wallet on the payout date below."}
          </p>
          {done ? (
            <Notice
              key={done.key}
              ref={doneRef}
              tabIndex={-1}
              tone="confirmation"
            >
              {done.text}
              {needsRead && done.unread ? ` ${done.unread}` : null}
            </Notice>
          ) : null}
          <div role="status">
            {checked ? (
              <Notice ref={checkedRef} tabIndex={-1} tone="rule" live={false}>
                {checked}
              </Notice>
            ) : null}
            {notSavedHeld !== null && notSavedHeld === heldHere ? (
              <Button
                type="button"
                variant="secondary"
                className="mt-2"
                disabled={checking || writing}
                onClick={editAgain}
              >
                Edit the rewards again
              </Button>
            ) : null}
          </div>
          {editable && stageReadPending && !locks.all ? (
            <p
              ref={readingRef}
              tabIndex={-1}
              role="status"
              className="text-ggc-body text-ggc-ink m-0"
            >
              The quest's start or end has just passed, so what it allows is
              being read again. Save opens when the answer comes back.
            </p>
          ) : null}
          {/* Always drawn, so a notice that appears when the quest ends or
              freezes (by the step's timer or a read) is announced, and is
              focused when a Save finds it (#7489 review). */}
          <div role="status">
            {editable && locks.stage === "ended" ? (
              <Notice ref={stageRef} tabIndex={-1} tone="rule" live={false}>
                This quest has ended, so its rewards are paid from the final
                standings and can no longer change.
              </Notice>
            ) : null}
            {editable && locks.stage === "frozen" ? (
              <Notice ref={stageRef} tabIndex={-1} tone="rule" live={false}>
                {frozenWords(
                  capabilities?.freeze_reason,
                  revisionsEnabled,
                  true,
                )}
              </Notice>
            ) : null}
          </div>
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
          {listProblem && rankProblemNow && !off ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={restoreSavedRanks}
              >
                Put back the saved prizes
              </Button>
            </div>
          ) : null}
          {draft.rows.length > 0 ? (
            <div className="rounded-ggc-xl border-ggc-line overflow-x-auto border">
              <table className="w-full border-collapse text-left">
                <caption className="sr-only">Rank prizes</caption>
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

        {heldHere && heldNoticeShown(save.error) ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-ggc-body text-ggc-ink m-0">
              Your last rewards save got no clear answer, so it may have gone
              through. The rewards show what was sent. Check before changing
              anything else.
            </p>
            <div className="flex flex-wrap gap-2">
              {readRefused ? null : (
                <Button
                  data-held-check
                  type="button"
                  variant="secondary"
                  disabled={checking || writing}
                  onClick={() => void checkHeld()}
                >
                  {checking ? "Checking…" : "Check if the rewards were saved"}
                </Button>
              )}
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
          onRetry={
            maySendAgain && !stale
              ? sendAgain
              : waitingRetry
                ? () => save.reset()
                : undefined
          }
          onCheck={readRefused ? undefined : () => void checkHeld()}
          onReload={readRefused ? undefined : () => void reload()}
        />

        {editable ? (
          <div className="border-ggc-line flex flex-wrap items-center justify-end gap-2 border-t pt-4">
            <Button
              ref={saveButtonRef}
              type="submit"
              variant="primary"
              disabled={
                locks.all ||
                locked ||
                stale ||
                onRefusedCopy ||
                refusedDraft ||
                !changed
              }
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
        onConfirm={resendAsk ? confirmResend : confirmLive}
        onCancel={() => {
          setAsking(false);
          setResendAsk(false);
        }}
      />
    </>
  );
}
