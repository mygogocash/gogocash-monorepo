import { describe, expect, it } from "vitest";

import { MobileWalletError } from "@mobile/solana/mobileWallet.types";
import type {
  MobileWalletConnection,
  MobileWalletConsentSignature,
} from "@mobile/solana/mobileWallet.types";

import type {
  SolanaChallenge,
  SolanaWithdrawalStatus,
  SolanaWithdrawFailure,
} from "./solanaWithdrawApi";
import {
  initialSolanaWithdrawState,
  nextSolanaPollDelayMs,
  SOLANA_POLL_INITIAL_MS,
  SOLANA_POLL_MAX_MS,
  SOLANA_QUOTE_RETRY_MS,
  SOLANA_RAIL_RETRY_MS,
  SOLANA_RATE_LIMIT_DEFAULT_MS,
  SOLANA_STILL_PROCESSING_MS,
  solanaConfirmSecondsLeft,
  transitionSolanaWithdraw,
  type SolanaWithdrawEvent,
  type SolanaWithdrawState,
} from "./solanaWithdrawMachine";

/*
 * Pure state machine for "Withdraw to my Solana wallet (USDC)" (#2997,
 * contract v0 §7, §8.3, §10.3, §10.4, §10.8). Every transition the ticket
 * lists is pinned here; the hook only runs the side effect each state names.
 */

const ADDRESS = "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4";
const CHALLENGE_ID = "bc01b9050c0f77c14430cea2";
const WITHDRAWAL_ID = "cddbbad6db231771bc0060be";
const OTHER_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
const SIGNATURE =
  "5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru";
const T0 = 1_000_000;

const connection: MobileWalletConnection = {
  address: ADDRESS,
  addressBase64: "q83vEjRWeJA=",
  walletLabel: "Phantom",
  authToken: "token-a",
  authorizedChain: "solana:devnet",
  walletUriBase: "https://phantom.app/ul/v1",
};

const challenge: SolanaChallenge = {
  challenge_id: CHALLENGE_ID,
  withdrawal_id: WITHDRAWAL_ID,
  payout_id: "c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021",
  cluster: "devnet",
  program_id: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
  usdc_mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  recipient: ADDRESS,
  recipient_token_account: "8ozizdVK9uxjW7HSYXVyquw3Yn2BfNLkPTPLByfieR62",
  ata_sponsored: true,
  quote: {
    ledger_currency: "THB",
    requested_minor: "10000",
    fee_minor: "1000",
    net_minor: "9000",
    value_minor: "9000",
    deducted_minor: "10000",
    remainder_minor: "0",
    dust_policy: "member_keeps_remainder",
    payout_amount_atomic: "2673002",
    fx: {
      source: "exchangerate-api.com/v4/latest/USD",
      raw: "33.67",
      thb_per_usd_e8: "3367000000",
      spread_bps: 0,
      as_of: "2026-10-02T00:00:01.000Z",
    },
  },
  message: "bWVzc2FnZQ==",
  ttl_seconds: 300,
  issued_at: "2026-10-02T06:20:00.000Z",
  expiration_time: "2026-10-02T06:25:00.000Z",
};

const signature: MobileWalletConsentSignature = {
  address: ADDRESS,
  signedMessage: "",
  signature: SIGNATURE,
  connection: { ...connection, authToken: "token-b" },
};

function status(
  overrides: Partial<SolanaWithdrawalStatus> = {},
): SolanaWithdrawalStatus {
  return {
    withdrawal_id: WITHDRAWAL_ID,
    status: "pending",
    claim_state: "submitted",
    display_state: "processing",
    cluster: "devnet",
    recipient: ADDRESS,
    payout_amount_atomic: "2673002",
    ledger_currency: "THB",
    deducted_minor: "10000",
    fee_minor: "1000",
    receipt_address: null,
    signature: null,
    explorer_url: null,
    created_at: "2026-10-02T06:21:10.000Z",
    finalized_at: null,
    next_poll_ms: 3000,
    ...overrides,
  };
}

const PAID = status({
  status: "paid",
  claim_state: "finalized",
  display_state: "paid",
  signature: SIGNATURE,
  receipt_address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  explorer_url: `https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`,
  next_poll_ms: null,
});
const RELEASED = status({
  status: "rejected",
  claim_state: "released",
  display_state: "cancelled",
  next_poll_ms: null,
});

const fail = (kind: string, extra: Record<string, unknown> = {}) =>
  ({ kind, report: kind === "bug", ...extra }) as SolanaWithdrawFailure;

function run(
  state: SolanaWithdrawState,
  ...events: SolanaWithdrawEvent[]
): SolanaWithdrawState {
  return events.reduce(transitionSolanaWithdraw, state);
}

const start = initialSolanaWithdrawState();
const atConfirm = run(
  start,
  { type: "CONNECT" },
  { type: "CONNECTED", connection },
  { type: "CHALLENGE_RECEIVED", challenge, nowMs: T0 },
);
const atSubmitting = run(
  atConfirm,
  { type: "CONFIRM", nowMs: T0 + 1_000, singleSession: false },
  { type: "SIGNED", signature, challenge, nowMs: T0 + 2_000 },
);
const atPending = run(atSubmitting, {
  type: "SUBMITTED",
  status: { ...status(), reused: false },
  nowMs: T0 + 3_000,
});

describe("happy path: connect -> confirm -> sign -> submitting -> pending -> paid", () => {
  it("starts on connect", () => {
    expect(start).toMatchObject({ step: "connect" });
  });

  it("connect runs Session A, then quotes with the connected wallet", () => {
    const connecting = run(start, { type: "CONNECT" });
    expect(connecting).toMatchObject({
      step: "connecting",
      useDifferentWallet: false,
    });
    expect(run(connecting, { type: "CONNECTED", connection })).toMatchObject({
      step: "quoting",
      connection,
    });
  });

  it("confirm holds the quote and a local deadline of ttl - 10 s (§10.3)", () => {
    expect(atConfirm).toMatchObject({
      step: "confirm",
      connection,
      challenge,
      deadlineMs: T0 + 290_000,
    });
    expect(solanaConfirmSecondsLeft(atConfirm, T0)).toBe(290);
    expect(solanaConfirmSecondsLeft(atConfirm, T0 + 289_001)).toBe(1);
    expect(solanaConfirmSecondsLeft(atConfirm, T0 + 400_000)).toBe(0);
  });

  it("confirm -> signing (two sessions) -> submitting with key solana-<challenge_id>", () => {
    const signing = run(atConfirm, {
      type: "CONFIRM",
      nowMs: T0 + 1_000,
      singleSession: false,
    });
    expect(signing).toMatchObject({
      step: "signing",
      mode: "two_session",
      challenge,
    });
    expect(atSubmitting).toMatchObject({
      step: "submitting",
      submission: {
        idempotencyKey: `solana-${CHALLENGE_ID}`,
        withdrawalId: WITHDRAWAL_ID,
        body: {
          challenge_id: CHALLENGE_ID,
          address: ADDRESS,
          signed_message: "",
          signature: SIGNATURE,
        },
      },
      // The refreshed token from Session B is kept for the next attempt.
      connection: { authToken: "token-b" },
    });
  });

  it("submitting -> pending polls from 3 s", () => {
    expect(atPending).toMatchObject({
      step: "pending",
      withdrawalId: WITHDRAWAL_ID,
      pollAttempt: 0,
      nextDelayMs: SOLANA_POLL_INITIAL_MS,
      stillProcessing: false,
      resumed: false,
    });
  });

  it("pending -> paid on display_state paid", () => {
    expect(
      run(atPending, { type: "POLLED", status: PAID, nowMs: T0 + 6_000 }),
    ).toMatchObject({ step: "paid", status: PAID });
  });

  it("pending -> released on display_state cancelled (§8.3)", () => {
    expect(
      run(atPending, { type: "POLLED", status: RELEASED, nowMs: T0 + 6_000 }),
    ).toMatchObject({ step: "released", status: RELEASED });
  });

  it("a submit that is already paid or released skips pending (replay)", () => {
    expect(
      run(atSubmitting, {
        type: "SUBMITTED",
        status: { ...PAID, reused: true },
        nowMs: T0,
      }),
    ).toMatchObject({ step: "paid" });
    expect(
      run(atSubmitting, {
        type: "SUBMITTED",
        status: { ...RELEASED, reused: true },
        nowMs: T0,
      }),
    ).toMatchObject({ step: "released" });
  });

  it("increments seq on every transition so each effect runs once", () => {
    const connecting = run(start, { type: "CONNECT" });
    expect(connecting.seq).toBe(start.seq + 1);
    expect(run(connecting, { type: "CONNECTED", connection }).seq).toBe(
      start.seq + 2,
    );
  });

  it("ignores events that do not belong to the current step", () => {
    expect(run(start, { type: "CONNECTED", connection })).toBe(start);
    expect(run(atPending, { type: "CONFIRM", nowMs: T0, singleSession: false })).toBe(
      atPending,
    );
    expect(
      run(atConfirm, { type: "POLLED", status: PAID, nowMs: T0 }),
    ).toBe(atConfirm);
  });
});

describe("pending: 3 s -> 15 s backoff and 'still processing' after 10 min", () => {
  it("doubles from 3 s and caps at 15 s", () => {
    expect([0, 1, 2, 3, 4, 10].map((n) => nextSolanaPollDelayMs(n, null))).toEqual([
      3_000, 6_000, 12_000, 15_000, 15_000, 15_000,
    ]);
    expect(SOLANA_POLL_MAX_MS).toBe(15_000);
  });

  it("never polls faster than the server's next_poll_ms (contract §7.1)", () => {
    expect(nextSolanaPollDelayMs(0, 5_000)).toBe(5_000);
    expect(nextSolanaPollDelayMs(0, 60_000)).toBe(60_000);
    expect(nextSolanaPollDelayMs(3, 3_000)).toBe(15_000);
  });

  it("each processing poll advances the backoff", () => {
    const first = run(atPending, {
      type: "POLLED",
      status: status({ next_poll_ms: 3000 }),
      nowMs: T0 + 6_000,
    });
    expect(first).toMatchObject({ step: "pending", pollAttempt: 1, nextDelayMs: 6_000 });
    const second = run(first, {
      type: "POLLED",
      status: status({ next_poll_ms: 3000 }),
      nowMs: T0 + 12_000,
    });
    expect(second).toMatchObject({ pollAttempt: 2, nextDelayMs: 12_000 });
  });

  it("a failed poll keeps polling with backoff", () => {
    expect(
      run(atPending, {
        type: "POLL_FAILED",
        failure: fail("network_uncertain", { withdrawalId: null }),
        nowMs: T0 + 6_000,
      }),
    ).toMatchObject({ step: "pending", pollAttempt: 1, nextDelayMs: 6_000 });
  });

  it("shows 'still processing' once 10 minutes have passed", () => {
    const sinceMs = T0 + 3_000;
    const before = run(atPending, {
      type: "POLLED",
      status: status({ claim_state: "needs_review", next_poll_ms: 60_000 }),
      nowMs: sinceMs + SOLANA_STILL_PROCESSING_MS - 1,
    });
    expect(before).toMatchObject({ step: "pending", stillProcessing: false });
    const after = run(before, {
      type: "TICK",
      nowMs: sinceMs + SOLANA_STILL_PROCESSING_MS,
    });
    expect(after).toMatchObject({ step: "pending", stillProcessing: true });
  });

  it("a 401 while polling stops on session expired", () => {
    expect(
      run(atPending, {
        type: "POLL_FAILED",
        failure: fail("session_expired"),
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", error: "session_expired", recovery: "none" });
  });
});

describe("expired -> new challenge", () => {
  it("a tick past the local deadline expires the confirm screen", () => {
    const expired = run(atConfirm, { type: "TICK", nowMs: T0 + 290_000 });
    expect(expired).toMatchObject({
      step: "error",
      error: "expired",
      recovery: "new_challenge",
      connection,
    });
    expect(run(expired, { type: "RETRY", nowMs: T0 + 291_000 })).toMatchObject({
      step: "quoting",
      connection,
    });
  });

  it("a tick before the deadline only re-renders the countdown", () => {
    expect(run(atConfirm, { type: "TICK", nowMs: T0 + 1_000 })).toBe(atConfirm);
  });

  it("Confirm after the deadline requests a new challenge instead of signing", () => {
    expect(
      run(atConfirm, {
        type: "CONFIRM",
        nowMs: T0 + 290_000,
        singleSession: false,
      }),
    ).toMatchObject({ step: "quoting", connection });
  });

  it("a challenge whose TTL is within the margin is already expired", () => {
    expect(
      run(
        start,
        { type: "CONNECT" },
        { type: "CONNECTED", connection },
        {
          type: "CHALLENGE_RECEIVED",
          challenge: { ...challenge, ttl_seconds: 10 },
          nowMs: T0,
        },
      ),
    ).toMatchObject({ step: "error", error: "expired", recovery: "new_challenge" });
  });

  it("410 on submit expires, and the retry asks for a new challenge", () => {
    const expired = run(atSubmitting, {
      type: "SUBMIT_FAILED",
      failure: fail("expired"),
      nowMs: T0,
    });
    expect(expired).toMatchObject({
      step: "error",
      error: "expired",
      recovery: "new_challenge",
    });
    expect(run(expired, { type: "RETRY", nowMs: T0 })).toMatchObject({
      step: "quoting",
    });
  });

  it("a stale quote (QUOTE_CHANGED, bad signature) also needs a new challenge", () => {
    expect(
      run(atSubmitting, {
        type: "SUBMIT_FAILED",
        failure: fail("new_challenge"),
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", error: "quote_changed", recovery: "new_challenge" });
  });
});

describe("claim already active -> jump to it", () => {
  it("409 SOLANA_ACTIVE_CLAIM on the challenge resumes polling that withdrawal", () => {
    const quoting = run(start, { type: "CONNECT" }, { type: "CONNECTED", connection });
    expect(
      run(quoting, {
        type: "CHALLENGE_FAILED",
        failure: fail("active_claim", { withdrawalId: OTHER_ID }),
        nowMs: T0,
      }),
    ).toMatchObject({
      step: "pending",
      withdrawalId: OTHER_ID,
      resumed: true,
      pollAttempt: 0,
    });
  });

  it("without the id in the body, it re-reads GET config (locating)", () => {
    const locating = run(atSubmitting, {
      type: "SUBMIT_FAILED",
      failure: fail("active_claim", { withdrawalId: null }),
      nowMs: T0,
    });
    expect(locating).toMatchObject({ step: "locating" });
    expect(
      run(locating, { type: "RESUME", withdrawalId: OTHER_ID, nowMs: T0 }),
    ).toMatchObject({ step: "pending", withdrawalId: OTHER_ID, resumed: true });
    expect(run(locating, { type: "LOCATE_FAILED" })).toMatchObject({
      step: "error",
      error: "generic",
    });
  });

  it("an active withdrawal reported by GET config resumes from connect", () => {
    expect(
      run(start, { type: "RESUME", withdrawalId: OTHER_ID, nowMs: T0 }),
    ).toMatchObject({ step: "pending", withdrawalId: OTHER_ID, resumed: true });
  });

  it("409 SOLANA_CHALLENGE_CONSUMED polls the pre-allocated withdrawal_id", () => {
    expect(
      run(atSubmitting, {
        type: "SUBMIT_FAILED",
        failure: fail("challenge_consumed"),
        nowMs: T0,
      }),
    ).toMatchObject({
      step: "pending",
      withdrawalId: WITHDRAWAL_ID,
      notFoundUntilMs: T0 + 300_000 + 60_000,
    });
  });
});

describe("network uncertain -> retry with the SAME Idempotency-Key", () => {
  const uncertain = run(atSubmitting, {
    type: "SUBMIT_FAILED",
    failure: fail("network_uncertain", { withdrawalId: null }),
    nowMs: T0 + 3_000,
  });

  it("keeps the submission (key and body) in memory", () => {
    expect(uncertain).toMatchObject({
      step: "error",
      error: "network_uncertain",
      recovery: "retry_submit",
      submission: {
        idempotencyKey: `solana-${CHALLENGE_ID}`,
        withdrawalId: WITHDRAWAL_ID,
      },
    });
  });

  it("retry first looks the withdrawal up (recovering)", () => {
    expect(run(uncertain, { type: "RETRY", nowMs: T0 + 4_000 })).toMatchObject({
      step: "recovering",
      submission: { idempotencyKey: `solana-${CHALLENGE_ID}` },
    });
  });

  it("404 from the lookup re-submits the same key and the same body", () => {
    const resubmitting = run(
      uncertain,
      { type: "RETRY", nowMs: T0 + 4_000 },
      {
        type: "POLL_FAILED",
        failure: fail("withdrawal_not_found"),
        nowMs: T0 + 5_000,
      },
    );
    expect(resubmitting).toMatchObject({ step: "submitting", attempt: 2 });
    if (resubmitting.step !== "submitting" || atSubmitting.step !== "submitting") {
      throw new Error("unexpected step");
    }
    expect(resubmitting.submission).toEqual(atSubmitting.submission);
  });

  it("a found row continues to pending or a terminal state", () => {
    expect(
      run(
        uncertain,
        { type: "RETRY", nowMs: T0 },
        { type: "POLLED", status: status(), nowMs: T0 },
      ),
    ).toMatchObject({ step: "pending", withdrawalId: WITHDRAWAL_ID });
    expect(
      run(
        uncertain,
        { type: "RETRY", nowMs: T0 },
        { type: "POLLED", status: PAID, nowMs: T0 },
      ),
    ).toMatchObject({ step: "paid" });
  });

  it("another lookup failure stays uncertain, still holding the key", () => {
    expect(
      run(
        uncertain,
        { type: "RETRY", nowMs: T0 },
        {
          type: "POLL_FAILED",
          failure: fail("network_uncertain", { withdrawalId: null }),
          nowMs: T0,
        },
      ),
    ).toMatchObject({
      step: "error",
      error: "network_uncertain",
      submission: { idempotencyKey: `solana-${CHALLENGE_ID}` },
    });
  });

  it("a lookup 404 re-submits even when no wallet connection is held", () => {
    const consumed = run(atSubmitting, {
      type: "SUBMIT_FAILED",
      failure: fail("challenge_consumed"),
      nowMs: T0,
    });
    const lost = run(consumed, {
      type: "POLL_FAILED",
      failure: fail("withdrawal_not_found"),
      nowMs: T0 + 400_000,
    });
    expect(lost).toMatchObject({ step: "error", connection: null });
    expect(
      run(
        lost,
        { type: "RETRY", nowMs: T0 + 401_000 },
        {
          type: "POLL_FAILED",
          failure: fail("withdrawal_not_found"),
          nowMs: T0 + 402_000,
        },
      ),
    ).toMatchObject({
      step: "submitting",
      submission: { idempotencyKey: `solana-${CHALLENGE_ID}` },
    });
  });

  it("503 SOLANA_OUTCOME_UNKNOWN is the same uncertain state", () => {
    expect(
      run(atSubmitting, {
        type: "SUBMIT_FAILED",
        failure: fail("network_uncertain", { withdrawalId: WITHDRAWAL_ID }),
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", error: "network_uncertain", recovery: "retry_submit" });
  });

  it.each(["conflict", "rate_limited", "play_integrity"])(
    "%s on submit retries the same key",
    (kind) => {
      expect(
        run(atSubmitting, {
          type: "SUBMIT_FAILED",
          failure: fail(kind, { retryAfterSeconds: null }),
          nowMs: T0,
        }),
      ).toMatchObject({ step: "error", recovery: "retry_submit" });
    },
  );

  it("a 404 after the challenge TTL plus 60 s stops polling a consumed challenge", () => {
    const consumed = run(atSubmitting, {
      type: "SUBMIT_FAILED",
      failure: fail("challenge_consumed"),
      nowMs: T0,
    });
    expect(
      run(consumed, {
        type: "POLL_FAILED",
        failure: fail("withdrawal_not_found"),
        nowMs: T0 + 1_000,
      }),
    ).toMatchObject({ step: "pending", pollAttempt: 1 });
    expect(
      run(consumed, {
        type: "POLL_FAILED",
        failure: fail("withdrawal_not_found"),
        nowMs: T0 + 360_001,
      }),
    ).toMatchObject({ step: "error", error: "network_uncertain", recovery: "retry_submit" });
  });
});

describe("wallet errors (contract v0 §10.8 copy keys)", () => {
  const connecting = run(start, { type: "CONNECT" });
  const signing = run(atConfirm, {
    type: "CONFIRM",
    nowMs: T0 + 1_000,
    singleSession: false,
  });
  const walletError = (kind: string, copyKey: string) =>
    new MobileWalletError(
      kind as never,
      copyKey as never,
      false,
      null,
    );

  it.each([
    ["wallet_not_found", "install_wallet", "no_wallet"],
    ["authorization_failed", "declined", "declined"],
    ["association_timeout", "timeout", "timeout"],
    ["attest_origin_failed", "identity_unverified", "identity_unverified"],
    ["chain_not_supported", "wallet_not_supported", "wallet_not_supported"],
    ["cancelled", "cancelled", "cancelled"],
    ["unavailable", "unavailable", "unavailable"],
    ["wallet_error", "generic", "wallet_error"],
  ])("Session A %s -> %s copy -> error %s, retry reconnects", (kind, copyKey, error) => {
    const failed = run(connecting, {
      type: "CONNECT_FAILED",
      error: walletError(kind, copyKey),
    });
    expect(failed).toMatchObject({ step: "error", error, recovery: "connect" });
    expect(run(failed, { type: "RETRY", nowMs: T0 })).toMatchObject({
      step: "connecting",
    });
  });

  it.each([
    ["not_signed", "not_signed", "not_signed"],
    ["response_timeout", "timeout", "timeout"],
    ["cancelled", "cancelled", "cancelled"],
    ["message_altered", "generic", "wallet_error"],
  ])(
    "Session B %s -> error %s; the retry asks for a new challenge (§10.3)",
    (kind, copyKey, error) => {
      const failed = run(signing, {
        type: "SIGN_FAILED",
        error: walletError(kind, copyKey),
      });
      expect(failed).toMatchObject({
        step: "error",
        error,
        recovery: "new_challenge",
        connection,
      });
      expect(run(failed, { type: "RETRY", nowMs: T0 })).toMatchObject({
        step: "quoting",
      });
    },
  );

  it("an address change restarts from Session A", () => {
    const failed = run(signing, {
      type: "SIGN_FAILED",
      error: walletError("address_changed", "address_changed"),
    });
    expect(failed).toMatchObject({
      step: "error",
      error: "address_changed",
      recovery: "connect",
    });
  });

  it("a wallet that refused its own token at signing restarts Session A without the connection", () => {
    const failed = run(signing, {
      type: "SIGN_FAILED",
      error: walletError("authorization_failed", "reconnect"),
    });
    expect(failed).toMatchObject({
      step: "error",
      error: "reconnect",
      recovery: "connect",
      connection: null,
    });
    expect(run(failed, { type: "RETRY", nowMs: T0 })).toMatchObject({
      step: "connecting",
      useDifferentWallet: false,
    });
  });

  it("an unknown thrown value is a generic wallet error", () => {
    expect(
      run(connecting, { type: "CONNECT_FAILED", error: new Error("boom") }),
    ).toMatchObject({ step: "error", error: "wallet_error" });
  });

  it("single_session_required asks for one more tap, then signs in one session (§10.4)", () => {
    const tapAgain = run(signing, {
      type: "SIGN_FAILED",
      error: walletError("single_session_required", "tap_again"),
    });
    expect(tapAgain).toMatchObject({ step: "tap_again", connection });
    const fallback = run(tapAgain, { type: "CONTINUE_IN_WALLET" });
    expect(fallback).toMatchObject({
      step: "signing",
      mode: "single_session",
      challenge: null,
    });
    // The fallback's own challenge is what gets submitted.
    const other = { ...challenge, challenge_id: OTHER_ID };
    expect(
      run(fallback, {
        type: "SIGNED",
        signature,
        challenge: other,
        nowMs: T0,
      }),
    ).toMatchObject({
      step: "submitting",
      submission: { idempotencyKey: `solana-${OTHER_ID}` },
    });
  });

  it("a wallet already known to need one session skips the out-of-session quote (§10.4)", () => {
    const tapAgain = run(
      start,
      { type: "CONNECT" },
      { type: "CONNECTED", connection, singleSession: true },
    );
    // No quoting step: no challenge outside the session, no in-app quote.
    expect(tapAgain).toMatchObject({ step: "tap_again", connection });
    expect(run(tapAgain, { type: "CONTINUE_IN_WALLET" })).toMatchObject({
      step: "signing",
      mode: "single_session",
      challenge: null,
    });
  });

  it("a retry for a single-session wallet asks for one more tap, not a quote", () => {
    const failed = run(signing, {
      type: "SIGN_FAILED",
      error: walletError("not_signed", "not_signed"),
    });
    expect(
      run(failed, { type: "RETRY", nowMs: T0, singleSession: true }),
    ).toMatchObject({ step: "tap_again", connection });
    expect(
      run(failed, { type: "RETRY", nowMs: T0, singleSession: false }),
    ).toMatchObject({ step: "quoting", connection });
  });

  it("a wallet known to need one session signs directly from confirm", () => {
    expect(
      run(atConfirm, { type: "CONFIRM", nowMs: T0 + 1_000, singleSession: true }),
    ).toMatchObject({ step: "signing", mode: "single_session", challenge: null });
  });

  it("an API refusal inside the single session maps like a challenge refusal", () => {
    const fallback = run(atConfirm, {
      type: "CONFIRM",
      nowMs: T0 + 1_000,
      singleSession: true,
    });
    expect(
      run(fallback, {
        type: "SIGN_FAILED",
        error: null,
        failure: fail("insufficient_balance"),
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", error: "insufficient_balance" });
  });

  it("a signature for another address is never submitted", () => {
    expect(
      run(signing, {
        type: "SIGNED",
        signature: { ...signature, address: ADDRESS.toLowerCase() },
        challenge,
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", error: "generic" });
  });
});

describe("challenge and submit refusals (contract v0 §7.2)", () => {
  const quoting = run(start, { type: "CONNECT" }, { type: "CONNECTED", connection });

  it.each([
    ["recipient_invalid", "recipient_invalid", "different_wallet"],
    ["recipient_in_use", "recipient_in_use", "different_wallet"],
    ["paused", "paused", "new_challenge"],
    ["unavailable", "unavailable", "new_challenge"],
    ["insufficient_balance", "insufficient_balance", "new_challenge"],
    ["amount_invalid", "amount_invalid", "new_challenge"],
    ["above_maximum", "above_maximum", "new_challenge"],
    ["quote_unavailable", "quote_unavailable", "new_challenge"],
    ["rate_limited", "rate_limited", "new_challenge"],
    ["network_uncertain", "network", "new_challenge"],
    ["daily_limit", "daily_limit", "none"],
    ["wallet_frozen", "wallet_frozen", "none"],
    ["terms_required", "terms_required", "none"],
    ["bug", "generic", "new_challenge"],
  ])("challenge %s -> error %s (%s)", (kind, error, recovery) => {
    expect(
      run(quoting, {
        type: "CHALLENGE_FAILED",
        failure: fail(kind, { withdrawalId: null, retryAfterSeconds: null }),
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", error, recovery });
  });

  it("fee_exceeds_amount is its own amount error (§6.4)", () => {
    expect(
      run(quoting, {
        type: "CHALLENGE_FAILED",
        failure: fail("fee_exceeds_amount", {
          minPayoutAtomic: "1000000",
          maxPayoutAtomic: "5000000",
        }),
        nowMs: T0,
      }),
    ).toMatchObject({
      step: "error",
      error: "fee_exceeds_amount",
      recovery: "new_challenge",
    });
  });

  it("below minimum keeps the bounds for the copy", () => {
    expect(
      run(quoting, {
        type: "CHALLENGE_FAILED",
        failure: fail("below_minimum", {
          minPayoutAtomic: "1000000",
          maxPayoutAtomic: "5000000",
        }),
        nowMs: T0,
      }),
    ).toMatchObject({
      step: "error",
      error: "below_minimum",
      minPayoutAtomic: "1000000",
      maxPayoutAtomic: "5000000",
    });
  });

  it("'use a different wallet' runs Session A without the cached token", () => {
    const failed = run(quoting, {
      type: "CHALLENGE_FAILED",
      failure: fail("recipient_in_use"),
      nowMs: T0,
    });
    expect(run(failed, { type: "RETRY", nowMs: T0 })).toMatchObject({
      step: "connecting",
      useDifferentWallet: true,
    });
    expect(run(start, { type: "CONNECT", useDifferentWallet: true })).toMatchObject({
      step: "connecting",
      useDifferentWallet: true,
    });
  });

  it("a recovery of none ignores RETRY", () => {
    const failed = run(quoting, {
      type: "CHALLENGE_FAILED",
      failure: fail("daily_limit"),
      nowMs: T0,
    });
    expect(run(failed, { type: "RETRY", nowMs: T0 })).toBe(failed);
  });

  it("insufficient balance on submit is final for this challenge", () => {
    expect(
      run(atSubmitting, {
        type: "SUBMIT_FAILED",
        failure: fail("insufficient_balance"),
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", error: "insufficient_balance", recovery: "new_challenge" });
  });
});

describe("§7.2 retry guidance: Retry waits for the server's delay", () => {
  const quoting = run(start, { type: "CONNECT" }, { type: "CONNECTED", connection });

  it.each([
    ["paused", SOLANA_RAIL_RETRY_MS],
    ["unavailable", SOLANA_RAIL_RETRY_MS],
    ["quote_unavailable", SOLANA_QUOTE_RETRY_MS],
  ])("%s holds Retry for %i ms, then quotes again", (kind, delay) => {
    const failed = run(quoting, {
      type: "CHALLENGE_FAILED",
      failure: fail(kind),
      nowMs: T0,
    });
    expect(failed).toMatchObject({ step: "error", retryAtMs: T0 + delay });
    expect(run(failed, { type: "RETRY", nowMs: T0 + delay - 1 })).toBe(failed);
    expect(run(failed, { type: "RETRY", nowMs: T0 + delay })).toMatchObject({
      step: "quoting",
    });
  });

  it("RATE_LIMITED waits retry_after_seconds, or a default without it", () => {
    const limited = run(quoting, {
      type: "CHALLENGE_FAILED",
      failure: fail("rate_limited", { retryAfterSeconds: 42 }),
      nowMs: T0,
    });
    expect(limited).toMatchObject({ step: "error", retryAtMs: T0 + 42_000 });
    expect(run(limited, { type: "RETRY", nowMs: T0 + 41_999 })).toBe(limited);
    expect(
      run(quoting, {
        type: "CHALLENGE_FAILED",
        failure: fail("rate_limited", { retryAfterSeconds: null }),
        nowMs: T0,
      }),
    ).toMatchObject({ retryAtMs: T0 + SOLANA_RATE_LIMIT_DEFAULT_MS });
  });

  it("a rate-limited submit keeps the key and waits before the lookup", () => {
    const limited = run(atSubmitting, {
      type: "SUBMIT_FAILED",
      failure: fail("rate_limited", { retryAfterSeconds: 5 }),
      nowMs: T0,
    });
    expect(limited).toMatchObject({
      step: "error",
      recovery: "retry_submit",
      retryAtMs: T0 + 5_000,
    });
    expect(run(limited, { type: "RETRY", nowMs: T0 + 4_999 })).toBe(limited);
    expect(run(limited, { type: "RETRY", nowMs: T0 + 5_000 })).toMatchObject({
      step: "recovering",
    });
  });

  it("a rail refusal at submit also waits 30 s", () => {
    expect(
      run(atSubmitting, {
        type: "SUBMIT_FAILED",
        failure: fail("paused"),
        nowMs: T0,
      }),
    ).toMatchObject({
      step: "error",
      error: "paused",
      retryAtMs: T0 + SOLANA_RAIL_RETRY_MS,
    });
  });

  it("other refusals may retry at once", () => {
    expect(
      run(quoting, {
        type: "CHALLENGE_FAILED",
        failure: fail("insufficient_balance"),
        nowMs: T0,
      }),
    ).toMatchObject({ step: "error", retryAtMs: null });
  });
});

describe("amount edits abandon the quote (§10.3)", () => {
  it("an amount change on confirm needs a new quote, keeping the wallet", () => {
    expect(run(atConfirm, { type: "AMOUNT_CHANGED" })).toMatchObject({
      step: "error",
      error: "quote_changed",
      recovery: "new_challenge",
      connection,
    });
  });

  it("is ignored outside confirm", () => {
    expect(run(start, { type: "AMOUNT_CHANGED" })).toBe(start);
    expect(run(atSubmitting, { type: "AMOUNT_CHANGED" })).toBe(atSubmitting);
    expect(run(atPending, { type: "AMOUNT_CHANGED" })).toBe(atPending);
  });
});

describe("reset", () => {
  it.each([atConfirm, atSubmitting, atPending])("returns to connect from %#", (state) => {
    expect(run(state, { type: "RESET" })).toMatchObject({ step: "connect" });
  });
});
