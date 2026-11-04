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
 * - Done shows only after the server's answer proves the reward.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";

import type { AdminV2MemberLookupHit } from "@gogocash/contracts";

import apiClient from "@/lib/api";
import { getRewardHistory } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  acknowledgeDurableRewardGrantCommand,
  confirmDurableRewardGrantCommand,
  discardPendingDurableRewardGrantCommand,
  readDurableRewardGrantCommand,
  rewardKeyReleased,
  stageDurableRewardGrantCommand,
  withRewardGrantCommandLock,
  type ConfirmedRewardGrantCommand,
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
const PENDING_ELSEWHERE =
  "This page cannot send this one again. Retry it with the same settings on the page where it was started.";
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
  /** A reward this browser sent with no proven answer, for this admin. */
  pending: PendingReward | null;
  error: string | null;
};

/**
 * What this browser kept for this admin: a confirmed receipt (as before
 * #4373), or a reward sent with no proven answer, read from its stored
 * intent (member ID, type, reference, amount and reason; never contact data).
 */
function restoreRewardConfirmation(
  sessionKey: string,
  ownerId: string,
  ready: boolean,
): RestoredRewardConfirmation {
  if (!ready || !ownerId || typeof window === "undefined") {
    return { sessionKey, command: null, pending: null, error: null };
  }
  try {
    const saved = readDurableRewardGrantCommand(window.localStorage);
    return {
      sessionKey,
      command:
        saved?.status === "confirmed" && saved.ownerId === ownerId
          ? saved
          : null,
      pending:
        saved?.status === "pending" && saved.ownerId === ownerId
          ? pendingRewardOf(saved.intent)
          : null,
      error: null,
    };
  } catch (error) {
    return {
      sessionKey,
      command: null,
      pending: null,
      error: getApiErrorMessage(
        error,
        "Could not restore the saved reward receipt",
      ),
    };
  }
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
  const [memberText, setMemberText] = useState("");
  const [check, setCheck] = useState<MemberCheck | null>(null);
  const [kind, setKind] = useState<RewardKindChoice>("");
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
  const problem = draftProblem({ kind, reference, currency, amount, reason });
  const canReview =
    member !== null && problem === null && review === null && !busy;
  const amountWords = amount.trim() ? amountProblem(amount, currency) : null;
  const confirmedCommand = confirmation.command;
  const pending = confirmation.pending;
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
    if (kind !== "giveaway" && kind !== "prize") return;
    const id = reviews + 1;
    setReviews(id);
    setReview({
      id,
      memberId,
      memberName: member.name.displayName,
      kind,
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
    const again = pending?.review;
    if (!again || review !== null || busy) return;
    const id = reviews + 1;
    setReviews(id);
    setReview({ id, ...again });
    setDone(null);
    setRefusal(null);
    setFailure(null);
  }

  async function send(sent: RewardReview) {
    const payload = rewardPayload(sent);
    let requested = false;
    let released = false;
    try {
      const result = await withRewardGrantCommandLock(async () => {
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
          pending: null,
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
      const { receipt } = result.command;
      setConfirmation({
        sessionKey,
        command: result.command,
        pending: null,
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
      const words = getApiErrorMessage(error, "Could not give the reward.");
      if (released) {
        // The server refused before writing: the question closes, its words stay.
        setReview(null);
        setRefusal(words);
      } else {
        // No answer, one that did not prove the reward, or a retry refused
        // with anything but a 400 or a 422: the reward and its key stay, so
        // the next press replays it and never pays twice.
        setFailure(requested ? unsureWords(words) : words);
      }
      // What this browser still holds (a pending reward), read again.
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
        pending: null,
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
      {pending && review === null ? (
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
                    value: pending.memberId,
                    mono: true,
                    copy: { text: pending.memberId, label: "Copy member ID" },
                  },
                  { label: "Payout", value: pendingPayoutLine(pending) },
                  {
                    label: "Amount",
                    value: moneyText(Number(pending.amount), pending.currency),
                  },
                  { label: "Reason", value: pending.reason },
                ],
              },
            ]}
          />
          {pending.review ? (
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
            {`Could not check earlier rewards with this reference. ${getApiErrorMessage(earlierQ.error)}`}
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
