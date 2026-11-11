"use client";

/**
 * Give a reward on page 4 (#4373 slice 1). The member is checked as you
 * type (BE-05, the kit's MemberLookupField), Type, Reference and Reason are
 * asked for, Review pins one reward, and one tick gives it through today's
 * single route, `POST /withdraw/create-conversion-reward`. The list of
 * several rewards and the paid date and time are drawn greyed until #3504
 * ships them.
 *
 * Money guards:
 * - Review pins the member and every setting it shows; Give sends only
 *   that pinned copy, never the live form.
 * - One request per press: a ref set inside the click, before any render.
 * - The idempotency key is the browser's durable command
 *   (`@/lib/rewardGrantCommand`): kept after an unclear answer, so the next
 *   press replays the same request. A first send releases it on the classic
 *   sure refusals and a merged account; a retry releases it only on a 400 or
 *   a 422, and keeps it on every other refusal (`rewardKeyReleased`, #5410).
 *   503 COMPENSATION_NOT_FOR_ORDER_OFF is the exception: the route wrote
 *   nothing, so the key is released and the admin is told this compensation
 *   is switched off (#4179).
 * - Done shows only after the server's answer proves the reward.
 * - A reward waiting for an answer is read from the stored command on every
 *   render and on every `storage` event, so its card follows other tabs. A
 *   send of a waiting reward this tab showed is refused inside the lock
 *   unless that very command is still pending (#5377 item 5, the classic
 *   form's guard from #5383). An order compensation the classic form left
 *   waiting is replayed with its stored key, and this page never stages a
 *   new one (#5377 item 1). A compensation marked not for an order is staged
 *   here (#4179).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE,
  ADMIN_V2_COMPENSATION_TICKET_MAX_LENGTH,
  adminV2CompensationTicketProblem,
  type AdminV2MemberLookupHit,
} from "@gogocash/contracts";

import apiClient from "@/lib/api";
import { getRewardHistory } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  acknowledgeDurableRewardGrantCommand,
  confirmDurableRewardGrantCommand,
  discardPendingDurableRewardGrantCommand,
  isCompensationNotForOrderOff,
  readDurableRewardGrantCommand,
  REWARD_GRANT_COMMAND_STORAGE_KEY,
  rewardKeyReleased,
  stageDurableRewardGrantCommand,
  withRewardGrantCommandLock,
  type ConfirmedRewardGrantCommand,
  type DurableRewardGrantCommand,
} from "@/lib/rewardGrantCommand";

import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import MemberLookupField from "../ui/MemberLookupField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import TickConfirm from "../ui/TickConfirm";
import {
  AMOUNT_RULE,
  COMPENSATION_RULE,
  REASON_MAX,
  REFERENCE_MAX,
  REWARD_CURRENCIES,
  REWARD_KIND_OPTIONS,
  TYPE_HINT,
  amountProblem,
  doneWords,
  draftProblem,
  duplicateWords,
  earlierSameReference,
  memberIdNote,
  moneyText,
  payoutLine,
  pendingPayoutLine,
  pendingRewardOf,
  readyMember,
  rewardIntent,
  rewardPayload,
  typedMoneyText,
  unsureWords,
  type MemberCheck,
  type PendingReward,
  type RewardCurrency,
  type RewardKindChoice,
  type RewardReview,
} from "./rewardsModel";

const MEMBER_HINT =
  "The 24-character member ID from their profile. It is checked when you stop typing.";
const TICK_TEXT =
  "I checked the member, the type, the amount and the reason. It goes into the member's wallet now, and this can't be undone here.";
const ONE_AT_A_TIME =
  "One reward at a time: give or clear the reward below before you review another.";
const PENDING_WORDS =
  "This reward was sent from this browser and no clear answer came back, so it may have been given. Retry that exact reward: the same request is replayed and never pays twice. Another reward waits until this one has an answer.";
/** #5377 item 1: an intent this page cannot rebuild exactly (one from before #3483). */
const PENDING_ELSEWHERE =
  "This page cannot send exactly this reward again, so it keeps waiting. Do not clear site data: that drops its key and could pay it twice. Ask a developer to release it on the server.";
/** #5377 item 5: said when a waiting reward was answered elsewhere before this send. */
const ANSWERED_ELSEWHERE =
  "This reward was answered in another tab. Check Given rewards: if it was not paid, review it and give it again.";
/** The same for a compensation, which this page cannot give, only replay. */
const ANSWERED_ELSEWHERE_COMPENSATION =
  "This reward was answered in another tab. Check Given rewards to see whether it was paid.";
/** #5377 item 2: the card's own same-reference read is running. */
const CHECKING_WORDS = "Checking earlier rewards with this reference…";
const COULD_NOT_CHECK = "Could not check earlier rewards with this reference.";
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

type RestoredRewardConfirmation = {
  sessionKey: string;
  command: ConfirmedRewardGrantCommand | null;
  error: string | null;
};

/**
 * What this browser kept for this admin: a confirmed receipt (as before
 * #4373), or why the stored reward cannot be read. The owner ID is trimmed,
 * as the stored one is and as the classic form compares it (#5377 item 5).
 */
function restoreRewardConfirmation(
  sessionKey: string,
  ownerId: string,
  ready: boolean,
): RestoredRewardConfirmation {
  const owner = ownerId.trim();
  if (!ready || !owner || typeof window === "undefined") {
    return { sessionKey, command: null, error: null };
  }
  try {
    const saved = readDurableRewardGrantCommand(window.localStorage);
    return {
      sessionKey,
      command:
        saved?.status === "confirmed" && saved.ownerId === owner ? saved : null,
      error: null,
    };
  } catch (error) {
    return {
      sessionKey,
      command: null,
      error: getApiErrorMessage(
        error,
        "Could not restore the saved reward receipt",
      ),
    };
  }
}

/** Re-renders when another tab stages, answers or clears the stored reward. */
function subscribeToStoredReward(onChange: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === null || event.key === REWARD_GRANT_COMMAND_STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

function storedRewardSnapshot(): string | null {
  try {
    return window.localStorage.getItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
  } catch {
    return null;
  }
}

function serverStoredRewardSnapshot(): string | null {
  return null;
}

/** A reward this browser sent with no proven answer, and the command it waits under. */
type WaitingReward = PendingReward & { key: string; intent: string };

/**
 * The reward in `stored` (the saved value) still waiting for an answer for
 * this admin, read from its intent (member ID, type, reference, amount and
 * reason; never contact data), or null. A value that cannot be verified is
 * not drawn here; the restore says why.
 */
function waitingRewardOf(
  stored: string | null,
  ownerId: string,
): WaitingReward | null {
  if (!stored) return null;
  let command: DurableRewardGrantCommand | null;
  try {
    command = readDurableRewardGrantCommand({
      getItem: () => stored,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
  } catch {
    return null;
  }
  if (command?.status !== "pending" || command.ownerId !== ownerId.trim()) {
    return null;
  }
  const pending = pendingRewardOf(command.intent);
  return pending
    ? { ...pending, key: command.key, intent: command.intent }
    : null;
}

function useDebouncedText(value: string, delayMs: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** The paid date and time: drawn, greyed until #3504 S2 ships later payouts. */
function PaidWhen() {
  return (
    <StateBlock variant="waiting">
      <div className="flex flex-wrap gap-3">
        <FormField
          className="min-w-[140px] flex-[1_1_160px]"
          label="Paid date"
          placeholder="dd/mm/yyyy"
          value=""
          readOnly
        />
        <FormField
          className="min-w-[140px] flex-[1_1_160px]"
          label="Paid time"
          placeholder="hh:mm"
          value=""
          readOnly
        />
      </div>
    </StateBlock>
  );
}

/** More members in one list: drawn, greyed until #3504 S1 ships the list. */
function ListLater() {
  return (
    <StateBlock variant="waiting">
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        More members in one list, given with one tick.
      </p>
    </StateBlock>
  );
}

type Props = {
  ownerId: string;
  /** The signed-in admin's name, or "" (never the email). */
  adminName: string;
  /** Reads Given rewards and the totals again; resolves once they are read. */
  onGiven: (recordId: string | null) => Promise<void>;
};

export default function GiveReward({ ownerId, adminName, onGiven }: Props) {
  const clientReady = useSyncExternalStore(
    subscribeToClientReady,
    clientReadySnapshot,
    serverReadySnapshot,
  );
  const sessionKey = `${clientReady}:${ownerId}`;
  const [confirmation, setConfirmation] = useState<RestoredRewardConfirmation>(
    () => restoreRewardConfirmation(sessionKey, ownerId, clientReady),
  );
  if (confirmation.sessionKey !== sessionKey) {
    setConfirmation(
      restoreRewardConfirmation(sessionKey, ownerId, clientReady),
    );
  }
  // The waiting reward is read from the stored command on every render and
  // again on every `storage` event, so its card follows other tabs.
  const storedReward = useSyncExternalStore(
    subscribeToStoredReward,
    storedRewardSnapshot,
    serverStoredRewardSnapshot,
  );
  const waiting = waitingRewardOf(storedReward, ownerId);
  // Every waiting reward this tab showed, intent to key, until this tab
  // knows its outcome: a later send of that intent, retried or typed by
  // hand, must still be that very pending command, or it is refused once
  // rather than given a new key for a reward that may be paid. Kept per
  // intent, so a different reward shown later never erases an earlier one.
  const shownWaiting = useRef<Map<string, string>>(new Map());
  const waitingKey = waiting?.key;
  const waitingIntent = waiting?.intent;
  useEffect(() => {
    if (waitingKey && waitingIntent) {
      shownWaiting.current.set(waitingIntent, waitingKey);
    }
  }, [waitingKey, waitingIntent]);
  const [memberText, setMemberText] = useState("");
  const [check, setCheck] = useState<MemberCheck | null>(null);
  const [kind, setKind] = useState<RewardKindChoice>("");
  const [notForOrder, setNotForOrder] = useState(false);
  const [reference, setReference] = useState("");
  const [currency, setCurrency] = useState<RewardCurrency>("THB");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<RewardReview | null>(null);
  const [reviews, setReviews] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // One request per press: set inside the click handler, before any render.
  const giving = useRef(false);
  const formHeadingRef = useRef<HTMLHeadingElement>(null);
  const readyHeadingRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const refusalRef = useRef<HTMLParagraphElement>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);

  const member = readyMember(check, memberText);
  const memberId = member ? member.userId.toLowerCase() : "";
  const note = memberIdNote(check, memberText);
  const givenBy = adminName ? `${adminName} (you)` : "You";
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
          earlier.username?.trim() || member.name.displayName || memberId,
        )
      : null;
  // The card keeps its own same-reference read, keyed on what Review pinned,
  // so an answer that lands after Review still reaches the card.
  const reviewMember = review?.memberId ?? "";
  const reviewReference = review?.reference ?? "";
  const reviewEarlierQ = useQuery({
    queryKey: [
      "admin",
      "rewards",
      "same-reference",
      reviewMember,
      reviewReference,
    ],
    queryFn: () =>
      getRewardHistory({
        user: reviewMember,
        q: reviewReference.slice(0, SEARCH_MAX),
        limit: 100,
      }),
    enabled: reviewMember !== "" && reviewReference !== "",
    refetchOnMount: "always",
  });
  const reviewEarlier =
    review && reviewEarlierQ.data
      ? earlierSameReference(reviewEarlierQ.data.data, review.reference)
      : null;
  const reviewWarning =
    review && reviewEarlier
      ? duplicateWords(
          reviewEarlier,
          review.reference,
          reviewEarlier.username?.trim() ||
            review.memberName ||
            review.memberId,
        )
      : null;
  const markedCompensation = kind === "compensation" && notForOrder;
  const ticketProblem = markedCompensation
    ? (adminV2CompensationTicketProblem(reference)?.message ?? null)
    : null;
  const problem = draftProblem({
    kind,
    reference,
    currency,
    amount,
    reason,
    notForOrder: markedCompensation,
  });
  const canReview =
    member !== null && problem === null && review === null && !busy;
  const amountWords = amount.trim() ? amountProblem(amount, currency) : null;
  const confirmedCommand = confirmation.command;
  const reviewId = review?.id ?? 0;

  // Each outcome takes focus, so it is read out and focus never drops to the page.
  useEffect(() => {
    if (reviewId) readyHeadingRef.current?.focus();
  }, [reviewId]);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  useEffect(() => {
    if (refusal) refusalRef.current?.focus();
  }, [refusal]);
  useEffect(() => {
    if (failure) failureRef.current?.focus();
  }, [failure]);

  function onMemberChange(found: AdminV2MemberLookupHit | null) {
    setCheck(
      found ? { text: memberText.trim().toLowerCase(), member: found } : null,
    );
  }

  function onReview() {
    if (!member || problem !== null || review !== null || busy) return;
    if (kind !== "giveaway" && kind !== "prize" && !markedCompensation) return;
    const id = reviews + 1;
    setReviews(id);
    setReview({
      id,
      memberId,
      memberName: member.name.displayName,
      kind: markedCompensation
        ? "compensation"
        : kind === "prize"
          ? "prize"
          : "giveaway",
      ...(markedCompensation ? { notForOrder: true } : {}),
      reference: referenceText,
      currency,
      amount: amount.trim(),
      reason: reason.trim(),
    });
    // As drawn: the member ID clears and the other settings stay.
    setMemberText("");
    setDone(null);
    setRefusal(null);
    setFailure(null);
  }

  function onClearForm() {
    setMemberText("");
    setKind("");
    setNotForOrder(false);
    setReference("");
    setCurrency("THB");
    setAmount("");
    setReason("");
  }

  function onClearList() {
    if (busy) return;
    setReview(null);
    setFailure(null);
    formHeadingRef.current?.focus();
  }

  function onRetryPending() {
    const again = waiting?.review;
    if (!waiting || !again || review !== null || busy) return;
    // Remembered at the press: the send checks, inside the lock, that this
    // very command is still the one waiting.
    shownWaiting.current.set(waiting.intent, waiting.key);
    const id = reviews + 1;
    setReviews(id);
    setReview({ id, ...again });
    setDone(null);
    setRefusal(null);
    setFailure(null);
  }

  /**
   * Read inside the lock, before anything is staged (#5377 item 5, the
   * classic form's guard from #5383): a waiting reward this tab showed must
   * still be that very pending command. If another tab answered it, sending
   * now would stage a new key for a reward that may be paid, so the send is
   * refused. Said once: the reward is forgotten and its card closes, and
   * giving it again after checking is the admin's call.
   *
   * An order compensation only reaches a send through Retry, which remembers
   * it first, so this page replays one with its own key or refuses it, and
   * never stages a new one (#5377 item 1). A compensation marked not for an
   * order is staged here like a giveaway (#4179).
   */
  function answeredElsewhere(sent: RewardReview): boolean {
    const intent = rewardIntent(sent);
    const shownKey = shownWaiting.current.get(intent);
    if (shownKey === undefined) return false;
    const saved = readDurableRewardGrantCommand(window.localStorage);
    if (saved?.status === "pending" && saved.key === shownKey) return false;
    shownWaiting.current.delete(intent);
    return true;
  }

  /** This tab knows the outcome of `sent`: nothing of it is waiting any more. */
  function forgetWaiting(sent: RewardReview) {
    shownWaiting.current.delete(rewardIntent(sent));
  }

  async function send(sent: RewardReview) {
    const payload = rewardPayload(sent);
    let requested = false;
    let released = false;
    let answered = false;
    try {
      const result = await withRewardGrantCommandLock(async () => {
        if (answeredElsewhere(sent)) {
          answered = true;
          throw new Error(ANSWERED_ELSEWHERE);
        }
        // A retry sends a key that was already sent; a first send stages a
        // new key, which nothing on the server can have read yet.
        const prior = readDurableRewardGrantCommand(window.localStorage);
        const command = stageDurableRewardGrantCommand(
          window.localStorage,
          ownerId,
          payload,
        );
        // #5383 (review I2): a retry is the very command already staged and
        // sent, read from what was staged rather than compared by owner.
        const retry =
          prior?.status === "pending" &&
          command.status === "pending" &&
          command.key === prior.key;
        if (command.status === "confirmed") {
          return { command, newlyConfirmed: false } as const;
        }
        setConfirmation({
          sessionKey,
          command: null,
          error: null,
        });
        requested = true;
        let response: unknown;
        try {
          response = await apiClient.createConversionReward(
            payload,
            command.key,
            command.ownerId,
          );
        } catch (error) {
          // Released inside the lock, so another tab never loses a newer command.
          if (rewardKeyReleased(error, retry)) {
            released = true;
            discardPendingDurableRewardGrantCommand(
              window.localStorage,
              command,
            );
            // This tab knows the outcome: nothing is waiting any more.
            forgetWaiting(sent);
          }
          throw error;
        }
        const confirmed = confirmDurableRewardGrantCommand(
          window.localStorage,
          command,
          response,
        );
        return { command: confirmed, newlyConfirmed: true } as const;
      });
      // This tab got the answer itself, so the guard has done its job.
      forgetWaiting(sent);
      const { receipt } = result.command;
      setConfirmation({
        sessionKey,
        command: result.command,
        error: null,
      });
      setReview(null);
      // Given rewards and the totals are read again before the page says so;
      // a failed read never turns a confirmed reward into a refusal.
      await onGiven(receipt.adjustmentId ?? receipt.conversionId ?? null).catch(
        () => undefined,
      );
      setDone(
        doneWords(
          sent,
          adminName,
          result.newlyConfirmed,
          receipt.adjustmentId !== undefined,
        ),
      );
    } catch (error) {
      const switchedOff = isCompensationNotForOrderOff(error);
      const words = answered
        ? sent.kind === "compensation" && !sent.notForOrder
          ? ANSWERED_ELSEWHERE_COMPENSATION
          : ANSWERED_ELSEWHERE
        : switchedOff
          ? ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE
          : getApiErrorMessage(error, "Could not give the reward.");
      if (released || answered) {
        // The server refused before writing, or nothing was sent because
        // another tab answered this reward: the question closes, the words stay.
        setReview(null);
        setRefusal(words);
      } else {
        // No answer, one that did not prove the reward, or a retry refused
        // with anything but a 400 or a 422: the reward and its key stay, so
        // the next press replays it and never pays twice.
        setFailure(requested ? unsureWords(words) : words);
      }
      // What this browser still holds, read again: a receipt, or why the
      // stored reward cannot be read. The waiting card reads it on render.
      setConfirmation(restoreRewardConfirmation(sessionKey, ownerId, true));
    } finally {
      giving.current = false;
      setBusy(false);
      setAttempt((count) => count + 1);
    }
  }

  function give() {
    if (giving.current || review === null) return;
    giving.current = true;
    setBusy(true);
    setFailure(null);
    setRefusal(null);
    void send(review);
  }

  function onAcknowledge() {
    if (!confirmedCommand) return;
    try {
      acknowledgeDurableRewardGrantCommand(
        window.localStorage,
        confirmedCommand,
      );
      setConfirmation({
        sessionKey,
        command: null,
        error: null,
      });
      setDone(null);
      formHeadingRef.current?.focus();
    } catch (error) {
      setRefusal(
        getApiErrorMessage(error, "Could not acknowledge the saved receipt"),
      );
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {done ? (
        <Notice ref={doneRef} tabIndex={-1} tone="confirmation">
          {done}
        </Notice>
      ) : null}
      {refusal ? (
        <p
          ref={refusalRef}
          tabIndex={-1}
          role="alert"
          className="text-ggc-body text-ggc-danger m-0"
        >
          {refusal}
        </p>
      ) : null}
      {confirmation.error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {confirmation.error}
        </p>
      ) : null}
      {waiting && review === null ? (
        <section
          aria-labelledby="pending-reward-heading"
          className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-col gap-4 border px-5 py-5"
        >
          <div className="flex flex-col gap-0.5">
            <h3
              id="pending-reward-heading"
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Waiting for an answer
            </h3>
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {PENDING_WORDS}
            </p>
          </div>
          <KeyValueList
            labelWidth={140}
            parts={[
              {
                items: [
                  {
                    label: "Member ID",
                    value: waiting.memberId,
                    mono: true,
                    copy: { text: waiting.memberId, label: "Copy member ID" },
                  },
                  { label: "Payout", value: pendingPayoutLine(waiting) },
                  {
                    label: "Amount",
                    value: moneyText(Number(waiting.amount), waiting.currency),
                  },
                  { label: "Reason", value: waiting.reason },
                ],
              },
            ]}
          />
          {waiting.review ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button
                variant="primary"
                onClick={onRetryPending}
                disabled={busy}
              >
                Retry that exact reward
              </Button>
            </div>
          ) : (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {PENDING_ELSEWHERE}
            </p>
          )}
        </section>
      ) : null}
      <section
        aria-labelledby="reward-form-heading"
        className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-col gap-4 border px-5 py-5"
      >
        <div className="flex flex-col gap-0.5">
          <h3
            id="reward-form-heading"
            ref={formHeadingRef}
            tabIndex={-1}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Member and reward
          </h3>
          <p className="text-ggc-body text-ggc-ink-muted m-0">{TYPE_HINT}</p>
        </div>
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
        <div className="flex flex-wrap gap-3">
          <FormField
            as="select"
            className="min-w-[140px] flex-[1_1_160px]"
            label="Type"
            value={kind}
            options={REWARD_KIND_OPTIONS}
            onChange={(event) => {
              const next = event.target.value as RewardKindChoice;
              setKind(next);
              if (next !== "compensation") setNotForOrder(false);
            }}
          />
          <FormField
            className="min-w-[220px] flex-[2_1_280px]"
            label={markedCompensation ? "Ticket reference" : "Reference"}
            optional={!markedCompensation}
            autoComplete="off"
            placeholder={
              markedCompensation ? "CS-2041" : "Campaign, quest or ticket"
            }
            maxLength={
              markedCompensation
                ? ADMIN_V2_COMPENSATION_TICKET_MAX_LENGTH
                : REFERENCE_MAX
            }
            value={reference}
            state={ticketProblem ? "invalid" : "default"}
            help={ticketProblem ?? undefined}
            live={ticketProblem !== null}
            onChange={(event) => setReference(event.target.value)}
          />
        </div>
        {kind === "compensation" ? (
          <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
            <input
              type="checkbox"
              className="accent-ggc-accent mt-px size-4.5 shrink-0"
              checked={notForOrder}
              disabled={busy}
              onChange={(event) => setNotForOrder(event.target.checked)}
            />
            <span>Not for an order</span>
          </label>
        ) : null}
        {kind === "compensation" && !notForOrder ? (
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
          <div className="min-w-[220px] flex-[2_1_280px]">
            <PaidWhen />
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <FormField
            className="min-w-[220px] flex-[2_1_280px]"
            label="Reason"
            autoComplete="off"
            placeholder="Why this member gets it"
            maxLength={REASON_MAX}
            value={reason}
            help={`Saved with the reward. Up to ${REASON_MAX} characters.`}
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
            {`${COULD_NOT_CHECK} ${getApiErrorMessage(earlierQ.error)}`}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="secondary" onClick={onClearForm} disabled={busy}>
            Clear
          </Button>
          <Button variant="primary" onClick={onReview} disabled={!canReview}>
            Review reward
          </Button>
          {review ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {ONE_AT_A_TIME}
            </p>
          ) : null}
        </div>
      </section>
      {review ? (
        <section
          aria-labelledby="ready-to-give-heading"
          className="border-ggc-line bg-ggc-surface rounded-ggc-xl flex flex-col gap-4 border px-5 py-5"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h3
              id="ready-to-give-heading"
              ref={readyHeadingRef}
              tabIndex={-1}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              Ready to give
            </h3>
            <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
              {`1 reward · ${typedMoneyText(review.amount, review.currency)}`}
            </span>
          </div>
          <KeyValueList
            labelWidth={140}
            parts={[
              {
                items: [
                  {
                    label: "Member",
                    value: review.memberName ?? review.memberId,
                  },
                  {
                    label: "Member ID",
                    value: review.memberId,
                    mono: true,
                    copy: { text: review.memberId, label: "Copy member ID" },
                  },
                  { label: "Payout", value: payoutLine(review) },
                  {
                    label: "Amount",
                    value: typedMoneyText(review.amount, review.currency),
                  },
                  { label: "Paid date", pill: "Now" },
                ],
              },
              {
                items: [
                  { label: "Given by", value: givenBy },
                  { label: "Reason", value: review.reason },
                ],
              },
            ]}
          />
          {reviewWarning ? <Notice tone="rule">{reviewWarning}</Notice> : null}
          {reviewEarlierQ.isError ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {`${COULD_NOT_CHECK} ${getApiErrorMessage(reviewEarlierQ.error)}`}
            </p>
          ) : reviewEarlierQ.isFetching && !reviewWarning ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {CHECKING_WORDS}
            </p>
          ) : null}
          {failure ? (
            <p
              ref={failureRef}
              tabIndex={-1}
              role="alert"
              className="text-ggc-body text-ggc-danger m-0"
            >
              {failure}
            </p>
          ) : null}
          <ListLater />
          <TickConfirm
            mode="unlocks"
            text={TICK_TEXT}
            actionLabel="Give 1 reward"
            onAction={give}
            resetKey={`${review.id}:${attempt}`}
            onClear={onClearList}
            disabled={busy}
          />
        </section>
      ) : null}
      {confirmedCommand ? (
        <div className="flex flex-col items-start gap-3">
          <KeyValueList
            title="Confirmed server receipt"
            labelWidth={170}
            parts={[
              {
                items: [
                  {
                    label: "Idempotency key",
                    value: confirmedCommand.key,
                    mono: true,
                    copy: {
                      text: confirmedCommand.key,
                      label: "Copy idempotency key",
                    },
                  },
                  ...(confirmedCommand.receipt.adjustmentId
                    ? [
                        {
                          label: "Record ID",
                          value: confirmedCommand.receipt.adjustmentId,
                          mono: true,
                          copy: {
                            text: confirmedCommand.receipt.adjustmentId,
                            label: "Copy record ID",
                          },
                        },
                      ]
                    : []),
                  ...(confirmedCommand.receipt.conversionId
                    ? [
                        {
                          label: "Conversion ID",
                          value: confirmedCommand.receipt.conversionId,
                          mono: true,
                          copy: {
                            text: confirmedCommand.receipt.conversionId,
                            label: "Copy conversion ID",
                          },
                        },
                      ]
                    : []),
                  {
                    label: "Confirmed at",
                    value: formatDateTimeLine(
                      confirmedCommand.receipt.confirmedAt,
                    ),
                  },
                ],
              },
            ]}
          />
          <Button variant="secondary" onClick={onAcknowledge}>
            Acknowledge receipt
          </Button>
        </div>
      ) : null}
    </div>
  );
}
