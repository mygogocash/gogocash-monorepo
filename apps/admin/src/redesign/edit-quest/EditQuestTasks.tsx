"use client";

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { TaskDraft } from "@/components/quest/questTaskEditor";
import { getMembershipTiers } from "@/lib/api/adminModulesApi";
import { getOfferDisplayName, type OfferLike } from "@/lib/offerDisplay";
import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";
import {
  questEffectiveTasksQueryKey,
  saveQuestTasks,
} from "@/lib/query/questQueries";
import type {
  QuestMutationCapabilities,
  QuestTaskConfigSavePayload,
  QuestTaskType,
  ResponseQuestDate,
} from "@/types/quest";

import BilingualFields from "../ui/BilingualFields";
import Button from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import SortableList from "../ui/SortableList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { describeError } from "../ui/errorCases";
import { isRefusal, refusalWords } from "../ui/refusal";
import {
  heldNoticeShown,
  isRevisionConflict,
  noteUnread,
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
  unreadWords,
  type HeldWrite,
} from "./editQuestHeld";
import { configMoved, questMoved } from "./editQuestModel";
import {
  CAP_MAX_WORDS,
  taskTypeChoices,
  upgradesRunningQuest,
  TASK_TYPE_WORDS,
  brandWords,
  changeTaskType,
  customerWords,
  eligibilityChanged,
  hasProblems,
  newTaskDraft,
  storedTaskOffers,
  onlyTaskKeysMoved,
  tasksChanged,
  tasksFromQuest,
  withLatestTaskKeys,
  tasksOutcome,
  tasksProblems,
  questStage,
  type TasksSaveContext,
  tasksSaveInput,
  tasksSavedWords,
  withStoredEligibility,
  type EditQuestTasks,
  type TasksField,
  type TasksLocks,
} from "./editQuestTasksModel";

/** Every Edit quest write shares this prefix: one write at a time on the page. */
export const EDIT_QUEST_WRITES = ["quest", "edit"] as const;
const WRITE_KEY = [...EDIT_QUEST_WRITES, "tasks", "write"] as const;
const WORDING_MAX = 140;

type Props = {
  quest: ResponseQuestDate;
  editable: boolean;
  locks: TasksLocks;
  /**
   * The page's clock, moved on as the quest starts and ends: the save is
   * judged on the quest's stage by its dates at that time.
   */
  nowMs?: number;
  /**
   * The quest's capabilities as read, which say the stage on the server's
   * clock when they can (#7489 review round 5).
   */
  capabilities?: QuestMutationCapabilities | null;
};

/**
 * The body is built once, when Save is pressed, and kept with the held
 * write: Send again repeats exactly that request (the brand's default
 * wording included), and a check compares the stored quest with it.
 */
type TasksWrite = HeldWrite<EditQuestTasks> & {
  payload: QuestTaskConfigSavePayload;
};

/** Spend in THB as typed ("1000.5") to whole satang, or NaN when it is not money. */
function satangOf(text: string): number {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return Number.NaN;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

function bahtText(minor: number | undefined): string {
  if (minor === undefined || !Number.isSafeInteger(minor) || minor < 0) {
    return "";
  }
  const whole = Math.trunc(minor / 100);
  const part = minor % 100;
  return part === 0
    ? String(whole)
    : `${whole}.${String(part).padStart(2, "0")}`;
}

/** A refusal in the server's words, with no "search again"; else what failed and the retry. */
function brandsErrorWords(error: unknown): string {
  if (isRefusal(error)) return refusalWords(error);
  const found = describeError(error, { op: "read" });
  return `${[found.title, found.detail].filter(Boolean).join(" ")} Type to search again.`;
}

/** The ids of the tiers switched on, or null before the tiers are read. */
function activeTierIdsOf(
  tiers: readonly { id: string; isActive: boolean }[] | null,
): ReadonlySet<string> | null {
  return tiers
    ? new Set(tiers.filter((tier) => tier.isActive).map((tier) => tier.id))
    : null;
}

/**
 * Edit quest, Tasks step (board 4, step 2). Saves
 * `PATCH /point/admin-quest/:id/tasks` (`@Roles('superadmin')`) with the
 * whole task list, the audience and the per-user caps, on the config
 * revision the edit started from.
 */
export default function EditQuestTasksStep({
  quest,
  editable,
  locks,
  nowMs,
  capabilities,
}: Props) {
  const queryClient = useQueryClient();
  const idBase = useId();
  // A save with no clear answer is held outside the page (rule 9), as in
  // General: the fields show what was sent and every write stays off.
  const held = useHeldWrite(quest._id);
  const heldHere = held?.step === "tasks" ? (held as TasksWrite) : null;
  const [base, setBase] = useState(() => heldHere?.base ?? quest);
  const [draft, setDraft] = useState<EditQuestTasks>(
    () => heldHere?.draft ?? tasksFromQuest(quest),
  );
  // Bumped whenever the draft is replaced from outside the editor (a read,
  // a check, a held save): the open task's editor starts over from it, so
  // its own boxes never show an older copy (#7485 review).
  const [draftGen, setDraftGen] = useState(0);
  // What was typed in a task's Points and Spend boxes, by task. A value that
  // is not a number stays here when the editor closes, so reopening the
  // task shows the text to correct, not a blank box. Only checked numbers
  // are ever sent; a draft replaced from outside drops it (#7485 review).
  const [typed, setTyped] = useState<ReadonlyMap<string, TypedText>>(
    () => new Map(),
  );
  function replaceDraft(next: EditQuestTasks) {
    setDraft(next);
    setDraftGen((gen) => gen + 1);
    setTyped(new Map());
  }
  // A save sent before a revisit can fail after it: the hold then appears
  // here, and the fields take what it sent, so what shows is what Send the
  // tasks again sends (#7485 review).
  const [shownHeld, setShownHeld] = useState(heldHere);
  if (heldHere !== shownHeld) {
    setShownHeld(heldHere);
    if (heldHere) {
      setBase(heldHere.base);
      replaceDraft(heldHere.draft);
    }
  }
  const [openId, setOpenId] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  // `unread` says to read the quest again; it shows only while that is still
  // so, and goes once a read holds the save (#7485 review).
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
    "done" | "checked" | "stale" | "refused" | "lost" | null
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
  // Stands in for a stale line that went, or will not come: the task list's
  // heading takes focus only if focus went with the line or its Check;
  // wherever the admin has moved it, it stays (#7485 review).
  const lostRef = {
    get current() {
      const active = document.activeElement;
      return active instanceof HTMLElement && active !== document.body
        ? active
        : document.getElementById(`${idBase}-list`);
    },
  };
  useEffect(() => {
    if (focusOn === null) return;
    const target = {
      done: doneRef,
      checked: checkedRef,
      stale: staleRef,
      refused: refusedRef,
      lost: lostRef,
    }[focusOn].current;
    // The stale line can arrive a render later, with the list read.
    if (!target) return;
    target.focus();
    setFocusOn(null);
  });

  const changed = tasksChanged(draft, base);
  const moved = questMoved(base, quest);
  // A save that left the tasks, audience and caps as they were (General's own,
  // say) moves only the revisions: the edit carries on from the latest. New
  // dates rotate the task keys, which counts as a move.
  const ownFieldsMoved = tasksChanged(tasksFromQuest(base), quest);
  // Only the keys moved (a date save, the admin's own included): the open
  // edit carries on, its tasks on the new keys, since the API refuses a key
  // the quest no longer has (#7485 review).
  const keysOnly = ownFieldsMoved && onlyTaskKeysMoved(base, quest);
  // Whether the stale line was drawn on the last render.
  const [staleShown, setStaleShown] = useState(false);
  if (moved && (!changed || !ownFieldsMoved || keysOnly) && held === null) {
    setBase(quest);
    if (!changed) replaceDraft(tasksFromQuest(quest));
    else if (keysOnly) setDraft(withLatestTaskKeys(draft, base, quest));
    // The stale line goes with this copy, or the one a Check asked to focus
    // is not coming: the wait for it ends here, so a later stale line never
    // takes focus unasked, and the list's heading takes focus if it was
    // lost (#7485 review).
    if (focusOn === "stale" || staleShown) setFocusOn("lost");
  }
  const staleCopy =
    moved && changed && ownFieldsMoved && !keysOnly && held === null;

  const [brandSearch, setBrandSearch] = useState("");
  // Each opened editor starts with the whole brand list: a search typed in
  // one never filters another, or the same one reopened (#7485 review).
  const [searchFor, setSearchFor] = useState(openId);
  if (searchFor !== openId) {
    setSearchFor(openId);
    setBrandSearch("");
  }
  const brandPickerOpen = draft.tasks.some(
    (task) => task.clientId === openId && task.task_type === "brand_purchase",
  );
  const offersQuery = {
    search: brandSearch.trim(),
    limit: 100,
    page: 1,
    country: "",
  };
  const offersQ = useQuery({
    queryKey: offersListQueryKey(offersQuery),
    queryFn: () => fetchOffersList(offersQuery),
    // Only while a brand task is open: the stored tasks carry their own names.
    enabled: editable && !locks.tasks && brandPickerOpen,
    // A brand picked here goes into the save: read the list fresh each time
    // the picker opens, never from the cache, so a brand switched off since
    // is not offered. No earlier search's rows while the next loads, either:
    // only the task's own brand shows then (CodeRabbit on #7485).
    refetchOnMount: "always",
    staleTime: 0,
  });
  const tiersQ = useQuery({
    queryKey: ["admin", "membership", "tiers", "quest-audience"],
    queryFn: getMembershipTiers,
    enabled: draft.audience === "membership_tiers",
    // A tier picked here goes into the save: read the list fresh on every
    // visit, never from the cache, so a tier removed since is not offered
    // (#7485 review).
    refetchOnMount: "always",
    staleTime: 0,
  });

  // Brands picked in this edit, kept when a later search no longer lists them.
  const [picked, setPicked] = useState<ReadonlyMap<string, OfferLike>>(
    () => new Map(),
  );
  // Names for every brand the page knows: the stored tasks' own, the ones
  // picked here, then the current list.
  const offers = useMemo(() => {
    const map = new Map<string, OfferLike>(storedTaskOffers(base));
    for (const [id, offer] of picked) map.set(id, offer);
    for (const offer of offersQ.data?.data ?? []) map.set(offer._id, offer);
    return map;
  }, [base, picked, offersQ.data]);

  function pickBrand(offerId: string) {
    const offer = offers.get(offerId);
    if (!offer || picked.has(offerId)) return;
    setPicked((current) => new Map(current).set(offerId, offer));
  }

  // The tiers switched on, once read: a ticked one switched off since is
  // refused on a save that changes what the quest pays (#7485 review round 3).
  const activeTierIds = activeTierIdsOf(tiersQ.isSuccess ? tiersQ.data : null);
  /**
   * What the save is judged on: the quest's stage by its dates and, where
   * they can tell, its capabilities (`questStage`; #7485 review round 3,
   * #7489 review round 5).
   */
  const saveContext = (on: ResponseQuestDate): TasksSaveContext => ({
    base: on,
    ...questStage(on, nowMs, capabilities),
    capsLocked: locks.eligibility,
    activeTierIds,
  });
  const problems = tasksProblems(draft, offers, saveContext(base));
  const fieldProblem = (field: TasksField) =>
    attempted
      ? (problems.fields.find((p) => p.field === field)?.message ?? null)
      : null;
  const fieldId = (field: TasksField) => `${idBase}-${field}`;

  const save = useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: async (sent: TasksWrite) => {
      const saved = await saveQuestTasks(sent.base._id, sent.payload);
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
    onError: (error, sent) => noteWriteFailure(sent.base._id, sent, error),
    onSuccess: ({ saved, rows }) => {
      const row = rows?.find((item) => item._id === saved._id) ?? null;
      // The list row only when it is at least as new as the save's answer.
      const latest = row && !questMoved(row, saved) ? row : saved;
      setBase(latest);
      replaceDraft(tasksFromQuest(latest));
      setOpenId(null);
      setAttempted(false);
      // A read without the quest, or with an older copy of it, has not seen
      // this save: every write waits for a read that has (#7485 review).
      const readSaw = row !== null && !questMoved(row, saved);
      if (!readSaw) noteUnread(queryClient, latest._id, saved);
      setDone({
        key: Date.now(),
        text: tasksSavedWords(latest),
        ...(readSaw ? {} : { unread: unreadWords(rows !== null) }),
      });
      setFocusOn("done");
    },
  });

  // While this page's own save is still finishing, its follow-up read can
  // show the new copy before the step takes it as its base: that is not
  // someone else's save, so the warning waits until the write settles
  // (#7489 review).
  const stale = staleCopy && !save.isPending;
  if (stale !== staleShown) setStaleShown(stale);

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
    writing || held !== null || needsRead || checking || waitingRetry;
  const tasksOff = !editable || locks.tasks || locked;
  const eligibilityOff = !editable || locks.eligibility || locked;
  // The audience or a cap changed, and they locked since (the quest started
  // under the edit): the server would refuse the save. The task edits can
  // still go once those changes are undone (#7485 review).
  const eligibilityStuck = locks.eligibility && eligibilityChanged(draft, base);

  function patch(next: Partial<EditQuestTasks>) {
    setDraft((current) => ({ ...current, ...next }));
    setDone(null);
    setChecked(null);
  }

  function patchTask(clientId: string, next: TaskDraft) {
    setDraft((current) => ({
      ...current,
      tasks: current.tasks.map((task) =>
        task.clientId === clientId ? next : task,
      ),
    }));
    setDone(null);
  }

  function undoEligibility() {
    patch(withStoredEligibility(draft, base));
    setAttempted(false);
    // The notice and its button go: the task list's heading takes focus.
    document.getElementById(`${idBase}-list`)?.focus();
  }

  function addTask() {
    const task = newTaskDraft();
    patch({ tasks: [...draft.tasks, task] });
    setOpenId(task.clientId);
  }

  function removeTask(clientId: string) {
    patch({ tasks: draft.tasks.filter((task) => task.clientId !== clientId) });
    if (openId === clientId) setOpenId(null);
    // The row and its buttons are gone: the list's heading takes focus.
    document.getElementById(`${idBase}-list`)?.focus();
  }

  function submit() {
    // Locked tasks mean a closed window: the audience and caps are locked
    // then too, so nothing here can be saved.
    if (
      !editable ||
      locks.tasks ||
      locked ||
      stale ||
      onRefusedCopy ||
      refusedDraft ||
      !changed
    )
      return;
    setAttempted(true);
    if (eligibilityStuck) {
      document.getElementById(`${idBase}-eligibility`)?.focus();
      return;
    }
    if (hasProblems(problems)) {
      const first = problems.fields[0];
      if (first) {
        // Drawn now, so focus can land on it (the list's line is drawn only
        // once Save is pressed).
        flushSync(() => setAttempted(true));
        document.getElementById(fieldId(first.field))?.focus();
        return;
      }
      const index = problems.tasks.findIndex(Boolean);
      const task = draft.tasks[index];
      if (task) {
        // Open it now, so focus can land on it.
        flushSync(() => setOpenId(task.clientId));
        document.getElementById(`${idBase}-task-${task.clientId}`)?.focus();
      }
      return;
    }
    save.mutate({
      step: "tasks",
      base,
      draft,
      payload: tasksSaveInput(base, draft, offers),
    });
  }

  // Sending again is a write: it needs the role, scope and quest stage of
  // now, not of when the save was first sent.
  const maySendAgain =
    editable &&
    !locks.tasks &&
    // A resend the server refused (403) cannot go through by sending it
    // again: Check stays, Send again goes (#7489 review).
    !isRefusal(save.error) &&
    !resendRefused(heldHere) &&
    !(
      heldHere !== null &&
      locks.eligibility &&
      (eligibilityChanged(heldHere.draft, heldHere.base) ||
        upgradesRunningQuest(
          { base: heldHere.base, started: true },
          heldHere.draft,
        ))
    );

  /**
   * Sends the held save again, exactly as it went. A rate limit or an
   * offline wait calls this on its own when it ends: it goes only if no
   * other write is out or held, the copy is the latest the page has read,
   * and the permission of now allows it. Otherwise the wait ends without
   * sending and the fields open again, so nothing stays locked for a
   * retry that will never come (#7485 review).
   */
  function sendAgain() {
    const again = heldHere ?? save.variables;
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
      // The audience or a cap the save changes has locked since it went,
      // or the quest started on legacy_v1 and the save moves it to task_v2
      // (CodeRabbit on #7485).
      (again !== undefined &&
        locks.eligibility &&
        (eligibilityChanged(again.draft, again.base) ||
          upgradesRunningQuest(
            { base: again.base, started: true },
            again.draft,
          )));
    if (blocked) {
      if (!heldHere && save.isError) save.reset();
      return;
    }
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
    releaseWrite(write.base._id, write);
    save.reset();
    const outcome = tasksOutcome(write, latest);
    if (outcome === "saved") {
      setBase(latest);
      replaceDraft(tasksFromQuest(latest));
      setOpenId(null);
      setAttempted(false);
      setDone({ key: Date.now(), text: tasksSavedWords(latest) });
      setFocusOn("done");
      return;
    }
    setBase(write.base);
    replaceDraft(write.draft);
    if (outcome === "notSaved") {
      // The read shows the save had not landed when it ran, not that it
      // never can: a late one moves the config revision, so a second save
      // built on the old one is refused, never applied twice.
      // A brand picked in an earlier visit may no longer be known, so its
      // default wording is gone: never promise a send Save would stop
      // (#7485 review).
      const needsWork = hasProblems(
        tasksProblems(write.draft, offers, {
          base: write.base,
          ...questStage(write.base, nowMs, capabilities),
          capsLocked: locks.eligibility,
          activeTierIds: activeTierIdsOf(tiersQ.isSuccess ? tiersQ.data : null),
        }),
      );
      if (needsWork) setAttempted(true);
      setChecked(
        needsWork
          ? "Your save was not in the quest just read. Your changes are still here, but some need fixing before Save tasks can send them: open the tasks marked below. If the first save lands meanwhile, the server refuses the second as out of date."
          : "Your save was not in the quest just read. Your changes are still here, and Save tasks sends them. If the first save lands meanwhile, the server refuses the second as out of date.",
      );
      setFocusOn("checked");
    } else {
      setFocusOn("stale");
    }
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
        "The quest could not be read, so the tasks are still the older copy. Reload again in a moment.",
      );
      setFocusOn("checked");
      return;
    }
    // The settings revision must have moved past the copy the save was
    // refused on, or a Save would be refused the same way: the conflict
    // stays. A General save moves only the campaign revision, which a Tasks
    // save does not check (#7485 review).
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
    setBase(quest);
    replaceDraft(tasksFromQuest(quest));
    setOpenId(null);
    setAttempted(false);
    setChecked(null);
    save.reset();
    // The notice and its button go: the task list's heading takes focus.
    document.getElementById(`${idBase}-list`)?.focus();
  }

  const openTask = draft.tasks.find((task) => task.clientId === openId) ?? null;
  const referralTaken = (task: TaskDraft) =>
    draft.tasks.some(
      (other) =>
        other.clientId !== task.clientId &&
        other.task_type === "friend_referral" &&
        other.enabled !== false,
    );

  return (
    <form
      aria-label="Tasks"
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <section className="flex flex-col gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          Tasks
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Which brands and actions earn quest points, and how many. Backup
          brands from the shop catalogue are not changed here.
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
        </div>
        {editable && locks.tasks ? (
          <Notice tone="rule">
            The quest's earning window has closed, so its tasks are locked.
          </Notice>
        ) : null}
        {editable && !locks.tasks && locks.eligibility && !eligibilityStuck ? (
          <Notice tone="rule">
            The quest has started, so who can join and the per-user caps are
            locked. Tasks can still change.
          </Notice>
        ) : null}
        {editable && !locks.tasks && eligibilityStuck && held === null ? (
          <div className="flex flex-col items-start gap-2">
            <p
              id={`${idBase}-eligibility`}
              tabIndex={-1}
              role="alert"
              className="text-ggc-body text-ggc-ink m-0"
            >
              The quest has started, so who can join and the per-user caps are
              locked, and your changes to them cannot be saved. Undo them to
              save your task changes.
            </p>
            <Button
              type="button"
              variant="secondary"
              disabled={locked}
              onClick={undoEligibility}
            >
              Undo the audience and cap changes
            </Button>
          </div>
        ) : null}
      </section>

      <div className="grid gap-3 md:grid-cols-3">
        <FormField
          id={fieldId("audience")}
          as="select"
          label="Audience"
          value={draft.audience}
          disabled={eligibilityOff}
          state={fieldProblem("audience") ? "invalid" : "default"}
          help={fieldProblem("audience") ?? undefined}
          options={[
            { value: "all", label: "All members" },
            { value: "membership_tiers", label: "Membership tiers" },
          ]}
          onChange={(event) =>
            patch({
              audience:
                event.target.value === "membership_tiers"
                  ? "membership_tiers"
                  : "all",
            })
          }
        />
        <FormField
          id={fieldId("maxAwards")}
          label="Max awards per member"
          optional
          inputMode="numeric"
          placeholder="No cap"
          value={draft.maxAwards}
          disabled={eligibilityOff}
          state={fieldProblem("maxAwards") ? "invalid" : "default"}
          help={
            fieldProblem("maxAwards") ??
            `Blank is no cap. Up to ${CAP_MAX_WORDS}.`
          }
          onChange={(event) => patch({ maxAwards: event.target.value })}
        />
        <FormField
          id={fieldId("maxReferrals")}
          label="Max referrals per member"
          optional
          inputMode="numeric"
          placeholder="No cap"
          value={draft.maxReferrals}
          disabled={eligibilityOff}
          state={fieldProblem("maxReferrals") ? "invalid" : "default"}
          help={
            fieldProblem("maxReferrals") ??
            `Blank is no cap. Up to ${CAP_MAX_WORDS}.`
          }
          onChange={(event) => patch({ maxReferrals: event.target.value })}
        />
      </div>

      {draft.audience === "membership_tiers" ? (
        <fieldset className="border-ggc-line rounded-ggc-md m-0 flex flex-col gap-2 border p-3">
          <legend className="text-ggc-body text-ggc-ink px-1 font-bold">
            Membership tiers that can join
          </legend>
          {tiersQ.isError || !tiersQ.data || !tiersQ.isFetchedAfterMount ? (
            <StateBlock
              variant="read"
              what="the membership tiers"
              shape="lines"
              count={2}
              error={tiersQ.isError && !tiersQ.isFetching ? tiersQ.error : null}
              onRetry={() => void tiersQ.refetch()}
            />
          ) : (
            [
              // Only an active tier is offered: the API refuses an inactive
              // one (QUEST_MEMBERSHIP_TIERS_UNAVAILABLE). One already ticked
              // stays visible, so it can be unticked (CodeRabbit on #7485).
              ...tiersQ.data
                .filter(
                  (tier) => tier.isActive || draft.tierIds.includes(tier.id),
                )
                .map((tier) =>
                  tier.isActive
                    ? tier
                    : { ...tier, name: `${tier.name} (switched off)` },
                ),
              // A stored tier the list no longer has stays visible and can be unticked.
              ...draft.tierIds
                .filter((id) => !tiersQ.data.some((tier) => tier.id === id))
                .map((id) => ({ id, name: `Tier ${id} (not in the list)` })),
            ].map((tier) => (
              <label
                key={tier.id}
                className="text-ggc-body text-ggc-ink flex min-h-9 items-center gap-2"
              >
                <input
                  type="checkbox"
                  checked={draft.tierIds.includes(tier.id)}
                  disabled={eligibilityOff}
                  onChange={(event) =>
                    patch({
                      tierIds: event.target.checked
                        ? [...draft.tierIds, tier.id]
                        : draft.tierIds.filter((id) => id !== tier.id),
                    })
                  }
                />
                {tier.name}
              </label>
            ))
          )}
        </fieldset>
      ) : null}

      <section className="flex flex-col gap-3">
        <h3
          id={`${idBase}-list`}
          tabIndex={-1}
          className="text-ggc-body text-ggc-ink m-0 font-bold"
        >
          {draft.tasks.length === 1 ? "1 task" : `${draft.tasks.length} tasks`}
        </h3>
        {fieldProblem("taskCount") ? (
          <p
            id={fieldId("taskCount")}
            tabIndex={-1}
            role="alert"
            className="text-ggc-body text-ggc-danger m-0"
          >
            {fieldProblem("taskCount")}
          </p>
        ) : null}
        {draft.tasks.length === 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No tasks of its own yet. Members see the backup brands until one is
            added.
          </p>
        ) : (
          <SortableList
            label="Tasks, in the order members see them"
            disabled={tasksOff}
            items={draft.tasks.map((task, index) => ({
              ...task,
              id: task.clientId,
              label: `${TASK_TYPE_WORDS[task.task_type ?? "brand_purchase"]}, task ${index + 1}`,
            }))}
            onReorder={(items) =>
              patch({
                tasks: items.map(({ id: _id, label: _label, ...task }) => task),
              })
            }
            renderItem={(item) => {
              const index = draft.tasks.findIndex(
                (task) => task.clientId === item.clientId,
              );
              const problem = attempted ? problems.tasks[index] : null;
              return (
                <TaskRow
                  task={item}
                  number={index + 1}
                  offers={offers}
                  problem={problem ?? null}
                  open={openId === item.clientId}
                  disabled={tasksOff}
                  onEdit={() =>
                    setOpenId(openId === item.clientId ? null : item.clientId)
                  }
                  onRemove={() => removeTask(item.clientId)}
                />
              );
            }}
          />
        )}
        {openTask ? (
          <TaskEditor
            key={`${openTask.clientId}:${draftGen}`}
            id={`${idBase}-task-${openTask.clientId}`}
            task={openTask}
            typed={typed.get(openTask.clientId)}
            onTyped={(text) => {
              const key = openTask.clientId;
              setTyped((current) =>
                new Map(current).set(key, { ...current.get(key), ...text }),
              );
            }}
            number={draft.tasks.indexOf(openTask) + 1}
            offers={offers}
            // Cached rows are never offered while a read is out, on a reopen
            // as well as a new search, nor after that read failed (the
            // cache keeps the older rows then): only the task's own brand
            // shows until a fresh list lands (CodeRabbit on #7485).
            brandOptions={
              offersQ.isFetching || offersQ.isError
                ? []
                : (offersQ.data?.data ?? [])
            }
            brandsLoading={offersQ.isFetching}
            brandsError={offersQ.isError ? offersQ.error : null}
            brandSearch={brandSearch}
            onBrandSearch={setBrandSearch}
            referralTaken={referralTaken(openTask)}
            problem={
              attempted
                ? (problems.tasks[draft.tasks.indexOf(openTask)] ?? null)
                : null
            }
            disabled={tasksOff}
            onChange={(next) => {
              if (next.offer && next.offer !== openTask.offer) {
                pickBrand(next.offer);
              }
              patchTask(openTask.clientId, next);
            }}
            onClose={() => {
              setOpenId(null);
              document.getElementById(`${idBase}-list`)?.focus();
            }}
          />
        ) : null}
        {!tasksOff ? (
          <div>
            <Button type="button" variant="secondary" onClick={addTask}>
              Add task
            </Button>
          </div>
        ) : null}
      </section>

      {heldHere && heldNoticeShown(save.error) ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-ggc-body text-ggc-ink m-0">
            Your last task save got no clear answer, so it may have gone
            through. The tasks show what was sent. Check before changing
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
                {checking ? "Checking…" : "Check if the tasks were saved"}
              </Button>
            )}
            {maySendAgain ? (
              <Button
                type="button"
                variant="secondary"
                disabled={checking || writing}
                onClick={sendAgain}
              >
                Send the tasks again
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
            Someone else saved this quest's tasks while you were editing, and
            what is stored now is not your change.
          </p>
          <Button type="button" variant="secondary" onClick={startFromLatest}>
            Start again from the latest
          </Button>
        </div>
      ) : null}

      <ErrorLine
        error={save.error}
        op="write"
        about="Could not save the tasks."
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
            type="submit"
            variant="primary"
            disabled={
              locks.tasks ||
              locked ||
              stale ||
              onRefusedCopy ||
              refusedDraft ||
              !changed ||
              eligibilityStuck
            }
          >
            {save.isPending ? "Saving…" : "Save tasks"}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function TaskRow({
  task,
  number,
  offers,
  problem,
  open,
  disabled,
  onEdit,
  onRemove,
}: {
  task: TaskDraft;
  number: number;
  offers: ReadonlyMap<string, OfferLike>;
  problem: string | null;
  open: boolean;
  disabled: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const type = TASK_TYPE_WORDS[task.task_type ?? "brand_purchase"];
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-ggc-body text-ggc-ink min-w-[140px]">{type}</span>
        <span className="text-ggc-body text-ggc-ink min-w-[120px] font-bold">
          {brandWords(task, offers)}
        </span>
        <span className="text-ggc-body text-ggc-ink tabular-nums">
          {Number.isFinite(Number(task.points))
            ? `${Number(task.points).toLocaleString("en-US")} points`
            : "No points yet"}
        </span>
        <span className="text-ggc-body text-ggc-ink-muted min-w-0 flex-1 truncate">
          {customerWords(task, offers)}
        </span>
        {task.enabled === false ? <StatusPill status="Inactive" /> : null}
        {!disabled ? (
          <span className="flex gap-1">
            <Button
              type="button"
              variant="secondary"
              aria-expanded={open}
              aria-label={`${open ? "Close" : "Edit"} task ${number}, ${type}`}
              onClick={onEdit}
            >
              {open ? "Close" : "Edit"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              aria-label={`Remove task ${number}, ${type}`}
              onClick={onRemove}
            >
              Remove
            </Button>
          </span>
        ) : null}
      </div>
      {problem ? (
        <p className="text-ggc-caption text-ggc-danger m-0">{problem}</p>
      ) : null}
    </div>
  );
}

type TypedText = { points?: string; spend?: string };

function TaskEditor({
  id,
  task,
  typed,
  onTyped,
  number,
  offers,
  brandOptions,
  brandsLoading,
  brandsError,
  brandSearch,
  onBrandSearch,
  referralTaken,
  problem,
  disabled,
  onChange,
  onClose,
}: {
  id: string;
  task: TaskDraft;
  typed: TypedText | undefined;
  onTyped: (text: TypedText) => void;
  number: number;
  offers: ReadonlyMap<string, OfferLike>;
  brandOptions: readonly { _id: string }[];
  brandsLoading: boolean;
  brandsError: unknown;
  brandSearch: string;
  onBrandSearch: (text: string) => void;
  referralTaken: boolean;
  problem: string | null;
  disabled: boolean;
  onChange: (next: TaskDraft) => void;
  onClose: () => void;
}) {
  const [pointsText, setPointsText] = useState(
    () =>
      typed?.points ??
      (Number.isFinite(Number(task.points)) ? String(task.points) : ""),
  );
  const [spendText, setSpendText] = useState(
    () => typed?.spend ?? bahtText(task.target_thb_minor),
  );
  const type = task.task_type ?? "brand_purchase";
  const set = (next: Partial<TaskDraft>) => onChange({ ...task, ...next });

  const brandIds = brandOptions.map((offer) => offer._id);
  if (task.offer && !brandIds.includes(task.offer))
    brandIds.unshift(task.offer);

  return (
    <section
      id={id}
      tabIndex={-1}
      aria-label={`Task ${number}`}
      className="border-ggc-line rounded-ggc-lg flex flex-col gap-3 border p-4"
    >
      <h4 className="text-ggc-body text-ggc-ink m-0 font-bold">{`Task ${number}`}</h4>
      {problem ? (
        <p className="text-ggc-body text-ggc-danger m-0">{problem}</p>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        <FormField
          as="select"
          label="Task type"
          value={type}
          disabled={disabled}
          options={taskTypeChoices(type).map((value: QuestTaskType) => ({
            value,
            label:
              value === "friend_referral" && referralTaken
                ? `${TASK_TYPE_WORDS[value]} (one per quest)`
                : TASK_TYPE_WORDS[value],
            disabled: value === "friend_referral" && referralTaken,
          }))}
          onChange={(event) => {
            const next = changeTaskType(
              task,
              event.target.value as QuestTaskType,
            );
            // A new type brings its own spend target: the box shows it.
            setSpendText(bahtText(next.target_thb_minor));
            onTyped({ spend: bahtText(next.target_thb_minor) });
            onChange(next);
          }}
        />
        <FormField
          label="Points"
          inputMode="numeric"
          value={pointsText}
          disabled={disabled}
          help="2 to 10,000 quest points."
          onChange={(event) => {
            // The box keeps what was typed; only a whole number becomes
            // points, so "2.5" reads as a problem, never as 2 (#7485 review).
            setPointsText(event.target.value);
            onTyped({ points: event.target.value });
            const text = event.target.value.trim();
            set({ points: /^\d+$/.test(text) ? Number(text) : Number.NaN });
          }}
        />
      </div>

      {type === "brand_purchase" ? (
        <div className="grid gap-3 md:grid-cols-2">
          <FormField
            label="Find a brand"
            optional
            disabled={disabled}
            help={
              brandsError
                ? brandsErrorWords(brandsError)
                : brandsLoading
                  ? "Searching…"
                  : "Narrows the brand list below."
            }
            value={brandSearch}
            onChange={(event) => onBrandSearch(event.target.value)}
          />
          <FormField
            as="select"
            label="Brand"
            value={task.offer ?? ""}
            disabled={disabled}
            options={[
              { value: "", label: "Choose a brand" },
              ...brandIds.map((offerId) => ({
                value: offerId,
                label: getOfferDisplayName(
                  offers.get(offerId),
                  "Brand not in the list",
                ),
              })),
            ]}
            onChange={(event) => set({ offer: event.target.value })}
          />
        </div>
      ) : null}

      {type === "friend_referral" ? (
        <FormField
          as="select"
          label="Counts when"
          value={task.completion_rule ?? "account_created"}
          disabled={disabled}
          options={[
            { value: "account_created", label: "The friend signs up" },
            {
              value: "first_earning_conversion",
              label: "The friend signs up and earns cashback (split in half)",
            },
          ]}
          onChange={(event) =>
            set({
              completion_rule:
                event.target.value === "first_earning_conversion"
                  ? "first_earning_conversion"
                  : "account_created",
            })
          }
        />
      ) : null}

      {type === "spend_target" ? (
        <FormField
          label="Spend target (THB)"
          inputMode="decimal"
          value={spendText}
          disabled={disabled}
          help="Any shop through GoGoCash. Up to 2 decimals."
          onChange={(event) => {
            setSpendText(event.target.value);
            onTyped({ spend: event.target.value });
            set({ target_thb_minor: satangOf(event.target.value) });
          }}
        />
      ) : null}

      {type === "partner_action" ? (
        <div className="grid gap-3 md:grid-cols-2">
          <FormField
            label="Partner key"
            mono
            value={task.partner_key ?? ""}
            disabled={disabled}
            help="Lowercase letters, digits, - or _."
            onChange={(event) => set({ partner_key: event.target.value })}
          />
          <FormField
            label="Action key"
            mono
            value={task.action_key ?? ""}
            disabled={disabled}
            help="Lowercase letters, digits, - or _."
            onChange={(event) => set({ action_key: event.target.value })}
          />
        </div>
      ) : null}

      <BilingualFields
        label="What members see"
        languages={[{ code: "th" }, { code: "en" }]}
        value={{ th: task.wording_th ?? "", en: task.wording_en ?? "" }}
        maxCharacters={WORDING_MAX}
        disabled={disabled}
        hint={
          type === "brand_purchase"
            ? "Blank uses the brand's default line."
            : "Required in at least one language."
        }
        onChange={(next) =>
          set({ wording_th: next.th ?? "", wording_en: next.en ?? "" })
        }
      />

      <label className="text-ggc-body text-ggc-ink flex min-h-9 items-center gap-2">
        <input
          type="checkbox"
          checked={task.enabled !== false}
          disabled={disabled}
          onChange={(event) => set({ enabled: event.target.checked })}
        />
        Shown to members and earning points
      </label>

      <div>
        <Button type="button" variant="secondary" onClick={onClose}>
          Done
        </Button>
      </div>
    </section>
  );
}
