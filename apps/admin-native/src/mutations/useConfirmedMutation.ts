/**
 * Every admin write from a phone goes through here.
 *
 * The founder approved mobile writes including the money path on 2026-08-09,
 * over the narrower split that was recommended. Four safeguards became binding
 * with that answer, and three of them are structural rather than per-screen
 * discipline — so they live here, where a screen cannot forget them:
 *
 *   1. Nothing runs without an explicit confirmation of a SPECIFIC effect.
 *   2. Money-path writes carry no optimistic state. The value shown is the
 *      value the server returned.
 *   3. A confirmation must describe what will happen, not ask "are you sure".
 *
 * The fourth — reuse detection — is an environment flag, not code.
 *
 * WHY THE EFFECT IS A REQUIRED STRING AND NOT A BOOLEAN
 *
 * A generic confirm trains an operator to tap through it. Within a week the
 * dialog is furniture and the safeguard is gone. Requiring the caller to state
 * the effect means the dialog says "Approve ฿1,240 cashback for ops@example.co",
 * which is the only version an operator can actually check while distracted —
 * which is the condition a phone is used in.
 */
import { useCallback, useMemo, useRef, useState } from "react";

import {
  NATIVE_WRITES_DISABLED_MESSAGE,
  type WriteFailure,
  describeWriteFailure,
} from "./describeWriteFailure";

export type MutationBand = "catalog" | "money-path";

export type MutationIntent = {
  /**
   * Imperative, specific, and about THIS record. "Approve ฿1,240 cashback for
   * ops@example.co", never "Approve this" and never "Are you sure?".
   */
  effect: string;
  /**
   * Consequences an operator would not infer from the effect line. A
   * replace-set save states its deletion count here.
   */
  consequences?: readonly string[];
  band: MutationBand;
  /** Stable command identity; confirm and retry reuse this staged value. */
  idempotencyKey?: string;
};

export type ConfirmedMutationStatus =
  "idle" | "confirming" | "running" | "done" | "error";

export class VagueConfirmationError extends Error {
  constructor(effect: string) {
    super(
      `Refusing to confirm a write described as "${effect}". State what will ` +
        `happen to which record — a generic prompt is one an operator taps ` +
        `through without reading.`,
    );
    this.name = "VagueConfirmationError";
  }
}

/**
 * Phrases that mean "something will happen". They are rejected outright rather
 * than linted, because the failure they cause is invisible: the dialog still
 * appears, still requires a tap, and still protects nothing.
 */
const VAGUE = [
  /^are you sure/i,
  /^confirm\??$/i,
  /^continue\??$/i,
  /^proceed\??$/i,
  /^ok\??$/i,
  /^save\??$/i,
  /^delete\??$/i,
  /^submit\??$/i,
];

export function assertSpecificEffect(effect: string): void {
  const trimmed = effect.trim();
  // A short string cannot name a record and an action. 12 is generous: "Delete
  // brand X" is 14.
  if (trimmed.length < 12 || VAGUE.some((p) => p.test(trimmed))) {
    throw new VagueConfirmationError(effect);
  }
}

export type UseConfirmedMutation<TResult> = {
  status: ConfirmedMutationStatus;
  /** Populated ONLY from what `run` resolved. Never predicted. */
  result: TResult | null;
  error: string | null;
  /**
   * Whether the write definitely did not happen, or might have. Null until a
   * failure. On the money path this is the difference between "try again" and
   * "go and check first".
   */
  failure: WriteFailure | null;
  /** The intent awaiting confirmation, for the dialog to render. */
  pendingIntent: MutationIntent | null;
  /** Stage a write. Does not perform it. */
  request(intent: MutationIntent): void;
  /** Perform the staged write. No-op if nothing is staged. */
  confirm(): Promise<void>;
  cancel(): void;
};

export class WritesDisabledError extends Error {
  constructor() {
    super(NATIVE_WRITES_DISABLED_MESSAGE);
    this.name = "WritesDisabledError";
  }
}

export function useConfirmedMutation<TResult>(
  run: (intent: MutationIntent) => Promise<TResult>,
  options: { writesEnabled?: boolean } = {},
): UseConfirmedMutation<TResult> {
  // Default DENY. A caller that does not pass the server's answer does not get
  // to write — the flag has to arrive as an explicit yes, from the API, every
  // refresh.
  const writesEnabled = options.writesEnabled === true;
  const [status, setStatus] = useState<ConfirmedMutationStatus>("idle");
  const [result, setResult] = useState<TResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingIntent, setPendingIntent] = useState<MutationIntent | null>(
    null,
  );
  const [failure, setFailure] = useState<WriteFailure | null>(null);
  // Guards a double-tap on Confirm. Two approvals of one withdrawal is the
  // failure this prevents, and state alone is too slow to stop it.
  const inFlight = useRef(false);

  const request = useCallback((intent: MutationIntent) => {
    // Thrown at request time, not confirm time, so a vague prompt fails in
    // development the first time the button is pressed.
    assertSpecificEffect(intent.effect);
    setPendingIntent(intent);
    setError(null);
    setFailure(null);
    setStatus("confirming");
  }, []);

  const cancel = useCallback(() => {
    setPendingIntent(null);
    setStatus("idle");
  }, []);

  const confirm = useCallback(async () => {
    if (!pendingIntent || inFlight.current) return;
    if (!writesEnabled) {
      // Refused HERE rather than at the screen, because this is the one choke
      // point every write passes through. A screen that forgets to check cannot
      // become a way around the switch.
      //
      // Built directly rather than through describeWriteFailure: that maps a
      // THROWN error, and a synthetic one lands in its unknown branch, which on
      // the money path attaches "check whether it went through". Nothing left,
      // so there is nothing to check — and a message that says both is worse
      // than either.
      const refused = new WritesDisabledError();
      setFailure({ certainty: "did-not-happen", message: refused.message });
      setError(refused.message);
      setStatus("error");
      return;
    }
    inFlight.current = true;
    setStatus("running");
    try {
      const value = await run(pendingIntent);
      setFailure(null);
      // Set from the resolved value only. On the money path an optimistic
      // balance that later reverts is a number an operator already acted on.
      setResult(value);
      setError(null);
      setStatus("done");
      setPendingIntent(null);
    } catch (caught) {
      const described = describeWriteFailure(caught, pendingIntent.band);
      setFailure(described);
      setError(described.message);
      setStatus("error");
      // The intent is KEPT so the dialog can offer a retry of the same write
      // rather than making the operator rebuild it from memory.
    } finally {
      inFlight.current = false;
    }
  }, [pendingIntent, run, writesEnabled]);

  return useMemo(
    () => ({
      status,
      result,
      error,
      failure,
      pendingIntent,
      request,
      confirm,
      cancel,
    }),
    [status, result, error, failure, pendingIntent, request, confirm, cancel],
  );
}
