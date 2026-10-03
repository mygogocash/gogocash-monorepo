import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";

import {
  classifySolanaWithdrawError,
  createSolanaWithdrawApi,
  normalizeSolanaWithdrawAmount,
  solanaIdempotencyKey,
  SolanaWithdrawResponseError,
  type SolanaWithdrawBaseClient,
} from "./solanaWithdrawApi";

/*
 * Contract v0 §7.1 (four member routes, exact fields), §7.2 (error codes) and
 * §7.4 (Idempotency-Key "solana-<challenge_id>"). Addresses and signatures are
 * case-sensitive base58 and are never lowercased; signed bytes are standard
 * padded base64; money is decimal strings, never numbers.
 */

const RECIPIENT = "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4";
const CHALLENGE_ID = "bc01b9050c0f77c14430cea2";
const WITHDRAWAL_ID = "cddbbad6db231771bc0060be";
const SIGNATURE =
  "5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru";
const IDENTITY = { accessToken: "jwt", accountId: "64b000000000000000000001" };

const CONFIG_ENABLED = {
  enabled: true,
  unavailable_reason: null,
  cluster: "devnet",
  program_id: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
  usdc_mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  siws_domain: "app-staging.gogocash.co",
  siws_uri: "https://app-staging.gogocash.co",
  ledger_currency: "THB",
  min_payout_atomic: "1000000",
  max_payout_atomic: "5000000",
  active_withdrawal_id: null,
};

const CONFIG_DISABLED = {
  enabled: false,
  unavailable_reason: "disabled",
  cluster: null,
  program_id: null,
  usdc_mint: null,
  siws_domain: null,
  siws_uri: null,
  ledger_currency: "THB",
  min_payout_atomic: null,
  max_payout_atomic: null,
  active_withdrawal_id: null,
};

/** The §4.6 consent message shape: line 2 is the recipient. */
const CONSENT_LINES = [
  "app-staging.gogocash.co wants you to sign in with your Solana account:",
  RECIPIENT,
  "",
  "Withdraw 2.673002 USDC to this wallet on Solana devnet (test network, no real value).",
  "",
  "URI: https://app-staging.gogocash.co",
  "Version: 1",
  "Chain ID: solana:devnet",
  "Nonce: 75443685f715416cc93848184b356559",
  "Issued At: 2026-10-02T06:20:00.000Z",
  "Expiration Time: 2026-10-02T06:25:00.000Z",
  `Request ID: ${WITHDRAWAL_ID}`,
  "Resources:",
  "- gogocash:payout:c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021",
  "- gogocash:amount:2673002",
  "- solana:devnet:HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
];
const consent = (lines: readonly string[]) =>
  Buffer.from(lines.join("\n"), "utf8").toString("base64");

const CHALLENGE = {
  challenge_id: CHALLENGE_ID,
  withdrawal_id: WITHDRAWAL_ID,
  payout_id: "c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021",
  cluster: "devnet",
  program_id: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
  usdc_mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  recipient: RECIPIENT,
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
  message: consent(CONSENT_LINES),
  ttl_seconds: 300,
  issued_at: "2026-10-02T06:20:00.000Z",
  expiration_time: "2026-10-02T06:25:00.000Z",
};

const STATUS = {
  withdrawal_id: WITHDRAWAL_ID,
  status: "pending",
  claim_state: "submitted",
  display_state: "processing",
  cluster: "devnet",
  recipient: RECIPIENT,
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
};

const PAID = {
  ...STATUS,
  status: "paid",
  claim_state: "finalized",
  display_state: "paid",
  receipt_address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  signature: SIGNATURE,
  explorer_url: `https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`,
  finalized_at: "2026-10-02T06:22:10.000Z",
  next_poll_ms: null,
};

function fakeClient(response: unknown) {
  const get = vi.fn(async () => response);
  const post = vi.fn(async () => response);
  return {
    client: { get, post } as unknown as SolanaWithdrawBaseClient,
    get,
    post,
  };
}

describe("createSolanaWithdrawApi: GET /withdraw/solana/config", () => {
  it("reads the enabled config and carries the initiating session identity", async () => {
    const { client, get } = fakeClient(CONFIG_ENABLED);
    const config = await createSolanaWithdrawApi(client, IDENTITY).getConfig();
    expect(get).toHaveBeenCalledWith("/withdraw/solana/config", {
      expectedSessionIdentity: IDENTITY,
    });
    expect(config).toEqual(CONFIG_ENABLED);
  });

  it("reads the disabled shape, where the rail fields are null (SEC-12)", async () => {
    const { client } = fakeClient(CONFIG_DISABLED);
    await expect(createSolanaWithdrawApi(client).getConfig()).resolves.toEqual(
      CONFIG_DISABLED,
    );
  });

  it("keeps active_withdrawal_id so the app can resume polling while paused", async () => {
    const paused = {
      ...CONFIG_ENABLED,
      enabled: false,
      unavailable_reason: "paused",
      active_withdrawal_id: WITHDRAWAL_ID,
    };
    const { client } = fakeClient(paused);
    await expect(createSolanaWithdrawApi(client).getConfig()).resolves.toEqual(
      paused,
    );
  });

  it.each([
    ["enabled without a cluster", { ...CONFIG_ENABLED, cluster: null }],
    ["an unknown cluster", { ...CONFIG_ENABLED, cluster: "testnet" }],
    [
      "an unknown unavailable reason",
      { ...CONFIG_DISABLED, unavailable_reason: "offline" },
    ],
    ["a numeric bound", { ...CONFIG_ENABLED, min_payout_atomic: 1000000 }],
    ["a malformed active id", { ...CONFIG_ENABLED, active_withdrawal_id: "x" }],
    ["enabled with a reason", { ...CONFIG_ENABLED, unavailable_reason: "paused" }],
    ["a non-object", "ok"],
  ])("refuses %s", async (_label, body) => {
    const { client } = fakeClient(body);
    await expect(createSolanaWithdrawApi(client).getConfig()).rejects.toBeInstanceOf(
      SolanaWithdrawResponseError,
    );
  });
});

describe("createSolanaWithdrawApi: POST /withdraw/solana/challenge", () => {
  it("posts exactly amount, currency and the case-sensitive recipient", async () => {
    const { client, post } = fakeClient(CHALLENGE);
    const controller = new AbortController();
    const challenge = await createSolanaWithdrawApi(client, IDENTITY).createChallenge(
      { amount: "100.00", currency: "THB", recipient: RECIPIENT },
      { signal: controller.signal },
    );
    expect(post).toHaveBeenCalledWith(
      "/withdraw/solana/challenge",
      { amount: "100.00", currency: "THB", recipient: RECIPIENT },
      undefined,
      { expectedSessionIdentity: IDENTITY, signal: controller.signal },
    );
    expect(challenge).toEqual(CHALLENGE);
    expect(challenge.recipient).toBe(RECIPIENT);
  });

  it("decodes the message whatever its base64 padding (none, =, ==)", async () => {
    const paddings = new Set<number>();
    for (const extra of ["", "x", "xy"]) {
      const lines = [...CONSENT_LINES.slice(0, 3), `Statement${extra}`];
      const message = consent(lines);
      paddings.add(message.length - message.replace(/=+$/, "").length);
      const { client } = fakeClient({ ...CHALLENGE, message });
      await expect(
        createSolanaWithdrawApi(client).createChallenge({
          amount: "100.00",
          currency: "THB",
          recipient: RECIPIENT,
        }),
      ).resolves.toMatchObject({ message });
    }
    expect([...paddings].sort()).toEqual([0, 1, 2]);
  });

  it("refuses an amount outside the §6.4 grammar before any request", async () => {
    const { client, post } = fakeClient(CHALLENGE);
    for (const amount of ["", "1.234", "01", "-1", "1e3", "12345678901"]) {
      await expect(
        createSolanaWithdrawApi(client).createChallenge({
          amount,
          currency: "THB",
          recipient: RECIPIENT,
        }),
      ).rejects.toThrow(/amount/);
    }
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a recipient that differs only by case",
      { ...CHALLENGE, recipient: RECIPIENT.toLowerCase() },
    ],
    ["a malformed challenge id", { ...CHALLENGE, challenge_id: "ABC" }],
    ["a malformed payout id", { ...CHALLENGE, payout_id: "c6" }],
    ["a message that is not base64", { ...CHALLENGE, message: "not base64!" }],
    ["an empty message", { ...CHALLENGE, message: "" }],
    // §10.3 app checks, before the confirm screen shows the quote.
    [
      "a message whose line 2 is another address",
      {
        ...CHALLENGE,
        message: consent([
          CONSENT_LINES[0],
          "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
          ...CONSENT_LINES.slice(2),
        ]),
      },
    ],
    [
      "a message whose line 2 differs only by case",
      {
        ...CHALLENGE,
        message: consent([
          CONSENT_LINES[0],
          RECIPIENT.toLowerCase(),
          ...CONSENT_LINES.slice(2),
        ]),
      },
    ],
    [
      "a message that is not printable ASCII",
      {
        ...CHALLENGE,
        message: consent([...CONSENT_LINES.slice(0, 3), "Withdraw ฿100", ""]),
      },
    ],
    [
      "a message over 1024 bytes",
      {
        ...CHALLENGE,
        message: consent([...CONSENT_LINES, "x".repeat(1024)]),
      },
    ],
    ["a zero TTL", { ...CHALLENGE, ttl_seconds: 0 }],
    [
      "a float amount",
      { ...CHALLENGE, quote: { ...CHALLENGE.quote, payout_amount_atomic: 2.67 } },
    ],
    [
      "a missing fx rate",
      {
        ...CHALLENGE,
        quote: {
          ...CHALLENGE.quote,
          fx: { ...CHALLENGE.quote.fx, thb_per_usd_e8: undefined },
        },
      },
    ],
  ])("refuses %s", async (_label, body) => {
    const { client } = fakeClient(body);
    await expect(
      createSolanaWithdrawApi(client).createChallenge({
        amount: "100.00",
        currency: "THB",
        recipient: RECIPIENT,
      }),
    ).rejects.toBeInstanceOf(SolanaWithdrawResponseError);
  });
});

describe("createSolanaWithdrawApi: POST /withdraw/solana/withdrawals", () => {
  const body = {
    challenge_id: CHALLENGE_ID,
    address: RECIPIENT,
    signed_message: "",
    signature: SIGNATURE,
  };

  it("sends Idempotency-Key solana-<challenge_id> and the four body fields", async () => {
    const { client, post } = fakeClient({ ...STATUS, reused: false });
    const result = await createSolanaWithdrawApi(client, IDENTITY).submitWithdrawal(
      body,
      `solana-${CHALLENGE_ID}`,
    );
    expect(post).toHaveBeenCalledWith(
      "/withdraw/solana/withdrawals",
      body,
      { "Idempotency-Key": `solana-${CHALLENGE_ID}` },
      { expectedSessionIdentity: IDENTITY },
    );
    expect(result).toEqual({ ...STATUS, reused: false });
  });

  it("reads a replay (reused: true) of a paid row", async () => {
    const { client } = fakeClient({ ...PAID, reused: true });
    await expect(
      createSolanaWithdrawApi(client).submitWithdrawal(
        body,
        solanaIdempotencyKey(CHALLENGE_ID),
      ),
    ).resolves.toEqual({ ...PAID, reused: true });
  });

  it("refuses a key that does not belong to the challenge, before any request", async () => {
    const { client, post } = fakeClient({ ...STATUS, reused: false });
    for (const key of [
      "",
      `solana-${WITHDRAWAL_ID}`,
      `SOLANA-${CHALLENGE_ID}`,
      CHALLENGE_ID,
    ]) {
      await expect(
        createSolanaWithdrawApi(client).submitWithdrawal(body, key),
      ).rejects.toThrow(/Idempotency-Key/);
    }
    expect(post).not.toHaveBeenCalled();
  });

  it("refuses a status without reused", async () => {
    const { client } = fakeClient(STATUS);
    await expect(
      createSolanaWithdrawApi(client).submitWithdrawal(
        body,
        solanaIdempotencyKey(CHALLENGE_ID),
      ),
    ).rejects.toBeInstanceOf(SolanaWithdrawResponseError);
  });
});

describe("createSolanaWithdrawApi: GET /withdraw/solana/withdrawals/:id", () => {
  it("reads the status object", async () => {
    const { client, get } = fakeClient(PAID);
    await expect(
      createSolanaWithdrawApi(client, IDENTITY).getWithdrawal(WITHDRAWAL_ID),
    ).resolves.toEqual(PAID);
    expect(get).toHaveBeenCalledWith(
      `/withdraw/solana/withdrawals/${WITHDRAWAL_ID}`,
      { expectedSessionIdentity: IDENTITY },
    );
  });

  it("refuses a malformed id before any request (§5.2)", async () => {
    const { client, get } = fakeClient(PAID);
    for (const id of ["", "CDDBBAD6DB231771BC0060BE", "../config", "1"]) {
      await expect(createSolanaWithdrawApi(client).getWithdrawal(id)).rejects.toThrow(
        /withdrawal id/,
      );
    }
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    ["a non-Solana Explorer URL", { ...PAID, explorer_url: "https://evil.example/tx" }],
    ["an unknown display state", { ...PAID, display_state: "done" }],
    ["an unknown claim state", { ...PAID, claim_state: "landed" }],
    ["a negative poll delay", { ...STATUS, next_poll_ms: -1 }],
    ["a mismatched id", { ...STATUS, withdrawal_id: CHALLENGE_ID }],
  ])("refuses %s", async (_label, body) => {
    const { client } = fakeClient(body);
    await expect(
      createSolanaWithdrawApi(client).getWithdrawal(WITHDRAWAL_ID),
    ).rejects.toBeInstanceOf(SolanaWithdrawResponseError);
  });
});

describe("normalizeSolanaWithdrawAmount", () => {
  it("returns the §6.4 decimal string without floats", () => {
    expect(normalizeSolanaWithdrawAmount(" 1,000.5 ")).toBe("1000.5");
    expect(normalizeSolanaWithdrawAmount("100")).toBe("100");
    expect(normalizeSolanaWithdrawAmount("0.01")).toBe("0.01");
  });

  it("returns null for anything outside the grammar", () => {
    for (const value of ["", "0", "0.00", "1.234", "abc", "1e2", "-5", "00.5"]) {
      expect(normalizeSolanaWithdrawAmount(value)).toBeNull();
    }
  });
});

describe("classifySolanaWithdrawError (contract v0 §7.2)", () => {
  const api = (status: number, code?: string, details?: Record<string, string>) =>
    new ApiError("x", status, code, undefined, undefined, details ? { details } : undefined);

  it.each([
    [api(0, "NETWORK_ERROR"), { kind: "network_uncertain" }],
    [api(502), { kind: "network_uncertain" }],
    [api(503, "SOLANA_OUTCOME_UNKNOWN", { withdrawal_id: WITHDRAWAL_ID }), { kind: "network_uncertain", withdrawalId: WITHDRAWAL_ID }],
    [api(409, "SOLANA_ACTIVE_CLAIM", { active_withdrawal_id: WITHDRAWAL_ID }), { kind: "active_claim", withdrawalId: WITHDRAWAL_ID }],
    [api(409, "SOLANA_ACTIVE_CLAIM"), { kind: "active_claim", withdrawalId: null }],
    [api(409, "SOLANA_CHALLENGE_CONSUMED"), { kind: "challenge_consumed" }],
    [api(410, "SOLANA_CHALLENGE_EXPIRED"), { kind: "expired" }],
    [api(404, "SOLANA_CHALLENGE_NOT_FOUND"), { kind: "new_challenge" }],
    [api(409, "SOLANA_QUOTE_CHANGED"), { kind: "new_challenge" }],
    [api(400, "SOLANA_ADDRESS_MISMATCH"), { kind: "new_challenge" }],
    [api(400, "SOLANA_SIGNATURE_INVALID"), { kind: "new_challenge" }],
    [api(404, "SOLANA_WITHDRAWAL_NOT_FOUND"), { kind: "withdrawal_not_found" }],
    [api(400, "SOLANA_RECIPIENT_INVALID"), { kind: "recipient_invalid" }],
    [api(409, "SOLANA_RECIPIENT_IN_USE"), { kind: "recipient_in_use" }],
    [api(409, "SOLANA_RECIPIENT_NOT_ALLOWED"), { kind: "recipient_in_use" }],
    [api(400, "SOLANA_INSUFFICIENT_BALANCE"), { kind: "insufficient_balance" }],
    [api(400, "SOLANA_AMOUNT_OUT_OF_RANGE", { reason: "below_minimum", min_payout_atomic: "1000000", max_payout_atomic: "5000000" }), { kind: "below_minimum", minPayoutAtomic: "1000000", maxPayoutAtomic: "5000000" }],
    [api(400, "SOLANA_AMOUNT_OUT_OF_RANGE", { reason: "above_maximum" }), { kind: "above_maximum" }],
    [api(400, "SOLANA_AMOUNT_OUT_OF_RANGE", { reason: "exceeds_u64" }), { kind: "above_maximum" }],
    [api(400, "SOLANA_AMOUNT_OUT_OF_RANGE", { reason: "fee_exceeds_amount" }), { kind: "fee_exceeds_amount" }],
    [api(400, "SOLANA_AMOUNT_OUT_OF_RANGE", { reason: "invalid_amount" }), { kind: "amount_invalid" }],
    [api(400, "SOLANA_AMOUNT_OUT_OF_RANGE"), { kind: "amount_invalid" }],
    [api(503, "SOLANA_RAIL_UNAVAILABLE", { unavailable_reason: "paused" }), { kind: "paused" }],
    [api(503, "SOLANA_RAIL_UNAVAILABLE", { unavailable_reason: "maintenance" }), { kind: "unavailable" }],
    [api(503, "SOLANA_RAIL_UNAVAILABLE", { unavailable_reason: "disabled" }), { kind: "unavailable" }],
    [api(503, "SOLANA_RAIL_UNAVAILABLE"), { kind: "unavailable" }],
    [api(503, "SOLANA_QUOTE_UNAVAILABLE"), { kind: "quote_unavailable" }],
    [api(409, "SOLANA_DAILY_LIMIT"), { kind: "daily_limit" }],
    [api(409, "SOLANA_CONFLICT"), { kind: "conflict" }],
    [api(403, "SOLANA_WALLET_FROZEN"), { kind: "wallet_frozen" }],
    [api(400, "SOLANA_CURRENCY_UNSUPPORTED"), { kind: "unavailable" }],
    [new ApiError("x", 429, "RATE_LIMITED", 12), { kind: "rate_limited", retryAfterSeconds: 12 }],
    [api(428), { kind: "terms_required" }],
    [api(401), { kind: "session_expired" }],
    [api(403, "PLAY_INTEGRITY_FAILED"), { kind: "play_integrity" }],
    [api(503, "PLAY_INTEGRITY_UNAVAILABLE"), { kind: "play_integrity" }],
  ])("%#: maps the refusal", (error, expected) => {
    expect(classifySolanaWithdrawError(error)).toMatchObject({
      ...expected,
      report: false,
    });
  });

  it.each([
    api(400, "SOLANA_IDEMPOTENCY_KEY_INVALID"),
    api(400, "SOLANA_INVALID_ID"),
    api(400, "SOLANA_SIGNED_MESSAGE_MISMATCH"),
    api(409, "IDEMPOTENCY_KEY_EFFECT_MISMATCH"),
    api(400),
    new SolanaWithdrawResponseError("config"),
    new Error("boom"),
  ])("%#: reports a bug class", (error) => {
    expect(classifySolanaWithdrawError(error)).toMatchObject({
      kind: "bug",
      report: true,
    });
  });
});
