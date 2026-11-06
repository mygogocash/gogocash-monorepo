"use client";

/**
 * Give a list of rewards on page 4 (#4373 slices 2a and 2b), drawn while the
 * server reports `reward_list` on, or while this browser keeps a list: one
 * card per member, one tick, and `POST /admin/rewards/give` (#3504 S1 and
 * S2), each reward paying on its own. While the server reports
 * `reward_schedule` on, a card can pay later: its date and time are typed in
 * the viewer's zone and sent as `pay_at` text; both empty pays now and sends
 * none.
 *
 * Money guards:
 * - Review pins each card; Give sends only the pinned cards, and the saved
 *   list it sends is the one this page showed (`rewardListFingerprint`).
 * - One request per press: a ref set inside the click, plus the browser-wide
 *   lock the single give uses.
 * - Each reward's key is saved with it (`@/lib/rewardListCommand`) before the
 *   request leaves and kept until the server proves that reward's outcome; a
 *   refusal of the whole list keeps every key.
 * - Done shows only after a proven answer and the re-read of Given rewards.
 * - Pay now instead (#5421): a later reward sent with no clear answer, whose
 *   paid time is more than 5 minutes past by this browser's clock, or whose
 *   paid time the server refused as past (#5532: a clock behind the
 *   server's no longer hides it after that refusal), gets a button that
 *   sends that reward alone, under its same key and with no `pay_at`, one
 *   request per press (the same ref and lock as Give).
 * - A reward sent again that is not done may have paid: no Remove, and Clear
 *   keeps it while it clears the rest (the #5410 review, LOW-2; #5421 review
 *   round 1, L4).
 * - While the server does not report `reward_schedule` on, a saved reward
 *   that would send its `pay_at` is held back: Give sends the others, so it
 *   never stops this browser giving rewards (#5421 review round 1, L4). The
 *   words say whether the server switched it off or this page cannot tell
 *   (round 2, L1).
 * - The tick confirms the rewards Give sends: it clears whenever they
 *   change, a switch read that holds or releases one included (round 2, L2).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ADMIN_V2_REWARD_LIST_MAX_ROWS } from "@gogocash/contracts";
import type { AdminV2MemberLookupHit } from "@gogocash/contracts";

import { useNowMs } from "@/components/flash-sale/useNowMs";
import { getRewardHistory } from "@/lib/api/adminModulesApi";
import { giveRewardList } from "@/lib/api/adminV2RewardsApi";
import { FEATURE_STATUS_QUERY_KEY } from "@/lib/api/featureStatusApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  canPayRewardListRowNow,
  closeRewardList,
  createRewardListRowId,
  isRewardListRowDone,
  isRewardListRowHeld,
  isRewardListRowKeptEarlier,
  isRewardListRowUnresolved,
  payRewardListRowNow,
  readRewardListCommand,
  removeRewardListRow,
  rewardListFingerprint,
  rewardListPastRowId,
  rewardListRefusalOf,
  sendRewardList,
  type RewardListChange,
  type RewardListCommand,
  type RewardListIntent,
  type RewardListRow,
} from "@/lib/rewardListCommand";
import { viewerTimeZone } from "@/lib/rewardPayAt";

import Button from "../ui/Button";
import FormField from "../ui/FormField";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import MemberLookupField from "../ui/MemberLookupField";
import Notice from "../ui/Notice";
import TickConfirm from "../ui/TickConfirm";
import {
  LIST_FULL,
  LIST_HELD,
  LIST_HELD_UNKNOWN,
  LIST_OFF_UNRESOLVED_WORDS,
  LIST_OFF_WORDS,
  LIST_PENDING,
  LIST_PENDING_HELD,
  LIST_REASON_MAX,
  PAID_DATE_HELP,
  PAID_TIME_HELP,
  firstPaidRecordId,
  listChip,
  listClearedWords,
  listDoneWords,
  listGiveLabel,
  listHint,
  listPayAt,
  listPayoutLine,
  listRefusedWords,
  listRowProblem,
  listSummaryWords,
  listTickText,
  listUnsureWords,
  paidDateText,
  payNowRefusedWords,
  payNowUnsureWords,
  rowOutcomeWords,
  takenWords,
  type ScheduleSwitch,
} from "./rewardListModel";
import {
  AMOUNT_RULE,
  COMPENSATION_RULE,
  REFERENCE_MAX,
  REWARD_CURRENCIES,
  REWARD_KIND_OPTIONS,
  TYPE_HINT,
  amountProblem,
  duplicateWords,
  earlierSameReference,
  memberIdNote,
  readyMember,
  typedMoneyText,
  type MemberCheck,
  type RewardCurrency,
  type RewardKindChoice,
} from "./rewardsModel";

const MEMBER_HINT =
  "The 24-character member ID from their profile. It is checked when you stop typing.";
const ANOTHER_ADMIN_LIST =
  "Another admin has a saved reward list in this browser. Reconcile it under that account first.";
/** `GET /admin/rewards` takes at most 100 characters of search (`q`). */
const SEARCH_MAX = 100;
const SEARCH_PAUSE_MS = 300;

function subscribeToClientReady(): () => void {
  return () => undefined;
}

function clientReadySnapshot(): boolean {
  return true;
}

function serverReadySnapshot(): boolean {
  return false;
}

function useDebouncedText(value: string, delayMs: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/**
 * A card's Paid date: Now, or the later time in the viewer's zone with
 * Scheduled. A later reward the server paid (at once, or by Pay now instead)
 * was paid now (the 2b-1 review, INFO-2), and one marked Pay now instead is
 * sent to pay now (#5421 review round 1, L3). One kept earlier keeps its
 * time with no pill: the earlier send holds it, paid or still waiting.
 */
function paidItem(card: Card): KeyValueItem {
  if (card.saved !== null && isRewardListRowKeptEarlier(card.saved)) {
    return { label: "Paid date", value: paidDateText(card.intent) };
  }
  return card.intent.pay_at === null ||
    card.saved?.answer?.outcome === "paid" ||
    card.saved?.payNow === true
    ? { label: "Paid date", pill: "Now" }
    : {
        label: "Paid date",
        value: paidDateText(card.intent),
        pill: "Scheduled",
      };
}

/** A card as the list command reads it: a draft is a row never sent. */
function rowOf(card: Card): RewardListRow {
  return (
    card.saved ?? {
      id: card.id,
      intent: card.intent,
      key: null,
      sent: false,
      payNow: false,
      answer: null,
    }
  );
}

type SavedList = {
  sessionKey: string;
  command: RewardListCommand | null;
  error: string | null;
};

/** The list this browser kept for this admin; another admin's is never drawn. */
function restoreList(
  sessionKey: string,
  ownerId: string,
  ready: boolean,
): SavedList {
  if (!ready || !ownerId || typeof window === "undefined") {
    return { sessionKey, command: null, error: null };
  }
  try {
    const command = readRewardListCommand(window.localStorage);
    if (command && command.ownerId !== ownerId) {
      return { sessionKey, command: null, error: ANOTHER_ADMIN_LIST };
    }
    return { sessionKey, command, error: null };
  } catch (error) {
    return {
      sessionKey,
      command: null,
      error: getApiErrorMessage(error, "Could not restore the saved list"),
    };
  }
}

/** A card in Ready to give: a reward not sent yet, or one the list saved. */
type Card = {
  id: string;
  intent: RewardListIntent;
  saved: RewardListRow | null;
};

type Props = {
  ownerId: string;
  /** The signed-in admin's name, or "" (never the email). */
  adminName: string;
  /** `reward_list` is reported on; off, a kept list can still be sent or cleared. */
  listOn: boolean;
  /**
   * `reward_schedule` as reported: "on", a card can pay later; "off" or
   * "unknown" (loading, failed, or not named), a later reward is held back.
   */
  schedule: ScheduleSwitch;
  /** Reads Given rewards and the totals again; resolves once they are read. */
  onGiven: (recordId: string | null) => Promise<void>;
  /** The kept list closed: the page reads again what this browser holds. */
  onClosed: () => void;
};

export default function GiveList({
  ownerId,
  adminName,
  listOn,
  schedule,
  onGiven,
  onClosed,
}: Props) {
  const clientReady = useSyncExternalStore(
    subscribeToClientReady,
    clientReadySnapshot,
    serverReadySnapshot,
  );
  const sessionKey = `${clientReady}:${ownerId}`;
  const [saved, setSaved] = useState<SavedList>(() =>
    restoreList(sessionKey, ownerId, clientReady),
  );
  if (saved.sessionKey !== sessionKey) {
    setSaved(restoreList(sessionKey, ownerId, clientReady));
  }
  const [drafts, setDrafts] = useState<readonly Card[]>([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [memberText, setMemberText] = useState("");
  const [check, setCheck] = useState<MemberCheck | null>(null);
  const [kind, setKind] = useState<RewardKindChoice>("");
  const [reference, setReference] = useState("");
  const [currency, setCurrency] = useState<RewardCurrency>("THB");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [paidDate, setPaidDate] = useState("");
  const [paidTime, setPaidTime] = useState("");
  const [added, setAdded] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [alertWords, setAlertWords] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [doneShown, setDoneShown] = useState(0);
  // One request per press: set inside the click handler, before any render.
  const giving = useRef(false);
  const formHeadingRef = useRef<HTMLHeadingElement>(null);
  const readyHeadingRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);

  const queryClient = useQueryClient();
  const command = saved.command;
  const shown = rewardListFingerprint(command);
  const rows = command?.rows ?? [];
  const allDone = rows.length > 0 && rows.every(isRewardListRowDone);
  // A list whose every reward is done gives way to the next (sendRewardList).
  const savedCards: Card[] = allDone
    ? []
    : rows.map((row) => ({ id: row.id, intent: row.intent, saved: row }));
  const cards = [...savedCards, ...drafts];
  // #5421 review round 1, L4: while the server does not report paying later
  // on, a reward that would send its pay_at is held back, so Give sends the
  // others and a reward that may have paid never stops this browser. Round
  // 2, L1: a read still loading or failed holds it too.
  const scheduleOn = schedule === "on";
  const scheduleOff = !scheduleOn;
  const isHeld = (card: Card) => isRewardListRowHeld(rowOf(card), scheduleOff);
  const sendable = cards.filter(
    (card) => !isRewardListRowDone(rowOf(card)) && !isHeld(card),
  );
  const anyHeld = cards.some(isHeld);
  const unresolved = rows.some(isRewardListRowUnresolved);
  // Give sends again a reward that may have paid only when it is not held.
  const unresolvedSendable = rows.some(
    (row) =>
      isRewardListRowUnresolved(row) && !isRewardListRowHeld(row, scheduleOff),
  );
  const member = readyMember(check, memberText);
  const memberId = member ? member.userId.toLowerCase() : "";
  const memberName = member ? member.name.displayName || memberId : "";
  const note = memberIdNote(check, memberText);
  const taken =
    memberId !== "" && cards.some((card) => card.intent.user === memberId);
  const full = cards.length >= ADMIN_V2_REWARD_LIST_MAX_ROWS;
  const problem = listRowProblem({ kind, reference, currency, amount, reason });
  // The browser's clock, re-read every 30 s and at each refused Give, so a
  // card the refusal words name always shows its Pay now instead (#5421).
  const tickMs = useNowMs(30_000);
  const [refusedAtMs, setRefusedAtMs] = useState(0);
  const nowMs = Math.max(tickMs, refusedAtMs);
  // #5532: each saved reward whose own paid time the server refused as past.
  // Its Pay now instead shows whatever this browser's clock says, so a clock
  // behind the server's cannot keep every Give refused until it catches up.
  const [pastIds, setPastIds] = useState<ReadonlySet<string>>(() => new Set());
  // While reward_schedule is on: both empty pays now and sends no pay_at; a
  // later time is read in the viewer's zone, and the clock only advises.
  const paid = scheduleOn
    ? listPayAt({
        date: paidDate,
        time: paidTime,
        timeZone: viewerTimeZone(),
        nowMs,
      })
    : { payAt: null, problem: null };
  const referenceText = reference.trim();
  const settledReference = useDebouncedText(referenceText, SEARCH_PAUSE_MS);
  const earlierQ = useQuery({
    queryKey: [
      "admin",
      "rewards",
      "same-reference",
      memberId,
      settledReference,
    ],
    queryFn: () =>
      getRewardHistory({
        user: memberId,
        q: settledReference.slice(0, SEARCH_MAX),
        limit: 100,
      }),
    enabled: memberId !== "" && settledReference !== "",
    refetchOnMount: "always",
  });
  const earlier =
    member && earlierQ.data && settledReference === referenceText
      ? earlierSameReference(earlierQ.data.data, referenceText)
      : null;
  const warning =
    member && earlier
      ? duplicateWords(
          earlier,
          referenceText,
          earlier.username?.trim() || memberName,
        )
      : null;
  const canReview =
    listOn &&
    !busy &&
    saved.error === null &&
    member !== null &&
    !taken &&
    !full &&
    problem === null &&
    paid.problem === null;
  const amountWords = amount.trim() ? amountProblem(amount, currency) : null;
  const givenBy = adminName ? `${adminName} (you)` : "You";

  // Each outcome takes focus, so it is read out and focus never drops to the page.
  useEffect(() => {
    if (added) readyHeadingRef.current?.focus();
  }, [added]);
  useEffect(() => {
    if (doneShown) doneRef.current?.focus();
  }, [doneShown]);
  useEffect(() => {
    if (summary) summaryRef.current?.focus();
  }, [summary]);
  useEffect(() => {
    if (alertWords) alertRef.current?.focus();
  }, [alertWords]);

  function onMemberChange(found: AdminV2MemberLookupHit | null) {
    setCheck(
      found ? { text: memberText.trim().toLowerCase(), member: found } : null,
    );
  }

  function onReview() {
    if (!canReview || member === null) return;
    if (kind !== "giveaway" && kind !== "prize") return;
    let id: string;
    try {
      id = createRewardListRowId();
    } catch (error) {
      setAlertWords(getApiErrorMessage(error, "Could not add the reward."));
      return;
    }
    const intent: RewardListIntent = {
      user: memberId,
      reward_kind: kind,
      reason: reason.trim(),
      reference: referenceText,
      amount: amount.trim(),
      currency,
      pay_at: paid.payAt,
    };
    setDrafts((list) => [...list, { id, intent, saved: null }]);
    setNames((known) => new Map(known).set(id, memberName));
    // As drawn: the member ID clears and the other settings stay.
    setMemberText("");
    setAlertWords(null);
    setSummary(null);
    setAdded((count) => count + 1);
  }

  function onClearForm() {
    setMemberText("");
    setKind("");
    setReference("");
    setCurrency("THB");
    setAmount("");
    setReason("");
    setPaidDate("");
    setPaidTime("");
  }

  function finish() {
    giving.current = false;
    setBusy(false);
    setAttempt((count) => count + 1);
  }

  function afterChange(change: RewardListChange) {
    if (change.kind === "blocked") {
      setAlertWords(change.words);
      setSaved(restoreList(sessionKey, ownerId, true));
      return;
    }
    setSaved({ sessionKey, command: change.command, error: null });
  }

  async function onRemove(card: Card) {
    if (giving.current) return;
    if (card.saved === null) {
      setDrafts((list) => list.filter((draft) => draft.id !== card.id));
      return;
    }
    giving.current = true;
    setBusy(true);
    setAlertWords(null);
    try {
      const change = await removeRewardListRow({
        storage: window.localStorage,
        ownerId,
        shown,
        rowId: card.id,
      });
      afterChange(change);
      // The last reward removed closes the list: the page reads again what
      // this browser holds, so the single Give can come back.
      if (change.kind === "saved" && change.command === null) onClosed();
    } catch (error) {
      setAlertWords(getApiErrorMessage(error, "Could not remove the reward."));
    } finally {
      finish();
    }
  }

  async function onClearList() {
    if (giving.current) return;
    setDrafts([]);
    setAlertWords(null);
    setSummary(null);
    if (command === null) {
      formHeadingRef.current?.focus();
      return;
    }
    giving.current = true;
    setBusy(true);
    try {
      const change = await closeRewardList({
        storage: window.localStorage,
        ownerId,
        shown,
      });
      afterChange(change);
      formHeadingRef.current?.focus();
      if (change.kind !== "saved") return;
      // A reward that may have paid stays with its key; the rest are cleared
      // (#5421 review round 1, L4), and the summary, focused, says so.
      if (change.command !== null) {
        setSummary(listClearedWords(change.command.rows.length));
        return;
      }
      // A closed list hands the give back to the page (the 2a money review,
      // LOW-3): with the list switch off, the single Give returns at once.
      onClosed();
    } catch (error) {
      setAlertWords(getApiErrorMessage(error, "Could not clear the list."));
    } finally {
      finish();
    }
  }

  /**
   * A proven answer: Given rewards and the totals are read again before the
   * page says so; a failed read never turns a proven answer into a refusal.
   * Drafts are dropped only when this send carried them.
   */
  async function afterAnswer(
    command: RewardListCommand,
    recordId: string | null,
    sentDrafts: boolean,
  ) {
    await onGiven(recordId).catch(() => undefined);
    setSaved({ sessionKey, command, error: null });
    if (sentDrafts) setDrafts([]);
    if (command.rows.every(isRewardListRowDone)) {
      setDoneShown((count) => count + 1);
    } else {
      setSummary(listSummaryWords(command.rows, schedule));
    }
  }

  /** The member a card names: the name looked up for it, else its member ID. */
  function nameOf(row: RewardListRow): string {
    return names.get(row.id) ?? row.intent.user;
  }

  /**
   * A switch refused the send: the switches are read again, so the page
   * holds back what the server refuses (#5421 review round 1, L4).
   */
  function rereadSwitches(error: unknown) {
    const { code } = rewardListRefusalOf(error);
    if (
      code === "REWARD_SCHEDULE_DISABLED" ||
      code === "REWARD_BATCH_DISABLED"
    ) {
      void queryClient.invalidateQueries({
        queryKey: FEATURE_STATUS_QUERY_KEY,
      });
    }
  }

  /** `pressedAtMs`: the browser's clock when Give was pressed. */
  async function send(pinned: readonly Card[], pressedAtMs: number) {
    try {
      const result = await sendRewardList({
        storage: window.localStorage,
        ownerId,
        shown,
        drafts: pinned.map((card) => ({ id: card.id, intent: card.intent })),
        request: (giveRows) => giveRewardList(giveRows, ownerId),
        scheduleOff,
      });
      if (result.kind === "blocked") {
        setAlertWords(result.words);
        setSaved(restoreList(sessionKey, ownerId, true));
        return;
      }
      if (result.kind === "answered") {
        await afterAnswer(
          result.command,
          firstPaidRecordId(result.command.rows),
          true,
        );
        return;
      }
      setSaved({ sessionKey, command: result.command, error: null });
      setDrafts([]);
      const words = getApiErrorMessage(
        result.error,
        "Could not give the list.",
      );
      if (result.kind === "unsure") {
        setAlertWords(listUnsureWords(words));
        return;
      }
      rereadSwitches(result.error);
      // The 2b-1 review, LOW-3: each saved reward Pay now instead can send
      // is named, and its button shows. #5421 review round 1, L2: the
      // server's "Row N" is named as the member it counts, and any other
      // refusal keeps its own way forward.
      setRefusedAtMs(pressedAtMs);
      // #5532: a refusal of a row's own paid time proves it past.
      const pastId = rewardListPastRowId(result.error, result.sent);
      if (pastId !== null) {
        setPastIds((known) => new Set(known).add(pastId));
      }
      const serverPast = (row: RewardListRow) =>
        row.id === pastId || pastIds.has(row.id);
      const byId = new Map(result.command.rows.map((row) => [row.id, row]));
      const named = (row: RewardListRow) => ({ id: row.id, name: nameOf(row) });
      setAlertWords(
        listRefusedWords(words, {
          ...rewardListRefusalOf(result.error),
          sent: result.sent.map((id) => {
            const row = byId.get(id);
            return row ? named(row) : { id, name: id };
          }),
          stuck: result.command.rows
            .filter((row) =>
              canPayRewardListRowNow(row, pressedAtMs, serverPast(row)),
            )
            .map(named),
          removable: result.command.rows.some(
            (row) =>
              !isRewardListRowDone(row) && !isRewardListRowUnresolved(row),
          ),
          unsure: result.command.rows
            .filter(isRewardListRowUnresolved)
            .map(named),
        }),
      );
    } catch (error) {
      // The browser-wide lock itself failed, before anything was saved or sent.
      setAlertWords(getApiErrorMessage(error, "Could not give the list."));
    } finally {
      finish();
    }
  }

  function give(pressedAtMs: number) {
    if (giving.current || sendable.length === 0) return;
    giving.current = true;
    setBusy(true);
    setAlertWords(null);
    setSummary(null);
    void send(drafts, pressedAtMs);
  }

  /** Pay now instead for one saved reward: that reward alone, no pay_at. */
  async function sendPayNow(row: RewardListRow, pressedAtMs: number) {
    try {
      const result = await payRewardListRowNow({
        storage: window.localStorage,
        ownerId,
        shown,
        rowId: row.id,
        nowMs: pressedAtMs,
        serverPast: pastIds.has(row.id),
        request: (giveRows) => giveRewardList(giveRows, ownerId),
      });
      if (result.kind === "blocked") {
        setAlertWords(result.words);
        setSaved(restoreList(sessionKey, ownerId, true));
        return;
      }
      if (result.kind === "answered") {
        // Drafts not sent yet stay: Pay now sends only this reward.
        await afterAnswer(
          result.command,
          firstPaidRecordId(
            result.command.rows.filter((item) => item.id === row.id),
          ),
          false,
        );
        return;
      }
      setSaved({ sessionKey, command: result.command, error: null });
      if (result.kind === "refused") rereadSwitches(result.error);
      const words = getApiErrorMessage(
        result.error,
        "Could not pay the reward now.",
      );
      setAlertWords(
        result.kind === "refused"
          ? payNowRefusedWords(words)
          : payNowUnsureWords(words),
      );
    } catch (error) {
      // The browser-wide lock itself failed, before anything was saved or sent.
      setAlertWords(getApiErrorMessage(error, "Could not pay the reward now."));
    } finally {
      finish();
    }
  }

  // One request per press: the same ref as Give, set inside the click.
  function payNow(row: RewardListRow, pressedAtMs: number) {
    if (giving.current) return;
    giving.current = true;
    setBusy(true);
    setAlertWords(null);
    setSummary(null);
    void sendPayNow(row, pressedAtMs);
  }

  return (
    <div className="flex flex-col gap-4">
      {allDone ? (
        <div className="flex flex-col items-start gap-3">
          <Notice ref={doneRef} tabIndex={-1} tone="confirmation">
            {listDoneWords(rows, adminName)}
          </Notice>
          <Button
            variant="secondary"
            onClick={() => void onClearList()}
            disabled={busy}
          >
            Start a new list
          </Button>
        </div>
      ) : null}
      {summary ? (
        <Notice ref={summaryRef} tabIndex={-1} tone="rule">
          {summary}
        </Notice>
      ) : null}
      {saved.error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {saved.error}
        </p>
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
      <section
        aria-labelledby="reward-list-form-heading"
        className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-col gap-4 border px-5 py-5"
      >
        <div className="flex flex-col gap-0.5">
          <h3
            id="reward-list-form-heading"
            ref={formHeadingRef}
            tabIndex={-1}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Member and reward
          </h3>
          <p className="text-ggc-body text-ggc-ink-muted m-0">{TYPE_HINT}</p>
        </div>
        {listOn ? null : (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {unresolved ? LIST_OFF_UNRESOLVED_WORDS : LIST_OFF_WORDS}
          </p>
        )}
        <MemberLookupField
          label="Member ID"
          value={memberText}
          onValueChange={setMemberText}
          onMemberChange={onMemberChange}
          hint={MEMBER_HINT}
          frozenNote="Can't receive rewards."
          disabled={busy}
        />
        {note ? (
          <p className="text-ggc-body text-ggc-danger m-0">{note}</p>
        ) : null}
        {taken ? (
          <p className="text-ggc-body text-ggc-danger m-0">
            {takenWords(memberName)}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <FormField
            as="select"
            className="min-w-[140px] flex-[1_1_160px]"
            label="Type"
            value={kind}
            options={REWARD_KIND_OPTIONS}
            onChange={(event) =>
              setKind(event.target.value as RewardKindChoice)
            }
          />
          <FormField
            className="min-w-[220px] flex-[2_1_280px]"
            label="Reference"
            optional
            autoComplete="off"
            placeholder="Campaign, quest or ticket"
            maxLength={REFERENCE_MAX}
            value={reference}
            onChange={(event) => setReference(event.target.value)}
          />
        </div>
        {kind === "compensation" ? (
          <Notice tone="rule">{COMPENSATION_RULE}</Notice>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <FormField
            as="select"
            className="min-w-[140px] flex-[1_1_160px]"
            label="Currency"
            value={currency}
            options={REWARD_CURRENCIES.map((code) => ({
              value: code,
              label: code,
            }))}
            onChange={(event) =>
              setCurrency(event.target.value === "USD" ? "USD" : "THB")
            }
          />
          <FormField
            className="min-w-[220px] flex-[1.4_1_240px]"
            label="Amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={amount}
            state={amountWords ? "invalid" : "default"}
            help={amountWords ?? AMOUNT_RULE}
            live={amountWords !== null}
            onChange={(event) => setAmount(event.target.value)}
          />
          {scheduleOn ? (
            <>
              <FormField
                className="min-w-[140px] flex-[1_1_160px]"
                label="Paid date"
                type="date"
                value={paidDate}
                help={PAID_DATE_HELP}
                onChange={(event) => setPaidDate(event.target.value)}
              />
              <FormField
                className="min-w-[140px] flex-[1_1_160px]"
                label="Paid time"
                type="time"
                value={paidTime}
                state={paid.problem ? "invalid" : "default"}
                help={paid.problem ?? PAID_TIME_HELP}
                live={paid.problem !== null}
                onChange={(event) => setPaidTime(event.target.value)}
              />
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-3">
          <FormField
            className="min-w-[220px] flex-[2_1_280px]"
            label="Reason"
            autoComplete="off"
            placeholder="Why this member gets it"
            maxLength={LIST_REASON_MAX}
            value={reason}
            help={`Saved with the reward. Up to ${LIST_REASON_MAX} characters.`}
            onChange={(event) => setReason(event.target.value)}
          />
          <FormField
            className="max-w-[280px]"
            label="Given by"
            readOnly
            value={givenBy}
            help="The signed-in admin."
          />
        </div>
        {warning ? <Notice tone="rule">{warning}</Notice> : null}
        {earlierQ.isError ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {`Could not check earlier rewards with this reference. ${getApiErrorMessage(earlierQ.error)}`}
          </p>
        ) : null}
        {full ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">{LIST_FULL}</p>
        ) : null}
        {canReview && cards.length > 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {listHint(memberName)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="secondary" onClick={onClearForm} disabled={busy}>
            Clear
          </Button>
          <Button variant="primary" onClick={onReview} disabled={!canReview}>
            Review reward
          </Button>
        </div>
      </section>
      {cards.length > 0 ? (
        <section
          aria-labelledby="reward-list-ready-heading"
          className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-col gap-4 border px-5 py-5"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h3
              id="reward-list-ready-heading"
              ref={readyHeadingRef}
              tabIndex={-1}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Ready to give
            </h3>
            <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
              {listChip(cards.map((card) => card.intent))}
            </span>
          </div>
          {unresolved ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {unresolvedSendable ? LIST_PENDING : LIST_PENDING_HELD}
            </p>
          ) : null}
          {anyHeld ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {schedule === "off" ? LIST_HELD : LIST_HELD_UNKNOWN}
            </p>
          ) : null}
          {cards.map((card) => {
            const name = names.get(card.id) ?? null;
            // A draft has no answer; a held one says why it is not sent.
            const words = rowOutcomeWords(
              rowOf(card),
              nowMs,
              schedule,
              pastIds.has(card.id),
            );
            const removable =
              card.saved === null ||
              (!isRewardListRowDone(card.saved) &&
                !isRewardListRowUnresolved(card.saved));
            // #5421: only a saved row Pay now instead may send at this clock,
            // or one whose paid time the server refused as past (#5532).
            const payable =
              card.saved !== null &&
              canPayRewardListRowNow(card.saved, nowMs, pastIds.has(card.id))
                ? card.saved
                : null;
            return (
              <div key={card.id} className="flex flex-col items-start gap-3">
                <KeyValueList
                  labelWidth={140}
                  parts={[
                    {
                      items: [
                        { label: "Member", value: name ?? card.intent.user },
                        {
                          label: "Member ID",
                          value: card.intent.user,
                          mono: true,
                          copy: {
                            text: card.intent.user,
                            label: "Copy member ID",
                          },
                        },
                        { label: "Payout", value: listPayoutLine(card.intent) },
                        {
                          label: "Amount",
                          value: typedMoneyText(
                            card.intent.amount,
                            card.intent.currency,
                          ),
                        },
                        paidItem(card),
                      ],
                    },
                    {
                      items: [
                        { label: "Given by", value: givenBy },
                        { label: "Reason", value: card.intent.reason },
                        ...(words ? [{ label: "Answer", value: words }] : []),
                      ],
                    },
                  ]}
                />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  {payable ? (
                    <Button
                      variant="secondary"
                      onClick={() => payNow(payable, Date.now())}
                      disabled={busy}
                      aria-label={`Pay now instead for ${name ?? card.intent.user}`}
                    >
                      Pay now instead
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    onClick={() => void onRemove(card)}
                    disabled={busy || !removable}
                    aria-label={`Remove ${name ?? card.intent.user} from the list`}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            );
          })}
          {sendable.length > 0 ? (
            <TickConfirm
              mode="unlocks"
              text={listTickText(
                sendable.length,
                // A reward marked Pay now instead is sent with no pay_at (#5421).
                sendable.some(
                  (card) =>
                    card.intent.pay_at !== null && card.saved?.payNow !== true,
                ),
              )}
              actionLabel={listGiveLabel(sendable.length)}
              onAction={() => give(Date.now())}
              // The rewards Give sends are in the key, so a switch read that
              // holds or releases one clears the tick (round 2, L2).
              resetKey={`${shown}|${drafts.map((card) => card.id).join(",")}|${sendable.map((card) => card.id).join(",")}|${attempt}`}
              onClear={() => void onClearList()}
              disabled={busy}
            />
          ) : (
            // Every reward left is done or held back (#5421 review round 1,
            // L4): nothing to tick or give, and Clear list still clears the
            // rest.
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button
                variant="secondary"
                onClick={() => void onClearList()}
                disabled={busy}
              >
                Clear list
              </Button>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
