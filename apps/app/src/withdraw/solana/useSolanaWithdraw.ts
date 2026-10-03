import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import {
  MobileWalletError,
  type MobileWalletConnection,
  type MobileWalletContext,
  type MobileWalletPlatformClient,
} from "@mobile/solana/mobileWallet.types";
import {
  clearPendingWithdrawCommand,
  fingerprintWithdrawEffect,
  readPendingWithdrawCommand,
  writePendingWithdrawCommand,
} from "@mobile/withdraw/withdrawCommandStorage";

import {
  classifySolanaWithdrawError,
  normalizeSolanaWithdrawAmount,
  SolanaWithdrawResponseError,
  type SolanaWithdrawApi,
  type SolanaWithdrawConfig,
  type SolanaWithdrawFailure,
} from "./solanaWithdrawApi";
import {
  initialSolanaWithdrawState,
  transitionSolanaWithdraw,
  type SolanaWithdrawEvent,
  type SolanaWithdrawState,
  type SolanaWithdrawSubmission,
} from "./solanaWithdrawMachine";

/** The storage shape withdrawCommandStorage accepts in tests. */
export type SolanaCommandStorage = Parameters<
  typeof readPendingWithdrawCommand
>[2];

/**
 * What a step change makes stale: "balance" after a reservation or a final
 * outcome (wallet balance, history and GET config's active withdrawal);
 * "config" after SOLANA_RAIL_UNAVAILABLE (§7.2 "re-read config").
 */
export type SolanaWithdrawRefreshTarget = "balance" | "config";

export type SolanaWithdrawDeps = {
  api: SolanaWithdrawApi;
  wallet: MobileWalletPlatformClient;
  /** Monotonic milliseconds (deadlines, backoff, "still processing"). */
  now: () => number;
  /** Bug-class failures only, with the error code and nothing else. */
  report: (code: string | null) => void;
  /** Test seam; production uses SecureStore through the default. */
  commandStorage?: SolanaCommandStorage;
  /** Invalidates the screen's cached queries; best effort. */
  refresh?: (target: SolanaWithdrawRefreshTarget) => void;
};

export type UseSolanaWithdrawInput = {
  /** The THB amount the member typed in the shared amount field. */
  amount: string;
  /** An enabled GET /withdraw/solana/config. */
  config: SolanaWithdrawConfig;
  /** The signed-in account's `_id`, which scopes the MWA token (§10.6). */
  userId: string;
  /** resolveWithdrawCommandUserScope(session), or null to skip persistence. */
  userScope: string | null;
  deps: SolanaWithdrawDeps;
};

/** Failures after which the same key may still commit: keep it (§7.4). */
const KEEP_KEY_FAILURES = new Set<SolanaWithdrawFailure["kind"]>([
  "network_uncertain",
  "conflict",
  "rate_limited",
  "play_integrity",
]);

/** One fingerprint per challenge: the key can only ever describe it. */
function effectFingerprint(submission: SolanaWithdrawSubmission): string {
  return fingerprintWithdrawEffect(
    `solana_usdc:${submission.body.challenge_id}`,
  );
}

/**
 * The durable Idempotency-Key (#2997): written before the first send, read
 * back on every retry, cleared once the server gave a definitive answer.
 * Storage failures never block the send: the key is `solana-<challenge_id>`,
 * so it cannot drift even without the store.
 */
async function durableKey(
  userScope: string | null,
  submission: SolanaWithdrawSubmission,
  firstAttempt: boolean,
  storage: SolanaCommandStorage,
): Promise<string> {
  if (!userScope) return submission.idempotencyKey;
  const fingerprint = effectFingerprint(submission);
  try {
    const command = firstAttempt
      ? await writePendingWithdrawCommand(
          {
            effectFingerprint: fingerprint,
            key: submission.idempotencyKey,
            userScope,
          },
          storage,
        )
      : await readPendingWithdrawCommand(userScope, fingerprint, storage);
    return command?.key ?? submission.idempotencyKey;
  } catch {
    return submission.idempotencyKey;
  }
}

/** §10.4: whether the wallet behind `connection` needs one session. */
function needsSingleSession(
  wallet: MobileWalletPlatformClient,
  connection: MobileWalletConnection | null,
): boolean {
  if (!connection) return false;
  try {
    return wallet.requiresSingleSession(connection);
  } catch {
    return false;
  }
}

function refreshQuietly(
  deps: SolanaWithdrawDeps,
  target: SolanaWithdrawRefreshTarget,
): void {
  try {
    deps.refresh?.(target);
  } catch {
    // A stale cache only delays what the screen shows.
  }
}

/** A key kept for a retry the member may still run (§7.4). */
type HeldKey = {
  userScope: string | null;
  submission: SolanaWithdrawSubmission;
  storage: SolanaCommandStorage;
};

async function releaseKey(
  userScope: string | null,
  submission: SolanaWithdrawSubmission,
  storage: SolanaCommandStorage,
): Promise<void> {
  if (!userScope) return;
  try {
    await clearPendingWithdrawCommand(
      userScope,
      effectFingerprint(submission),
      submission.idempotencyKey,
      storage,
    );
  } catch {
    // A stale entry only costs one storage slot; the server owns uniqueness.
  }
}

/**
 * Runs the Solana withdraw machine: each busy step names exactly one side
 * effect, started once per `seq`, whose outcome is fed back as an event.
 * A result that arrives after the machine moved on is dropped.
 */
export function useSolanaWithdraw(input: UseSolanaWithdrawInput) {
  const [state, dispatch] = useReducer(
    transitionSolanaWithdraw,
    undefined,
    initialSolanaWithdrawState,
  );
  const [nowMs, setNowMs] = useState(() => input.deps.now());
  const latest = useRef(input);
  latest.current = input;
  const stateRef = useRef(state);
  stateRef.current = state;
  const seqRef = useRef(state.seq);
  seqRef.current = state.seq;
  const startedSeqRef = useRef(-1);
  const mountedRef = useRef(true);
  // A key kept after an uncertain submit. The signed body lives only in
  // memory, so once the member leaves (Cancel, unmount) no retry can use the
  // entry; it is cleared then rather than left in the store the bank lane
  // shares. The key itself is `solana-<challenge_id>` and cannot drift.
  const heldKeyRef = useRef<HeldKey | null>(null);
  const dropHeldKey = useCallback(() => {
    const held = heldKeyRef.current;
    heldKeyRef.current = null;
    if (held) void releaseKey(held.userScope, held.submission, held.storage);
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dropHeldKey();
    };
  }, [dropHeldKey]);

  const walletContext = (): MobileWalletContext => ({
    userId: latest.current.userId,
    cluster: latest.current.config.cluster,
    siwsUri: latest.current.config.siws_uri,
  });

  // An edited amount abandons a shown quote (§10.3); the busy steps already
  // read the amount they need when they start.
  const amountRef = useRef(input.amount);
  useEffect(() => {
    if (amountRef.current === input.amount) return;
    amountRef.current = input.amount;
    dispatch({ type: "AMOUNT_CHANGED" });
  }, [input.amount]);

  // An active claim reported by GET config resumes polling it.
  const activeWithdrawalId = input.config.active_withdrawal_id;
  useEffect(() => {
    if (activeWithdrawalId) {
      dispatch({
        type: "RESUME",
        withdrawalId: activeWithdrawalId,
        nowMs: latest.current.deps.now(),
      });
    }
  }, [activeWithdrawalId]);

  useEffect(() => {
    if (startedSeqRef.current === state.seq) return;
    const run = state.seq;
    const { deps, config, amount, userScope } = latest.current;
    const storage = deps.commandStorage;
    const send = (event: SolanaWithdrawEvent) => {
      if (seqRef.current === run) dispatch(event);
    };
    const classify = (error: unknown): SolanaWithdrawFailure => {
      const failure = classifySolanaWithdrawError(error);
      if (failure.report) {
        try {
          deps.report(failure.code);
        } catch {
          // Telemetry is best effort.
        }
      }
      return failure;
    };
    const amountInvalid: SolanaWithdrawFailure = {
      kind: "amount_invalid",
      report: false,
      minPayoutAtomic: null,
      maxPayoutAtomic: null,
    };

    switch (state.step) {
      case "connecting": {
        startedSeqRef.current = run;
        deps.wallet
          .connect(walletContext(), {
            useDifferentWallet: state.useDifferentWallet,
          })
          .then(
            (connection) =>
              send({
                type: "CONNECTED",
                connection,
                singleSession: needsSingleSession(deps.wallet, connection),
              }),
            (error: unknown) => send({ type: "CONNECT_FAILED", error }),
          );
        return;
      }
      case "quoting": {
        startedSeqRef.current = run;
        const normalized = normalizeSolanaWithdrawAmount(amount);
        if (!normalized) {
          send({
            type: "CHALLENGE_FAILED",
            failure: amountInvalid,
            nowMs: deps.now(),
          });
          return;
        }
        deps.api
          .createChallenge({
            amount: normalized,
            currency: config.ledger_currency,
            recipient: state.connection.address,
          })
          .then(
            (challenge) =>
              send({ type: "CHALLENGE_RECEIVED", challenge, nowMs: deps.now() }),
            (error: unknown) =>
              send({
                type: "CHALLENGE_FAILED",
                failure: classify(error),
                nowMs: deps.now(),
              }),
          );
        return;
      }
      case "signing": {
        startedSeqRef.current = run;
        const { connection, challenge } = state;
        if (state.mode === "two_session" && challenge) {
          deps.wallet
            .signConsent(walletContext(), {
              connection,
              message: challenge.message,
            })
            .then(
              (signature) =>
                send({
                  type: "SIGNED",
                  signature,
                  challenge,
                  nowMs: deps.now(),
                }),
              (error: unknown) => send({ type: "SIGN_FAILED", error }),
            );
          return;
        }
        // §10.4 single-session fallback: the wallet's sign sheet is the
        // confirmation, and the challenge is requested inside the session.
        const normalized = normalizeSolanaWithdrawAmount(amount);
        if (!normalized) {
          send({
            type: "SIGN_FAILED",
            error: null,
            failure: amountInvalid,
            nowMs: deps.now(),
          });
          return;
        }
        deps.wallet
          .signConsentSingleSession(walletContext(), {
            connection,
            requestChallenge: (address, signal) =>
              deps.api.createChallenge(
                {
                  amount: normalized,
                  currency: config.ledger_currency,
                  recipient: address,
                },
                { signal },
              ),
          })
          .then(
            (result) =>
              send({
                type: "SIGNED",
                signature: result.signature,
                challenge: result.challenge,
                nowMs: deps.now(),
              }),
            (error: unknown) =>
              send(
                error instanceof MobileWalletError
                  ? { type: "SIGN_FAILED", error }
                  : {
                      type: "SIGN_FAILED",
                      error,
                      failure: classify(error),
                      nowMs: deps.now(),
                    },
              ),
          );
        return;
      }
      case "submitting": {
        startedSeqRef.current = run;
        const { submission, attempt } = state;
        heldKeyRef.current = null;
        void (async () => {
          const key = await durableKey(
            userScope,
            submission,
            attempt === 1,
            storage,
          );
          try {
            const status = await deps.api.submitWithdrawal(
              submission.body,
              key,
            );
            await releaseKey(userScope, submission, storage);
            send({ type: "SUBMITTED", status, nowMs: deps.now() });
          } catch (error) {
            let failure: SolanaWithdrawFailure;
            if (error instanceof SolanaWithdrawResponseError) {
              // A 2xx whose body failed the strict parser: the row may have
              // committed and reserved the balance. Uncertain, not refused:
              // keep the key and let Retry look the withdrawal up (§7.4).
              try {
                deps.report("INVALID_RESPONSE");
              } catch {
                // Telemetry is best effort.
              }
              failure = {
                kind: "network_uncertain",
                report: false,
                withdrawalId: null,
              };
            } else {
              failure = classify(error);
            }
            if (!KEEP_KEY_FAILURES.has(failure.kind)) {
              await releaseKey(userScope, submission, storage);
            } else if (mountedRef.current && seqRef.current === run) {
              heldKeyRef.current = { userScope, submission, storage };
            } else {
              // The member already left: nothing can retry this entry.
              await releaseKey(userScope, submission, storage);
            }
            send({ type: "SUBMIT_FAILED", failure, nowMs: deps.now() });
          }
        })();
        return;
      }
      case "recovering": {
        startedSeqRef.current = run;
        const { submission } = state;
        deps.api.getWithdrawal(submission.withdrawalId).then(
          async (status) => {
            heldKeyRef.current = null;
            await releaseKey(userScope, submission, storage);
            send({ type: "POLLED", status, nowMs: deps.now() });
          },
          (error: unknown) =>
            send({
              type: "POLL_FAILED",
              failure: classify(error),
              nowMs: deps.now(),
            }),
        );
        return;
      }
      case "locating": {
        startedSeqRef.current = run;
        deps.api.getConfig().then(
          (fresh) =>
            send(
              fresh.active_withdrawal_id
                ? {
                    type: "RESUME",
                    withdrawalId: fresh.active_withdrawal_id,
                    nowMs: deps.now(),
                  }
                : { type: "LOCATE_FAILED" },
            ),
          () => send({ type: "LOCATE_FAILED" }),
        );
        return;
      }
      default:
        return;
    }
    // walletContext reads the latest props through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  // A reservation or a final outcome changes the balance and GET config's
  // active withdrawal; a rail refusal makes the cached config suspect.
  const previousStepRef = useRef(state.step);
  useEffect(() => {
    const previous = previousStepRef.current;
    previousStepRef.current = state.step;
    if (previous === state.step) return;
    const { deps } = latest.current;
    if (
      state.step === "pending" ||
      state.step === "paid" ||
      state.step === "released"
    ) {
      refreshQuietly(deps, "balance");
    } else if (
      state.step === "error" &&
      (state.error === "paused" || state.error === "unavailable")
    ) {
      refreshQuietly(deps, "config");
    }
  }, [state]);

  // Pending: one poll per entry, after the backoff delay.
  const pendingSeq = state.step === "pending" ? state.seq : -1;
  const pendingId = state.step === "pending" ? state.withdrawalId : null;
  const pendingDelay = state.step === "pending" ? state.nextDelayMs : 0;
  useEffect(() => {
    if (pendingSeq < 0 || !pendingId) return;
    const { deps } = latest.current;
    const send = (event: SolanaWithdrawEvent) => {
      if (seqRef.current === pendingSeq) dispatch(event);
    };
    const timer = setTimeout(() => {
      deps.api.getWithdrawal(pendingId).then(
        (status) => send({ type: "POLLED", status, nowMs: deps.now() }),
        (error: unknown) =>
          send({
            type: "POLL_FAILED",
            failure: classifySolanaWithdrawError(error),
            nowMs: deps.now(),
          }),
      );
    }, pendingDelay);
    return () => clearTimeout(timer);
  }, [pendingSeq, pendingId, pendingDelay]);

  // Confirm: a one-second countdown that expires the quote (§10.3).
  const confirmSeq = state.step === "confirm" ? state.seq : -1;
  useEffect(() => {
    if (confirmSeq < 0) return;
    const tick = () => {
      const now = latest.current.deps.now();
      setNowMs(now);
      dispatch({ type: "TICK", nowMs: now });
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [confirmSeq]);

  // Error: tick until the §7.2 retry delay has passed, so Retry re-enables.
  const retrySeq = state.step === "error" ? state.seq : -1;
  const retryAtMs = state.step === "error" ? state.retryAtMs : null;
  useEffect(() => {
    if (retrySeq < 0 || retryAtMs === null) return;
    const tick = () => {
      const now = latest.current.deps.now();
      setNowMs(now);
      return now;
    };
    if (tick() >= retryAtMs) return;
    const interval = setInterval(() => {
      if (tick() >= retryAtMs) clearInterval(interval);
    }, 1000);
    return () => clearInterval(interval);
  }, [retrySeq, retryAtMs]);

  const connect = useCallback((useDifferentWallet = false) => {
    dispatch({ type: "CONNECT", useDifferentWallet });
  }, []);
  const confirm = useCallback(() => {
    const { deps } = latest.current;
    dispatch({
      type: "CONFIRM",
      nowMs: deps.now(),
      singleSession:
        state.step === "confirm" &&
        deps.wallet.requiresSingleSession(state.connection),
    });
  }, [state]);
  const continueInWallet = useCallback(() => {
    dispatch({ type: "CONTINUE_IN_WALLET" });
  }, []);
  const retry = useCallback(() => {
    const { deps } = latest.current;
    const current = stateRef.current;
    if (current.step !== "error") return;
    // §7.2 SOLANA_RAIL_UNAVAILABLE: re-read config before quoting again.
    if (current.error === "paused" || current.error === "unavailable") {
      refreshQuietly(deps, "config");
    }
    dispatch({
      type: "RETRY",
      nowMs: deps.now(),
      singleSession: needsSingleSession(deps.wallet, current.connection),
    });
  }, []);
  const reset = useCallback(() => {
    dropHeldKey();
    dispatch({ type: "RESET" });
  }, [dropHeldKey]);

  return {
    state: state as SolanaWithdrawState,
    nowMs,
    connect,
    confirm,
    continueInWallet,
    retry,
    reset,
  };
}
