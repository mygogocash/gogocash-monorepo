"use client";

import { FormEvent, useId, useState } from "react";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  newIdempotencyKey,
  type ApplyResult,
  type ConfirmFields,
} from "@/lib/api/moneyOperationsApi";

const MIN_REASON_LENGTH = 10;

type Props = {
  /** The preview this confirm acts on. Without one the form stays locked. */
  previewToken: string | undefined;
  /** Button text naming the outcome, e.g. "Release → Approved". */
  confirmLabel: string;
  /** One sentence saying exactly what will happen. */
  effect: string;
  tone?: "danger" | "neutral";
  disabled?: boolean;
  disabledReason?: string;
  /**
   * Optional: why the typed reason cannot be sent, or null when it can. The
   * button stays off while it returns words, which show under the box
   * (#5218 round 3: a kept row's new note must differ from the current one).
   */
  reasonProblem?: (trimmed: string) => string | null;
  onConfirm: (fields: ConfirmFields) => Promise<ApplyResult>;
  onDone: (result: ApplyResult) => void;
};

function hasServerAnswer(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "response" in error &&
    (error as { response?: unknown }).response,
  );
}

/**
 * The explicit confirm step for a money operation (#2889): a reason for the
 * audit log, a tick that the preview was reviewed, and one request id per
 * attempt so a double-click or a retried request replays rather than repeats.
 *
 * The id is kept when no answer came back (the retry is the same attempt) and
 * replaced once the server answered (the next click is a new attempt).
 */
export default function ConfirmMoneyOperation({
  previewToken,
  confirmLabel,
  effect,
  tone = "danger",
  disabled = false,
  disabledReason,
  reasonProblem,
  onConfirm,
  onDone,
}: Props) {
  const reasonId = useId();
  const reviewedId = useId();
  const [reason, setReason] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(() => ({
    token: previewToken,
    key: newIdempotencyKey(),
  }));
  // A new preview is a new decision: new request id, fresh tick.
  if (attempt.token !== previewToken) {
    setAttempt({ token: previewToken, key: newIdempotencyKey() });
    setReviewed(false);
  }

  const trimmed = reason.trim();
  const problem = trimmed ? (reasonProblem?.(trimmed) ?? null) : null;
  const ready =
    Boolean(previewToken) &&
    !disabled &&
    reviewed &&
    trimmed.length >= MIN_REASON_LENGTH &&
    problem === null &&
    !busy;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || !previewToken) return;
    setBusy(true);
    setError(null);
    try {
      const result = await onConfirm({
        reason: trimmed,
        confirm: true,
        preview_token: previewToken,
        idempotency_key: attempt.key,
      });
      onDone(result);
      setReason("");
      setReviewed(false);
      setAttempt({ token: previewToken, key: newIdempotencyKey() });
    } catch (err) {
      setError(
        getApiErrorMessage(
          err,
          "The change was not confirmed. Nothing was written.",
        ),
      );
      if (hasServerAnswer(err)) {
        setAttempt({ token: previewToken, key: newIdempotencyKey() });
      }
    } finally {
      setBusy(false);
    }
  }

  const buttonClass =
    tone === "danger"
      ? "bg-warning-600 hover:bg-warning-700 text-white"
      : "bg-brand-500 hover:bg-brand-600 text-white";

  return (
    <form
      onSubmit={submit}
      className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-800"
      aria-label="Confirm this change"
    >
      <p className="text-head-md-desc text-gray-800 dark:text-gray-300">
        {effect}
      </p>
      <div>
        <label
          htmlFor={reasonId}
          className="text-head-sm mb-1 block font-medium text-gray-800 dark:text-gray-300"
        >
          Reason (saved in the activity log)
        </label>
        <textarea
          id={reasonId}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          rows={2}
          required
          minLength={MIN_REASON_LENGTH}
          placeholder="What did you check? e.g. matched the order in the partner export"
          className="text-head-md-desc w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
        />
        {trimmed.length > 0 && trimmed.length < MIN_REASON_LENGTH ? (
          <p className="text-head-sm-desc mt-1 text-gray-600">
            At least {MIN_REASON_LENGTH} characters.
          </p>
        ) : null}
        {problem ? (
          <p className="text-head-sm-desc mt-1 text-gray-600" role="note">
            {problem}
          </p>
        ) : null}
      </div>
      <label
        htmlFor={reviewedId}
        className="text-head-md-desc flex items-start gap-2 text-gray-800 dark:text-gray-300"
      >
        <input
          id={reviewedId}
          type="checkbox"
          checked={reviewed}
          onChange={(e) => setReviewed(e.target.checked)}
          className="mt-0.5"
        />
        I reviewed the preview above and want to apply it.
      </label>
      {disabled && disabledReason ? (
        <p
          className="text-head-md-desc text-gray-600 dark:text-gray-400"
          role="note"
        >
          {disabledReason}
        </p>
      ) : null}
      {error ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={!ready}
        className={`text-head-sm rounded-lg px-4 py-2 font-medium disabled:cursor-not-allowed disabled:opacity-50 ${buttonClass}`}
      >
        {busy ? "Applying…" : confirmLabel}
      </button>
    </form>
  );
}
