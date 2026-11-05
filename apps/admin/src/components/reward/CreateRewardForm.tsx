"use client";

import React, {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Label from "@/components/form/Label";
import Input from "@/components/form/input/InputField";
import Checkbox from "@/components/form/input/Checkbox";
import { RewardHistoryTable } from "@/components/reward/RewardHistoryTable";
import { useSession } from "next-auth/react";
import apiClient from "@/lib/api";
import { parseAmount } from "@/lib/formValidation";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { pendingRewardOf } from "@/redesign/rewards/rewardsModel";
import {
  acknowledgeDurableRewardGrantCommand,
  confirmDurableRewardGrantCommand,
  discardPendingDurableRewardGrantCommand,
  isValidRewardMemberId,
  normalizeRewardGrantIntent,
  readDurableRewardGrantCommand,
  REWARD_GRANT_COMMAND_STORAGE_KEY,
  REWARD_KINDS,
  rewardKeyReleased,
  stageDurableRewardGrantCommand,
  type ConfirmedRewardGrantCommand,
  type RewardKind,
  withRewardGrantCommandLock,
} from "@/lib/rewardGrantCommand";

const ALLOWED_CURRENCIES = new Set(["THB", "USD"]);
const REWARD_KIND_LABEL: Record<RewardKind, string> = {
  prize: "Prize",
  giveaway: "Giveaway",
  compensation: "Compensation",
};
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

/**
 * #5383: a reward this admin started that is still waiting for an answer, so
 * a retry never depends on memory. `canFill` only when this form can rebuild
 * exactly that intent, so its send reuses the stored key; anything else
 * (another page's intent) is shown but not filled.
 */
function waitingRewardOf(ownerId: string) {
  if (typeof window === "undefined") return null;
  let command;
  try {
    command = readDurableRewardGrantCommand(window.localStorage);
  } catch {
    return null;
  }
  if (!command || command.status !== "pending") return null;
  if (command.ownerId !== ownerId.trim()) return null;
  const pending = pendingRewardOf(command.intent);
  if (!pending) return null;
  let rebuilt: string | null = null;
  try {
    rebuilt =
      pending.kind === null
        ? null
        : normalizeRewardGrantIntent({
            reward_type: pending.reason,
            reward_amount: Number(pending.amount),
            reward_currency: pending.currency,
            user: pending.memberId,
            reward_kind: pending.kind,
            reason: pending.reason,
            ...(pending.reference ? { reference: pending.reference } : {}),
          });
  } catch {
    // A stored intent this form cannot rebuild (a bad member ID) is shown,
    // never filled, and never crashes the page.
    rebuilt = null;
  }
  return {
    ...pending,
    key: command.key,
    intent: command.intent,
    canFill: rebuilt === command.intent,
  };
}

/** Said when a filled-in reward was answered elsewhere before this send. */
const ANSWERED_ELSEWHERE =
  "This reward was answered in another tab. Check Given rewards: if it was not paid, press Give reward again.";

const WAITING_KIND_WORD = {
  giveaway: "Giveaway",
  prize: "Prize",
  compensation: "Compensation",
} as const;

function restoreRewardConfirmation(
  sessionKey: string,
  ownerId: string,
  authenticated: boolean,
): RestoredRewardConfirmation {
  if (!authenticated || !ownerId || typeof window === "undefined") {
    return { sessionKey, command: null, error: null };
  }
  try {
    const saved = readDurableRewardGrantCommand(window.localStorage);
    return {
      sessionKey,
      command:
        saved?.status === "confirmed" && saved.ownerId === ownerId
          ? saved
          : null,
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

export default function CreateRewardForm() {
  const { data: session, status } = useSession();
  const ownerId = session?.user?.id ?? "";
  return (
    <CreateRewardFormForOwner
      key={`${status}:${ownerId}`}
      ownerId={ownerId}
      authenticated={status === "authenticated"}
    />
  );
}

function CreateRewardFormForOwner({
  ownerId,
  authenticated,
}: {
  ownerId: string;
  authenticated: boolean;
}) {
  const clientReady = useSyncExternalStore(
    subscribeToClientReady,
    clientReadySnapshot,
    serverReadySnapshot,
  );
  const confirmationSessionKey = `${clientReady}:${authenticated}:${ownerId}`;
  const [rewardKind, setRewardKind] = useState<RewardKind | "">("");
  const [rewardReason, setRewardReason] = useState("");
  const [rewardReference, setRewardReference] = useState("");
  const [rewardAmount, setRewardAmount] = useState("");
  const [rewardCurrency, setRewardCurrency] = useState("THB");
  const [rewardUser, setRewardUser] = useState("");
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [confirmation, setConfirmation] = useState<RestoredRewardConfirmation>(
    () =>
      restoreRewardConfirmation(
        confirmationSessionKey,
        ownerId,
        clientReady && authenticated,
      ),
  );
  if (confirmation.sessionKey !== confirmationSessionKey) {
    setConfirmation(
      restoreRewardConfirmation(
        confirmationSessionKey,
        ownerId,
        clientReady && authenticated,
      ),
    );
  }
  const confirmedCommand = confirmation.command;
  // Read again whenever another tab changes the stored reward (#5383 review).
  const storedReward = useSyncExternalStore(
    subscribeToStoredReward,
    storedRewardSnapshot,
    serverStoredRewardSnapshot,
  );
  const waiting =
    clientReady && authenticated && !confirmedCommand && storedReward
      ? waitingRewardOf(ownerId)
      : null;
  // Every waiting reward this tab showed, filled in or typed by hand, intent
  // to key, until this tab knows its outcome: a send of that intent must
  // still be that very pending command, or it is refused once rather than
  // given a new key for a reward that may be paid. Kept per intent, so a
  // different reward shown later never erases an earlier one (#5383 review).
  const shownWaiting = useRef<Map<string, string>>(new Map());
  // One send per press: set inside the submit before any render, as page 4's
  // Give does, so a second submit on the same render never sends.
  const submitting = useRef(false);
  const waitingKey = waiting?.key;
  const waitingIntent = waiting?.intent;
  useEffect(() => {
    if (waitingKey && waitingIntent) {
      shownWaiting.current.set(waitingIntent, waitingKey);
    }
  }, [waitingKey, waitingIntent]);
  const fillWaiting = () => {
    if (!waiting?.canFill || !waiting.kind) return;
    shownWaiting.current.set(waiting.intent, waiting.key);
    setRewardKind(waiting.kind);
    setRewardReason(waiting.reason);
    setRewardReference(waiting.reference);
    setRewardAmount(waiting.amount);
    setRewardCurrency(waiting.currency);
    setRewardUser(waiting.memberId);
    setReviewConfirmed(false);
    setSubmitError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // The submit itself needs the tick, so an Enter in the form never
    // bypasses the disabled button, and one send per press (#5383 review 3).
    if (!reviewConfirmed || isSubmitting || submitting.current) return;

    setSubmitError(null);
    setSubmitSuccess(null);

    const trimmedReason = rewardReason.trim();
    const trimmedReference = rewardReference.trim();
    const trimmedUser = rewardUser.trim().toLowerCase();
    const currency = rewardCurrency.trim().toUpperCase();
    const amount = parseAmount(rewardAmount);

    if (!rewardKind) {
      setSubmitError("Choose a type: prize, giveaway or compensation.");
      return;
    }
    if (!trimmedReason) {
      setSubmitError("A reason is required.");
      return;
    }
    if (rewardKind === "compensation" && !trimmedReference) {
      setSubmitError(
        "A compensation needs a reference, for example the partner and order number.",
      );
      return;
    }
    if (amount == null || amount <= 0) {
      setSubmitError("Enter a valid reward amount greater than zero.");
      return;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(String(amount))) {
      setSubmitError("Use at most 2 decimal places.");
      return;
    }
    if (!ALLOWED_CURRENCIES.has(currency)) {
      setSubmitError("Reward currency must be THB or USD.");
      return;
    }
    if (!isValidRewardMemberId(trimmedUser)) {
      setSubmitError("Enter a valid 24-character member ID.");
      return;
    }

    if (!authenticated) {
      setSubmitError("You must be signed in to give a reward.");
      return;
    }

    submitting.current = true;
    setIsSubmitting(true);
    let answered = false;
    try {
      // `reward_type` carries the reason, so with the API's reward-record
      // switch off the conversion it writes is named by the reason.
      const payload = {
        reward_type: trimmedReason,
        reward_amount: amount,
        reward_currency: currency,
        user: trimmedUser,
        reward_kind: rewardKind,
        reason: trimmedReason,
        ...(trimmedReference ? { reference: trimmedReference } : {}),
      };
      const result = await withRewardGrantCommandLock(async () => {
        // A retry sends a key that was already sent; a first send stages a
        // new key, which nothing on the server can have read yet (#5358).
        const prior = readDurableRewardGrantCommand(window.localStorage);
        const intent = normalizeRewardGrantIntent(payload);
        const shownKey = shownWaiting.current.get(intent);
        if (
          shownKey !== undefined &&
          (prior?.status !== "pending" || prior.key !== shownKey)
        ) {
          // A waiting reward this tab showed was answered in another tab:
          // sending it now would mint a new key for a reward that may be paid.
          // Said once, and the tick is cleared: only a fresh tick and press
          // after checking sends it, never a double press.
          shownWaiting.current.delete(intent);
          answered = true;
          throw new Error(ANSWERED_ELSEWHERE);
        }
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
          sessionKey: confirmationSessionKey,
          command: null,
          error: null,
        });
        let response: unknown;
        try {
          response = await apiClient.createConversionReward(
            payload,
            command.key,
            command.ownerId,
          );
        } catch (error) {
          // Keep compare-and-remove inside the browser-wide command lock. A
          // different tab must never stage a newer command between the refusal
          // and cleanup and then have this tab delete it.
          if (rewardKeyReleased(error, retry)) {
            discardPendingDurableRewardGrantCommand(
              window.localStorage,
              command,
            );
            // This tab knows the outcome: nothing is waiting any more.
            shownWaiting.current.delete(command.intent);
          }
          throw error;
        }
        const confirmed = confirmDurableRewardGrantCommand(
          window.localStorage,
          command,
          response,
        );
        return {
          command: confirmed,
          newlyConfirmed: true,
        } as const;
      });
      // This tab got the answer itself, so the guard has done its job.
      shownWaiting.current.delete(result.command.intent);
      setConfirmation({
        sessionKey: confirmationSessionKey,
        command: result.command,
        error: null,
      });
      setSubmitSuccess(
        result.newlyConfirmed
          ? "Reward given. The server receipt is kept below until you acknowledge it."
          : "This exact reward is already confirmed. It was not sent again.",
      );
      setReviewConfirmed(false);
      setHistoryRefreshToken((value) => value + 1);
    } catch (error) {
      if (answered) setReviewConfirmed(false);
      setSubmitError(getApiErrorMessage(error, "Failed to give the reward"));
    }

    submitting.current = false;
    setIsSubmitting(false);
  };

  const handleAcknowledgeConfirmation = () => {
    if (!confirmedCommand) return;
    setSubmitError(null);
    try {
      acknowledgeDurableRewardGrantCommand(
        window.localStorage,
        confirmedCommand,
      );
      setConfirmation({
        sessionKey: confirmationSessionKey,
        command: null,
        error: null,
      });
      setSubmitSuccess(null);
      setReviewConfirmed(false);
      setRewardKind("");
      setRewardReason("");
      setRewardReference("");
      setRewardAmount("");
      setRewardCurrency("THB");
      setRewardUser("");
    } catch (error) {
      setSubmitError(
        getApiErrorMessage(error, "Could not acknowledge the saved receipt"),
      );
    }
  };

  return (
    <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="px-6 py-5">
        <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
          Rewards and compensation
        </h3>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Give a prize, a giveaway or compensation to one member. A successful
          submission credits the member&apos;s wallet immediately.
        </p>
      </div>
      <form
        onSubmit={handleSubmit}
        className="border-t border-gray-100 px-6 py-6 dark:border-gray-800"
      >
        <div className="max-w-md space-y-6">
          {waiting ? (
            <div className="text-head-sm rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-600">
              <p className="font-medium">
                A reward is waiting for an answer from the server.
              </p>
              <p className="mt-1">
                {waiting.kind ? WAITING_KIND_WORD[waiting.kind] : "No type"} ·{" "}
                {waiting.amount} {waiting.currency} to member {waiting.memberId}
                {waiting.reference ? ` · ${waiting.reference}` : ""} · Reason:{" "}
                {waiting.reason}
              </p>
              {waiting.canFill ? (
                <>
                  <p className="mt-1">
                    Send it again with exactly these settings: it keeps its key,
                    so it can never be paid twice.
                  </p>
                  <button
                    type="button"
                    onClick={fillWaiting}
                    className="mt-3 rounded-lg border border-amber-400 px-3 py-1.5 font-medium"
                  >
                    Fill in the pending reward
                  </button>
                </>
              ) : (
                <p className="mt-1">
                  This form cannot send exactly this reward again, so it keeps
                  waiting. Do not clear site data: that drops its key and could
                  pay it twice. Ask a developer to release it on the server.
                </p>
              )}
            </div>
          ) : null}
          <div>
            <Label htmlFor="reward-kind">
              Type <span className="text-red-500">*</span>
            </Label>
            <select
              id="reward-kind"
              value={rewardKind}
              onChange={(e) => setRewardKind(e.target.value as RewardKind | "")}
              className="text-head-sm mt-2 h-11 w-full rounded-lg border border-gray-300 bg-transparent px-3 text-gray-800 dark:border-gray-600 dark:text-white/90"
            >
              <option value="">Choose a type</option>
              {REWARD_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {REWARD_KIND_LABEL[kind]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label>
              Reason <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Why this member gets it. Shown on the member page.
            </p>
            <Input
              placeholder="Ex. Quest (202602) winner, order not tracked"
              type="text"
              value={rewardReason}
              maxLength={500}
              onChange={(e) => setRewardReason(e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label>
              Reference
              {rewardKind === "compensation" ? (
                <span className="text-red-500"> *</span>
              ) : null}
            </Label>
            <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
              Optional. Required for compensation: the partner and order number.
            </p>
            <Input
              placeholder="Ex. Shopee order number"
              type="text"
              value={rewardReference}
              maxLength={200}
              onChange={(e) => setRewardReference(e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label>
              Reward Amount <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Numeric value of the reward (e.g. 50, 100).
            </p>
            <Input
              placeholder="0"
              type="number"
              value={rewardAmount}
              onChange={(e) => setRewardAmount(e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label>
              Reward Currency <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Currency code for the amount (e.g. THB, USD).
            </p>
            <Input
              placeholder="Ex.[THB, USD]"
              type="text"
              value={rewardCurrency}
              onChange={(e) => setRewardCurrency(e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label>
              Reward Member ID <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Immutable 24-character Mongo member ID of the reward recipient.
            </p>
            <Input
              placeholder="24-character member ID"
              type="text"
              value={rewardUser}
              onChange={(e) => setRewardUser(e.target.value)}
              className="mt-2"
            />
          </div>
          <div className="border-warning-200 bg-warning-50 text-warning-800 dark:border-warning-500/30 dark:bg-warning-500/10 dark:text-warning-200 rounded-lg border p-4 text-sm">
            <strong>Immediate effect:</strong> this credits the member&apos;s
            withdrawable balance now. It is not a pending request or a scheduled
            reward.
          </div>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]">
            <Checkbox
              id="reward-review-confirmed"
              checked={reviewConfirmed}
              onChange={setReviewConfirmed}
              label="I reviewed this reward and understand it credits the member's withdrawable balance immediately"
            />
            <p className="mt-2 pl-8 text-xs text-gray-500 dark:text-gray-400">
              You must check this box before giving the reward.
            </p>
          </div>
          {(submitError ?? confirmation.error) ? (
            <p className="text-error-600 dark:text-error-400 text-sm">
              {submitError ?? confirmation.error}
            </p>
          ) : null}
          {submitSuccess ? (
            <p className="text-success-600 dark:text-success-400 text-sm">
              {submitSuccess}
            </p>
          ) : null}
          {confirmedCommand ? (
            <div
              className="border-success-200 bg-success-50 text-success-800 dark:border-success-500/30 dark:bg-success-500/10 dark:text-success-200 rounded-lg border p-4 text-sm"
              role="status"
            >
              <strong>Confirmed server receipt</strong>
              <dl className="mt-2 space-y-1 break-all">
                {[
                  ["Idempotency key", confirmedCommand.key],
                  ["Reward record ID", confirmedCommand.receipt.adjustmentId],
                  ["Conversion ID", confirmedCommand.receipt.conversionId],
                  [
                    "Provider conversion ID",
                    confirmedCommand.receipt.providerConversionId,
                  ],
                  ["Confirmed at", confirmedCommand.receipt.confirmedAt],
                ]
                  .filter((entry): entry is [string, string] =>
                    Boolean(entry[1]),
                  )
                  .map(([label, value]) => (
                    <div key={label}>
                      <dt className="inline font-medium">{label}: </dt>
                      <dd className="inline">{value}</dd>
                    </div>
                  ))}
              </dl>
              <button
                type="button"
                onClick={handleAcknowledgeConfirmation}
                className="border-success-500 text-success-700 hover:bg-success-100 dark:text-success-200 dark:hover:bg-success-500/20 mt-3 rounded-lg border px-3 py-2 text-sm font-medium"
              >
                Acknowledge receipt and start another reward
              </button>
            </div>
          ) : null}
          <button
            type="submit"
            disabled={!reviewConfirmed || isSubmitting}
            className="border-brand-500 bg-brand-500 shadow-theme-xs hover:bg-brand-600 dark:border-brand-500 dark:bg-brand-500 dark:hover:bg-brand-600 rounded-lg border px-5 py-2.5 text-sm font-medium text-white disabled:pointer-events-none disabled:opacity-45"
          >
            {isSubmitting ? "Giving…" : "Give reward"}
          </button>
        </div>
      </form>
      <RewardHistoryTable refreshToken={historyRefreshToken} />
    </div>
  );
}
