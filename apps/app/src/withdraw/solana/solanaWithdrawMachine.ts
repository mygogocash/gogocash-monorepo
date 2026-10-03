import {
  MobileWalletError,
  type MobileWalletConnection,
  type MobileWalletConsentSignature,
  type MobileWalletCopyKey,
} from "@mobile/solana/mobileWallet.types";

import {
  solanaIdempotencyKey,
  type SolanaChallenge,
  type SolanaWithdrawalStatus,
  type SolanaWithdrawalSubmitRequest,
  type SolanaWithdrawFailure,
} from "./solanaWithdrawApi";

/**
 * "Withdraw to my Solana wallet (USDC)" as a pure state machine (#2997,
 * contract v0 §7, §8.3, §10.3, §10.4, §10.8). No I/O, no clock, no React:
 * the hook runs the one side effect each busy step names and feeds the
 * outcome back as an event. `seq` grows on every transition, so an effect
 * keyed on it runs exactly once per entry into a step.
 *
 * The wallet address lives only in this in-memory state and on the server
 * row (#951); nothing here is persisted.
 */

export const SOLANA_POLL_INITIAL_MS = 3_000;
export const SOLANA_POLL_MAX_MS = 15_000;
/** "Still processing" copy after this long in pending. */
export const SOLANA_STILL_PROCESSING_MS = 10 * 60_000;
/** §10.3: sign by `ttl_seconds - 10 s`, monotonic from the response. */
export const SOLANA_SIGN_DEADLINE_MARGIN_MS = 10_000;
/** §7.2: a 404 is expected only within the challenge TTL plus 60 s. */
export const SOLANA_NOT_FOUND_GRACE_MS = 60_000;
/** §7.2 SOLANA_RAIL_UNAVAILABLE: "re-read config after 30 s". */
export const SOLANA_RAIL_RETRY_MS = 30_000;
/** §7.2 SOLANA_QUOTE_UNAVAILABLE: "retry after 10 s". */
export const SOLANA_QUOTE_RETRY_MS = 10_000;
/** §7.2 RATE_LIMITED without `retry_after_seconds`. */
export const SOLANA_RATE_LIMIT_DEFAULT_MS = 10_000;

export type SolanaWithdrawErrorKind =
  // Wallet (Session A, Session B), by B2 copy key.
  | "no_wallet"
  | "declined"
  | "not_signed"
  | "timeout"
  | "identity_unverified"
  | "wallet_not_supported"
  | "cancelled"
  | "address_changed"
  | "reconnect"
  | "wallet_error"
  // API refusals (§7.2).
  | "expired"
  | "quote_changed"
  | "recipient_invalid"
  | "recipient_in_use"
  | "paused"
  | "unavailable"
  | "insufficient_balance"
  | "below_minimum"
  | "above_maximum"
  | "amount_invalid"
  | "fee_exceeds_amount"
  | "quote_unavailable"
  | "daily_limit"
  | "wallet_frozen"
  | "rate_limited"
  | "terms_required"
  | "session_expired"
  | "play_integrity"
  | "network"
  | "network_uncertain"
  | "generic";

/** What the error screen's primary button does. */
export type SolanaWithdrawRecovery =
  /** Session A again (with the cached token). */
  | "connect"
  /** Session A without the cached token ("Use a different wallet"). */
  | "different_wallet"
  /** A new challenge, and so a new wallet prompt (§10.3). */
  | "new_challenge"
  /** The SAME Idempotency-Key and body (§7.4), after a lookup. */
  | "retry_submit"
  /** Nothing to retry from here. */
  | "none";

/** One submit: the key and body never change across retries (§7.4). */
export type SolanaWithdrawSubmission = Readonly<{
  idempotencyKey: string;
  withdrawalId: string;
  body: SolanaWithdrawalSubmitRequest;
  /** Monotonic ms after which a 404 for `withdrawalId` is final. */
  notFoundUntilMs: number;
}>;

type Seq = { readonly seq: number };

export type SolanaWithdrawState =
  | (Seq & { step: "connect" })
  | (Seq & { step: "connecting"; useDifferentWallet: boolean })
  | (Seq & { step: "quoting"; connection: MobileWalletConnection })
  | (Seq & {
      step: "confirm";
      connection: MobileWalletConnection;
      challenge: SolanaChallenge;
      /** Monotonic ms the challenge response arrived. */
      receivedAtMs: number;
      /** Monotonic ms: `receivedAtMs + ttl - 10 s`. */
      deadlineMs: number;
    })
  | (Seq & { step: "tap_again"; connection: MobileWalletConnection })
  | (Seq & {
      step: "signing";
      connection: MobileWalletConnection;
      /** null in the single-session fallback, which makes its own. */
      challenge: SolanaChallenge | null;
      /** Monotonic ms the challenge arrived; null in the fallback. */
      challengeReceivedAtMs: number | null;
      mode: "two_session" | "single_session";
    })
  | (Seq & {
      step: "submitting";
      /** null on a re-submit after the wallet session was let go. */
      connection: MobileWalletConnection | null;
      submission: SolanaWithdrawSubmission;
      attempt: number;
    })
  | (Seq & {
      step: "recovering";
      connection: MobileWalletConnection | null;
      submission: SolanaWithdrawSubmission;
    })
  | (Seq & { step: "locating" })
  | (Seq & {
      step: "pending";
      withdrawalId: string;
      status: SolanaWithdrawalStatus | null;
      pollAttempt: number;
      nextDelayMs: number;
      pendingSinceMs: number;
      stillProcessing: boolean;
      /** Jumped to an existing claim rather than one just submitted. */
      resumed: boolean;
      notFoundUntilMs: number | null;
      submission: SolanaWithdrawSubmission | null;
    })
  | (Seq & { step: "paid"; status: SolanaWithdrawalStatus })
  | (Seq & { step: "released"; status: SolanaWithdrawalStatus })
  | (Seq & {
      step: "error";
      error: SolanaWithdrawErrorKind;
      recovery: SolanaWithdrawRecovery;
      connection: MobileWalletConnection | null;
      submission: SolanaWithdrawSubmission | null;
      minPayoutAtomic: string | null;
      maxPayoutAtomic: string | null;
      /**
       * Monotonic ms before which RETRY is ignored: the §7.2 server delay
       * (rail unavailable 30 s, quote unavailable 10 s, rate limited
       * `retry_after_seconds`). null when Retry may run at once.
       */
      retryAtMs: number | null;
    });

export type SolanaWithdrawStep = SolanaWithdrawState["step"];

export type SolanaWithdrawEvent =
  | { type: "CONNECT"; useDifferentWallet?: boolean }
  | {
      type: "CONNECTED";
      connection: MobileWalletConnection;
      /**
       * §10.4: this wallet is already known to need one session, so no
       * out-of-session challenge or in-app quote is shown for it.
       */
      singleSession?: boolean;
    }
  | { type: "CONNECT_FAILED"; error: unknown }
  | { type: "CHALLENGE_RECEIVED"; challenge: SolanaChallenge; nowMs: number }
  | { type: "CHALLENGE_FAILED"; failure: SolanaWithdrawFailure; nowMs: number }
  | { type: "TICK"; nowMs: number }
  | { type: "CONFIRM"; nowMs: number; singleSession: boolean }
  | { type: "CONTINUE_IN_WALLET" }
  | {
      type: "SIGNED";
      signature: MobileWalletConsentSignature;
      challenge: SolanaChallenge;
      nowMs: number;
    }
  | {
      type: "SIGN_FAILED";
      /** A MobileWalletError from the wallet session... */
      error: unknown;
      /** ...or the classified API refusal of the fallback's challenge. */
      failure?: SolanaWithdrawFailure;
      /** Monotonic ms; required with `failure` (an active claim resumes). */
      nowMs?: number;
    }
  | {
      type: "SUBMITTED";
      status: SolanaWithdrawalStatus & { reused: boolean };
      nowMs: number;
    }
  | { type: "SUBMIT_FAILED"; failure: SolanaWithdrawFailure; nowMs: number }
  | { type: "POLLED"; status: SolanaWithdrawalStatus; nowMs: number }
  | { type: "POLL_FAILED"; failure: SolanaWithdrawFailure; nowMs: number }
  | {
      type: "RETRY";
      nowMs: number;
      /** As on CONNECTED, for the held connection's wallet. */
      singleSession?: boolean;
    }
  | { type: "RESUME"; withdrawalId: string; nowMs: number }
  | { type: "LOCATE_FAILED" }
  /** The member edited the THB amount: a shown quote no longer matches. */
  | { type: "AMOUNT_CHANGED" }
  | { type: "RESET" };

export function initialSolanaWithdrawState(): SolanaWithdrawState {
  return { step: "connect", seq: 0 };
}

/** 3 s doubling to 15 s, never faster than the server's `next_poll_ms`. */
export function nextSolanaPollDelayMs(
  attempt: number,
  serverNextPollMs: number | null,
): number {
  const backoff = Math.min(
    SOLANA_POLL_INITIAL_MS * 2 ** Math.max(0, Math.min(attempt, 10)),
    SOLANA_POLL_MAX_MS,
  );
  return Math.max(backoff, serverNextPollMs ?? 0);
}

/** Whole seconds left on the confirm screen's local deadline. */
export function solanaConfirmSecondsLeft(
  state: SolanaWithdrawState,
  nowMs: number,
): number {
  if (state.step !== "confirm") return 0;
  return Math.max(0, Math.ceil((state.deadlineMs - nowMs) / 1000));
}

const WALLET_ERROR_BY_COPY: Record<
  Exclude<MobileWalletCopyKey, "tap_again">,
  SolanaWithdrawErrorKind
> = {
  install_wallet: "no_wallet",
  declined: "declined",
  not_signed: "not_signed",
  timeout: "timeout",
  identity_unverified: "identity_unverified",
  wallet_not_supported: "wallet_not_supported",
  cancelled: "cancelled",
  unavailable: "unavailable",
  address_changed: "address_changed",
  reconnect: "reconnect",
  generic: "wallet_error",
};

/** §10.3: wallet errors whose recovery is a fresh Session A ("Connect again"). */
export const restartsSolanaSessionA = (error: SolanaWithdrawErrorKind) =>
  error === "address_changed" || error === "reconnect";

function walletErrorKind(error: unknown): SolanaWithdrawErrorKind {
  if (!(error instanceof MobileWalletError) || error.copyKey === "tap_again") {
    return "wallet_error";
  }
  return WALLET_ERROR_BY_COPY[error.copyKey];
}

type ErrorFields = {
  error: SolanaWithdrawErrorKind;
  recovery: SolanaWithdrawRecovery;
  connection?: MobileWalletConnection | null;
  submission?: SolanaWithdrawSubmission | null;
  minPayoutAtomic?: string | null;
  maxPayoutAtomic?: string | null;
  retryAtMs?: number | null;
};

function errorState(seq: number, fields: ErrorFields): SolanaWithdrawState {
  return {
    step: "error",
    seq,
    error: fields.error,
    recovery: fields.recovery,
    connection: fields.connection ?? null,
    submission: fields.submission ?? null,
    minPayoutAtomic: fields.minPayoutAtomic ?? null,
    maxPayoutAtomic: fields.maxPayoutAtomic ?? null,
    retryAtMs: fields.retryAtMs ?? null,
  };
}

/** §7.2: when a rate-limited request may be repeated. */
function rateLimitedRetryAtMs(
  nowMs: number,
  retryAfterSeconds: number | null,
): number {
  return (
    nowMs +
    (retryAfterSeconds !== null && retryAfterSeconds > 0
      ? retryAfterSeconds * 1000
      : SOLANA_RATE_LIMIT_DEFAULT_MS)
  );
}

function pendingState(
  seq: number,
  input: {
    withdrawalId: string;
    nowMs: number;
    resumed: boolean;
    status?: SolanaWithdrawalStatus | null;
    notFoundUntilMs?: number | null;
    submission?: SolanaWithdrawSubmission | null;
  },
): SolanaWithdrawState {
  return {
    step: "pending",
    seq,
    withdrawalId: input.withdrawalId,
    status: input.status ?? null,
    pollAttempt: 0,
    nextDelayMs: nextSolanaPollDelayMs(0, input.status?.next_poll_ms ?? null),
    pendingSinceMs: input.nowMs,
    stillProcessing: false,
    resumed: input.resumed,
    notFoundUntilMs: input.notFoundUntilMs ?? null,
    submission: input.submission ?? null,
  };
}

/** §8.3: the server's display state decides where a status lands. */
function fromStatus(
  seq: number,
  status: SolanaWithdrawalStatus,
  nowMs: number,
  previous: Extract<SolanaWithdrawState, { step: "pending" }> | null,
  fallback: {
    resumed: boolean;
    submission: SolanaWithdrawSubmission | null;
  },
): SolanaWithdrawState {
  if (status.display_state === "paid") return { step: "paid", seq, status };
  if (status.display_state === "cancelled") {
    return { step: "released", seq, status };
  }
  if (!previous) {
    return pendingState(seq, {
      withdrawalId: status.withdrawal_id,
      nowMs,
      resumed: fallback.resumed,
      status,
      submission: fallback.submission,
    });
  }
  const pollAttempt = previous.pollAttempt + 1;
  return {
    ...previous,
    seq,
    status,
    pollAttempt,
    nextDelayMs: nextSolanaPollDelayMs(pollAttempt, status.next_poll_ms),
    stillProcessing:
      nowMs - previous.pendingSinceMs >= SOLANA_STILL_PROCESSING_MS,
  };
}

/**
 * A challenge refusal (§7.2). Also used for the single-session fallback,
 * whose challenge is requested inside the wallet session.
 */
function fromChallengeFailure(
  seq: number,
  failure: SolanaWithdrawFailure,
  connection: MobileWalletConnection,
  nowMs: number,
): SolanaWithdrawState {
  switch (failure.kind) {
    case "active_claim":
      return failure.withdrawalId
        ? pendingState(seq, {
            withdrawalId: failure.withdrawalId,
            nowMs,
            resumed: true,
          })
        : { step: "locating", seq };
    case "recipient_invalid":
    case "recipient_in_use":
      return errorState(seq, {
        error: failure.kind,
        recovery: "different_wallet",
        connection,
      });
    case "below_minimum":
    case "above_maximum":
    case "amount_invalid":
    case "fee_exceeds_amount":
      return errorState(seq, {
        error: failure.kind,
        recovery: "new_challenge",
        connection,
        minPayoutAtomic: failure.minPayoutAtomic,
        maxPayoutAtomic: failure.maxPayoutAtomic,
      });
    case "rate_limited":
      return errorState(seq, {
        error: "rate_limited",
        recovery: "new_challenge",
        connection,
        retryAtMs: rateLimitedRetryAtMs(nowMs, failure.retryAfterSeconds),
      });
    case "daily_limit":
    case "wallet_frozen":
    case "terms_required":
    case "session_expired":
      return errorState(seq, {
        error: failure.kind,
        recovery: "none",
        connection,
      });
    case "paused":
    case "unavailable":
      return errorState(seq, {
        error: failure.kind,
        recovery: "new_challenge",
        connection,
        retryAtMs: nowMs + SOLANA_RAIL_RETRY_MS,
      });
    case "quote_unavailable":
      return errorState(seq, {
        error: failure.kind,
        recovery: "new_challenge",
        connection,
        retryAtMs: nowMs + SOLANA_QUOTE_RETRY_MS,
      });
    case "insufficient_balance":
    case "expired":
    case "play_integrity":
      return errorState(seq, {
        error: failure.kind,
        recovery: "new_challenge",
        connection,
      });
    case "new_challenge":
    case "challenge_consumed":
      return errorState(seq, {
        error: "quote_changed",
        recovery: "new_challenge",
        connection,
      });
    case "network_uncertain":
    case "conflict":
    case "withdrawal_not_found":
      // Nothing was reserved by a challenge, so a failed one is just retried.
      return errorState(seq, {
        error: "network",
        recovery: "new_challenge",
        connection,
      });
    case "bug":
      return errorState(seq, {
        error: "generic",
        recovery: "new_challenge",
        connection,
      });
  }
}

/** A submit refusal (§7.2): only these are definitive for the key. */
function fromSubmitFailure(
  seq: number,
  failure: SolanaWithdrawFailure,
  connection: MobileWalletConnection | null,
  submission: SolanaWithdrawSubmission,
  nowMs: number,
): SolanaWithdrawState {
  const keep = { connection, submission };
  switch (failure.kind) {
    case "network_uncertain":
    case "conflict":
      return errorState(seq, {
        error: "network_uncertain",
        recovery: "retry_submit",
        ...keep,
      });
    case "rate_limited":
      return errorState(seq, {
        error: "rate_limited",
        recovery: "retry_submit",
        retryAtMs: rateLimitedRetryAtMs(nowMs, failure.retryAfterSeconds),
        ...keep,
      });
    case "play_integrity":
      return errorState(seq, {
        error: "play_integrity",
        recovery: "retry_submit",
        ...keep,
      });
    case "challenge_consumed":
      // §7.2: poll the pre-allocated withdrawal_id.
      return pendingState(seq, {
        withdrawalId: submission.withdrawalId,
        nowMs,
        resumed: false,
        notFoundUntilMs: submission.notFoundUntilMs,
        submission,
      });
    case "expired":
      return errorState(seq, {
        error: "expired",
        recovery: "new_challenge",
        connection,
      });
    case "withdrawal_not_found":
      return errorState(seq, {
        error: "generic",
        recovery: "new_challenge",
        connection,
      });
    default:
      return connection
        ? fromChallengeFailure(seq, failure, connection, nowMs)
        : errorState(seq, { error: "generic", recovery: "none" });
  }
}

function submissionFor(
  challenge: SolanaChallenge,
  signature: MobileWalletConsentSignature,
  challengeReceivedAtMs: number,
): SolanaWithdrawSubmission {
  return {
    idempotencyKey: solanaIdempotencyKey(challenge.challenge_id),
    withdrawalId: challenge.withdrawal_id,
    body: {
      challenge_id: challenge.challenge_id,
      address: signature.address,
      signed_message: signature.signedMessage,
      signature: signature.signature,
    },
    notFoundUntilMs:
      challengeReceivedAtMs +
      challenge.ttl_seconds * 1000 +
      SOLANA_NOT_FOUND_GRACE_MS,
  };
}

function retry(
  state: Extract<SolanaWithdrawState, { step: "error" }>,
  seq: number,
  singleSession: boolean,
): SolanaWithdrawState {
  switch (state.recovery) {
    case "connect":
      return { step: "connecting", seq, useDifferentWallet: false };
    case "different_wallet":
      return { step: "connecting", seq, useDifferentWallet: true };
    case "new_challenge":
      if (!state.connection) {
        return { step: "connecting", seq, useDifferentWallet: false };
      }
      // §10.4: a single-session wallet gets its challenge inside the session.
      return singleSession
        ? { step: "tap_again", seq, connection: state.connection }
        : { step: "quoting", seq, connection: state.connection };
    case "retry_submit":
      return state.submission
        ? {
            step: "recovering",
            seq,
            connection: state.connection,
            submission: state.submission,
          }
        : state;
    case "none":
      return state;
  }
}

export function transitionSolanaWithdraw(
  state: SolanaWithdrawState,
  event: SolanaWithdrawEvent,
): SolanaWithdrawState {
  const seq = state.seq + 1;

  if (event.type === "RESET") return { step: "connect", seq };
  if (event.type === "RESUME") {
    return state.step === "connect" || state.step === "locating"
      ? pendingState(seq, {
          withdrawalId: event.withdrawalId,
          nowMs: event.nowMs,
          resumed: true,
        })
      : state;
  }

  switch (state.step) {
    case "connect":
      return event.type === "CONNECT"
        ? {
            step: "connecting",
            seq,
            useDifferentWallet: event.useDifferentWallet === true,
          }
        : state;

    case "connecting":
      if (event.type === "CONNECTED") {
        // §10.4: "no in-app confirm step" for a wallet already known to need
        // one session, so no challenge is requested outside it either.
        return event.singleSession === true
          ? { step: "tap_again", seq, connection: event.connection }
          : { step: "quoting", seq, connection: event.connection };
      }
      if (event.type === "CONNECT_FAILED") {
        return errorState(seq, {
          error: walletErrorKind(event.error),
          recovery: "connect",
        });
      }
      return state;

    case "quoting":
      if (event.type === "CHALLENGE_RECEIVED") {
        const deadlineMs =
          event.nowMs +
          event.challenge.ttl_seconds * 1000 -
          SOLANA_SIGN_DEADLINE_MARGIN_MS;
        if (deadlineMs <= event.nowMs) {
          return errorState(seq, {
            error: "expired",
            recovery: "new_challenge",
            connection: state.connection,
          });
        }
        return {
          step: "confirm",
          seq,
          connection: state.connection,
          challenge: event.challenge,
          receivedAtMs: event.nowMs,
          deadlineMs,
        };
      }
      if (event.type === "CHALLENGE_FAILED") {
        return fromChallengeFailure(
          seq,
          event.failure,
          state.connection,
          event.nowMs,
        );
      }
      return state;

    case "confirm":
      if (event.type === "AMOUNT_CHANGED") {
        return errorState(seq, {
          error: "quote_changed",
          recovery: "new_challenge",
          connection: state.connection,
        });
      }
      if (event.type === "TICK") {
        return event.nowMs >= state.deadlineMs
          ? errorState(seq, {
              error: "expired",
              recovery: "new_challenge",
              connection: state.connection,
            })
          : state;
      }
      if (event.type === "CONFIRM") {
        // §10.3: past the local deadline, ask for a new challenge instead.
        if (event.nowMs >= state.deadlineMs) {
          return { step: "quoting", seq, connection: state.connection };
        }
        return event.singleSession
          ? {
              step: "signing",
              seq,
              connection: state.connection,
              challenge: null,
              challengeReceivedAtMs: null,
              mode: "single_session",
            }
          : {
              step: "signing",
              seq,
              connection: state.connection,
              challenge: state.challenge,
              challengeReceivedAtMs: state.receivedAtMs,
              mode: "two_session",
            };
      }
      return state;

    case "tap_again":
      return event.type === "CONTINUE_IN_WALLET"
        ? {
            step: "signing",
            seq,
            connection: state.connection,
            challenge: null,
            challengeReceivedAtMs: null,
            mode: "single_session",
          }
        : state;

    case "signing":
      if (event.type === "SIGNED") {
        // §5.5: the consent must be for exactly the challenge recipient.
        if (event.signature.address !== event.challenge.recipient) {
          return errorState(seq, {
            error: "generic",
            recovery: "new_challenge",
            connection: state.connection,
          });
        }
        return {
          step: "submitting",
          seq,
          connection: event.signature.connection,
          submission: submissionFor(
            event.challenge,
            event.signature,
            // The fallback's challenge arrived inside the session just now.
            state.challengeReceivedAtMs ?? event.nowMs,
          ),
          attempt: 1,
        };
      }
      if (event.type === "SIGN_FAILED") {
        if (event.failure) {
          return fromChallengeFailure(
            seq,
            event.failure,
            state.connection,
            event.nowMs ?? 0,
          );
        }
        if (
          event.error instanceof MobileWalletError &&
          event.error.copyKey === "tap_again"
        ) {
          return { step: "tap_again", seq, connection: state.connection };
        }
        const error = walletErrorKind(event.error);
        return errorState(seq, {
          error,
          // §10.3: an address change, or a wallet that refused its own token
          // at signing, restarts Session A; any other failure returns to
          // confirm, and the next attempt gets a new challenge.
          recovery: restartsSolanaSessionA(error) ? "connect" : "new_challenge",
          connection: restartsSolanaSessionA(error) ? null : state.connection,
        });
      }
      return state;

    case "submitting":
      if (event.type === "SUBMITTED") {
        return fromStatus(seq, event.status, event.nowMs, null, {
          resumed: false,
          submission: state.submission,
        });
      }
      if (event.type === "SUBMIT_FAILED") {
        return fromSubmitFailure(
          seq,
          event.failure,
          state.connection,
          state.submission,
          event.nowMs,
        );
      }
      return state;

    case "recovering":
      if (event.type === "POLLED") {
        return fromStatus(seq, event.status, event.nowMs, null, {
          resumed: false,
          submission: state.submission,
        });
      }
      if (event.type === "POLL_FAILED") {
        // §7.2: 404 means the submit never committed; repeat it with the
        // same key and body. Anything else is still uncertain.
        if (event.failure.kind === "withdrawal_not_found") {
          return {
            step: "submitting",
            seq,
            connection: state.connection,
            submission: state.submission,
            attempt: 2,
          };
        }
        return errorState(seq, {
          error: "network_uncertain",
          recovery: "retry_submit",
          connection: state.connection,
          submission: state.submission,
        });
      }
      return state;

    case "locating":
      return event.type === "LOCATE_FAILED"
        ? errorState(seq, { error: "generic", recovery: "none" })
        : state;

    case "pending":
      if (event.type === "POLLED") {
        return fromStatus(seq, event.status, event.nowMs, state, {
          resumed: state.resumed,
          submission: state.submission,
        });
      }
      if (event.type === "POLL_FAILED") {
        if (event.failure.kind === "session_expired") {
          return errorState(seq, {
            error: "session_expired",
            recovery: "none",
          });
        }
        if (
          event.failure.kind === "withdrawal_not_found" &&
          (state.notFoundUntilMs === null ||
            event.nowMs > state.notFoundUntilMs)
        ) {
          return state.submission
            ? errorState(seq, {
                error: "network_uncertain",
                recovery: "retry_submit",
                submission: state.submission,
              })
            : errorState(seq, { error: "generic", recovery: "none" });
        }
        const pollAttempt = state.pollAttempt + 1;
        return {
          ...state,
          seq,
          pollAttempt,
          nextDelayMs: nextSolanaPollDelayMs(
            pollAttempt,
            state.status?.next_poll_ms ?? null,
          ),
          stillProcessing:
            event.nowMs - state.pendingSinceMs >= SOLANA_STILL_PROCESSING_MS,
        };
      }
      if (event.type === "TICK") {
        const stillProcessing =
          event.nowMs - state.pendingSinceMs >= SOLANA_STILL_PROCESSING_MS;
        // Not a new poll: keep seq so the poll timer is not restarted.
        return stillProcessing === state.stillProcessing
          ? state
          : { ...state, stillProcessing };
      }
      return state;

    case "error":
      if (event.type !== "RETRY") return state;
      // §7.2: the server's delay has not passed yet.
      if (state.retryAtMs !== null && event.nowMs < state.retryAtMs) {
        return state;
      }
      return retry(state, seq, event.singleSession === true);

    case "paid":
    case "released":
      return state;
  }
}
