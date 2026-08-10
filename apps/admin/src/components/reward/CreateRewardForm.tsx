"use client";

import React, { useState, useSyncExternalStore } from "react";
import Label from "@/components/form/Label";
import Input from "@/components/form/input/InputField";
import Checkbox from "@/components/form/input/Checkbox";
import { RewardTransactionSummaryTable } from "@/components/reward/RewardTransactionSummaryTable";
import { useSession } from "next-auth/react";
import apiClient from "@/lib/api";
import { parseAmount } from "@/lib/formValidation";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  appendRewardTransaction,
  buildRewardTransactionRecord,
} from "@/lib/rewardTransactionStorage";
import {
  acknowledgeDurableRewardGrantCommand,
  confirmDurableRewardGrantCommand,
  discardPendingDurableRewardGrantCommand,
  isValidRewardMemberId,
  readDurableRewardGrantCommand,
  stageDurableRewardGrantCommand,
  type ConfirmedRewardGrantCommand,
  withRewardGrantCommandLock,
} from "@/lib/rewardGrantCommand";

const ALLOWED_CURRENCIES = new Set(["THB", "USD"]);
const DEFINITE_PRE_WRITE_CONFLICT_CODES = new Set([
  "ADMIN_ACTOR_PRECONDITION_FAILED",
  "ADMIN_SESSION_IDENTITY_CHANGED",
]);

function isDefiniteRewardGrantRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { status?: unknown; code?: unknown };
  if (
    typeof failure.status === "number" &&
    [400, 401, 403, 404, 422].includes(failure.status)
  ) {
    return true;
  }
  return (
    failure.status === 409 &&
    typeof failure.code === "string" &&
    DEFINITE_PRE_WRITE_CONFLICT_CODES.has(failure.code)
  );
}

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
  const [rewardName, setRewardName] = useState("");
  const [rewardAmount, setRewardAmount] = useState("");
  const [rewardCurrency, setRewardCurrency] = useState("THB");
  const [rewardUser, setRewardUser] = useState("");
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [localReceiptWarning, setLocalReceiptWarning] = useState<string | null>(
    null,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [tableRefreshToken, setTableRefreshToken] = useState(0);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewConfirmed || isSubmitting) return;

    setSubmitError(null);
    setSubmitSuccess(null);
    setLocalReceiptWarning(null);

    const trimmedName = rewardName.trim();
    const trimmedUser = rewardUser.trim().toLowerCase();
    const currency = rewardCurrency.trim().toUpperCase();
    const amount = parseAmount(rewardAmount);

    if (!trimmedName) {
      setSubmitError("Reward name is required.");
      return;
    }
    if (amount == null || amount <= 0) {
      setSubmitError("Enter a valid reward amount greater than zero.");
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
      setSubmitError("You must be signed in to create a reward.");
      return;
    }

    setIsSubmitting(true);
    let apiSuccess = false;
    let shouldRecordAttempt = false;
    let errorMessage: string | undefined;

    try {
      const payload = {
        reward_type: trimmedName,
        reward_amount: amount,
        reward_currency: currency,
        user: trimmedUser,
      };
      const result = await withRewardGrantCommandLock(async () => {
        const command = stageDurableRewardGrantCommand(
          window.localStorage,
          ownerId,
          payload,
        );
        if (command.status === "confirmed") {
          return { command, newlyConfirmed: false } as const;
        }

        setConfirmation({
          sessionKey: confirmationSessionKey,
          command: null,
          error: null,
        });
        shouldRecordAttempt = true;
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
          if (isDefiniteRewardGrantRefusal(error)) {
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
        apiSuccess = true;
        return {
          command: confirmed,
          newlyConfirmed: true,
        } as const;
      });
      apiSuccess = true;
      setConfirmation({
        sessionKey: confirmationSessionKey,
        command: result.command,
        error: null,
      });
      setSubmitSuccess(
        result.newlyConfirmed
          ? "Reward granted as an approved conversion. The server receipt is retained below until you acknowledge it."
          : "This exact reward is already confirmed. It was not sent again.",
      );
      setReviewConfirmed(false);
    } catch (error) {
      errorMessage = getApiErrorMessage(error, "Failed to create reward");
      setSubmitError(errorMessage);
    }

    if (shouldRecordAttempt) {
      try {
        appendRewardTransaction(
          ownerId,
          buildRewardTransactionRecord({
            rewardName: trimmedName,
            rewardAmount: amount,
            rewardCurrency: currency,
            rewardUser: trimmedUser,
            // The API has no pending/scheduled state: a successful transaction
            // persists an approved conversion, so the browser receipt must say
            // Given. Unknown is an attempt record whose server outcome was not
            // confirmed to this browser.
            formStatus: apiSuccess ? "Given" : "Unknown",
            apiSuccess,
            errorMessage,
          }),
        );
        setTableRefreshToken((value) => value + 1);
      } catch {
        setLocalReceiptWarning(
          apiSuccess
            ? "The local activity table could not be updated. The authoritative server confirmation remains saved below."
            : "The failed attempt could not be added to the local activity table.",
        );
      }
    }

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
      setLocalReceiptWarning(null);
      setReviewConfirmed(false);
      setRewardName("");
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
          Create Reward
        </h3>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Grant a reward to one member. A successful submission creates an
          approved conversion immediately.
        </p>
      </div>
      <form
        onSubmit={handleSubmit}
        className="border-t border-gray-100 px-6 py-6 dark:border-gray-800"
      >
        <div className="max-w-md space-y-6">
          <div>
            <Label>
              Reward Name <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Display name for the reward (e.g. Quest 202602, Ang Pao 202602).
            </p>
            <Input
              placeholder="Ex.[Quest (202602), Ang Pao (202602), etc]"
              type="text"
              value={rewardName}
              onChange={(e) => setRewardName(e.target.value)}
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
            <strong>Immediate effect:</strong> this creates an approved
            conversion. It is not a pending request or a scheduled reward.
          </div>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-900/40">
            <Checkbox
              id="reward-review-confirmed"
              checked={reviewConfirmed}
              onChange={setReviewConfirmed}
              label="I reviewed this reward and understand it creates an approved, withdrawable conversion immediately"
            />
            <p className="mt-2 pl-8 text-xs text-gray-500 dark:text-gray-400">
              You must check this box before creating the reward.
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
          {localReceiptWarning ? (
            <p className="text-warning-700 dark:text-warning-300 text-sm">
              {localReceiptWarning}
            </p>
          ) : null}
          {confirmedCommand ? (
            <div
              className="border-success-200 bg-success-50 text-success-800 dark:border-success-500/30 dark:bg-success-500/10 dark:text-success-200 rounded-lg border p-4 text-sm"
              role="status"
            >
              <strong>Confirmed server receipt</strong>
              <dl className="mt-2 space-y-1 break-all">
                <div>
                  <dt className="inline font-medium">Idempotency key: </dt>
                  <dd className="inline">{confirmedCommand.key}</dd>
                </div>
                {confirmedCommand.receipt.conversionId ? (
                  <div>
                    <dt className="inline font-medium">Conversion ID: </dt>
                    <dd className="inline">
                      {confirmedCommand.receipt.conversionId}
                    </dd>
                  </div>
                ) : null}
                {confirmedCommand.receipt.providerConversionId ? (
                  <div>
                    <dt className="inline font-medium">
                      Provider conversion ID:{" "}
                    </dt>
                    <dd className="inline">
                      {confirmedCommand.receipt.providerConversionId}
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt className="inline font-medium">Confirmed at: </dt>
                  <dd className="inline">
                    {confirmedCommand.receipt.confirmedAt}
                  </dd>
                </div>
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
            {isSubmitting ? "Creating…" : "Create Reward"}
          </button>
        </div>
      </form>
      <RewardTransactionSummaryTable
        ownerId={ownerId}
        refreshToken={tableRefreshToken}
      />
    </div>
  );
}
