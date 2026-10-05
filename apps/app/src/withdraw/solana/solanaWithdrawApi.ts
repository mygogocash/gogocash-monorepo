import { ApiError, type MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { isAcceptableConsentMessage } from "@mobile/solana/mobileWallet.nativeFactory";

/**
 * Member routes of the Solana USDC withdraw rail (#2997, contract v0 §7.1).
 *
 * Wire types keep the contract's snake_case names so a field can never be
 * mapped to the wrong one. Every value is validated on the way in:
 * - money is a decimal string (`*_minor` THB satang, `*_atomic` USDC base
 *   units), never a number;
 * - addresses and signatures are base58, compared case-sensitively and never
 *   lowercased (§5.5). Strict base58 is the server's job (§10.5); the app only
 *   checks the alphabet and length so it can render and compare;
 * - signed bytes are standard padded base64.
 */

export type SolanaCluster = "devnet" | "mainnet";
export type SolanaUnavailableReason = "disabled" | "paused" | "maintenance";
export type SolanaClaimState =
  | "reserved"
  | "sending"
  | "submitted"
  | "needs_review"
  | "finalized"
  | "released";
/** §8.3: computed by the server from the claim state, never stored. */
export type SolanaDisplayState = "processing" | "paid" | "cancelled";

export type SolanaWithdrawConfig = Readonly<{
  enabled: boolean;
  unavailable_reason: SolanaUnavailableReason | null;
  cluster: SolanaCluster | null;
  program_id: string | null;
  usdc_mint: string | null;
  siws_domain: string | null;
  siws_uri: string | null;
  ledger_currency: string;
  min_payout_atomic: string | null;
  max_payout_atomic: string | null;
  active_withdrawal_id: string | null;
}>;

export type SolanaChallengeRequest = Readonly<{
  /** Gross THB as a §6.4 decimal string, e.g. "100.00". */
  amount: string;
  /** Must equal GET config `ledger_currency`. */
  currency: string;
  /** Base58 wallet address, exactly as the wallet returned it. */
  recipient: string;
}>;

export type SolanaQuoteFx = Readonly<{
  source: string;
  raw: string;
  /** THB per 1 USD, times 10^8 (§6.1). */
  thb_per_usd_e8: string;
  spread_bps: number;
  as_of: string;
}>;

export type SolanaQuote = Readonly<{
  ledger_currency: string;
  requested_minor: string;
  fee_minor: string;
  net_minor: string;
  value_minor: string;
  deducted_minor: string;
  remainder_minor: string;
  dust_policy: string;
  payout_amount_atomic: string;
  fx: SolanaQuoteFx;
}>;

export type SolanaChallenge = Readonly<{
  challenge_id: string;
  withdrawal_id: string;
  payout_id: string;
  cluster: SolanaCluster;
  program_id: string;
  usdc_mint: string;
  recipient: string;
  recipient_token_account: string;
  ata_sponsored: boolean;
  quote: SolanaQuote;
  /** Standard base64 of the exact consent bytes; passed to MWA untouched. */
  message: string;
  ttl_seconds: number;
  issued_at: string;
  expiration_time: string;
}>;

export type SolanaWithdrawalSubmitRequest = Readonly<{
  challenge_id: string;
  address: string;
  /** "" or the standard base64 of bytes that byte-equal the message. */
  signed_message: string;
  /** Base58 of the last 64 bytes the wallet returned. */
  signature: string;
}>;

export type SolanaWithdrawalStatus = Readonly<{
  withdrawal_id: string;
  status: string;
  claim_state: SolanaClaimState;
  display_state: SolanaDisplayState;
  cluster: SolanaCluster;
  recipient: string;
  payout_amount_atomic: string;
  ledger_currency: string;
  deducted_minor: string;
  fee_minor: string;
  receipt_address: string | null;
  signature: string | null;
  explorer_url: string | null;
  created_at: string;
  finalized_at: string | null;
  next_poll_ms: number | null;
}>;

export type SolanaWithdrawalSubmitResult = SolanaWithdrawalStatus &
  Readonly<{ reused: boolean }>;

export type SolanaWithdrawBaseClient = {
  get<TResponse = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

/** A 2xx body that does not match the contract. Never carries the body. */
export class SolanaWithdrawResponseError extends Error {
  constructor(public readonly route: string) {
    super(`Unexpected Solana withdraw response: ${route}`);
    this.name = "SolanaWithdrawResponseError";
  }
}

const ID_PATTERN = /^[0-9a-f]{24}$/;
const IDEMPOTENCY_KEY_PATTERN = /^solana-[0-9a-f]{24}$/;
const PAYOUT_ID_PATTERN = /^[0-9a-f]{64}$/;
const DECIMAL_PATTERN = /^(0|[1-9][0-9]*)$/;
const BASE58_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/;
const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** §6.4: THB, at most 10 integer digits and 2 decimals. */
const AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/;
const EXPLORER_PREFIX = "https://explorer.solana.com/";
const CLAIM_STATES: readonly SolanaClaimState[] = [
  "reserved",
  "sending",
  "submitted",
  "needs_review",
  "finalized",
  "released",
];
const DISPLAY_STATES: readonly SolanaDisplayState[] = [
  "processing",
  "paid",
  "cancelled",
];
const UNAVAILABLE_REASONS: readonly SolanaUnavailableReason[] = [
  "disabled",
  "paused",
  "maintenance",
];

export function isSolanaWithdrawalId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/** §7.4: the key is single-use per challenge. */
export function solanaIdempotencyKey(challengeId: string): string {
  if (!ID_PATTERN.test(challengeId)) {
    throw new Error("A Solana challenge id is required for the Idempotency-Key");
  }
  return `solana-${challengeId}`;
}

/**
 * The §6.4 amount string the challenge expects, from what the member typed.
 * Thousands separators and surrounding spaces are dropped; no float is ever
 * involved. A zero amount is refused (requested_minor must be > 0).
 */
export function normalizeSolanaWithdrawAmount(input: string): string | null {
  const value = input.replace(/[\s,]/g, "");
  if (!AMOUNT_PATTERN.test(value)) return null;
  return /[1-9]/.test(value) ? value : null;
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Standard padded base64 to bytes, for a value BASE64_PATTERN already
 * accepted. Pure JS: the MWA encoding helpers load only on Android.
 */
function decodeStandardBase64(value: string): Uint8Array {
  const body = value.replace(/=+$/, "");
  const bytes = new Uint8Array(Math.floor((body.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of body) {
    buffer = (buffer << 6) | BASE64_ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[index] = (buffer >> bits) & 0xff;
      index += 1;
    }
  }
  return bytes;
}

type Fields = Record<string, unknown>;

function objectOf(value: unknown): Fields | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

const isString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;
const isDecimal = (value: unknown): value is string =>
  typeof value === "string" && DECIMAL_PATTERN.test(value);
const isBase58 = (value: unknown): value is string =>
  typeof value === "string" && BASE58_PATTERN.test(value);
const isCluster = (value: unknown): value is SolanaCluster =>
  value === "devnet" || value === "mainnet";
const isNullOr = <T>(value: unknown, guard: (v: unknown) => v is T) =>
  value === null || guard(value);
const isIsoTime = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

function parseConfig(body: unknown): SolanaWithdrawConfig {
  const fail = () => new SolanaWithdrawResponseError("config");
  const raw = objectOf(body);
  if (!raw || typeof raw.enabled !== "boolean") throw fail();
  const reason = raw.unavailable_reason;
  if (
    raw.enabled
      ? reason !== null
      : !UNAVAILABLE_REASONS.includes(reason as SolanaUnavailableReason)
  ) {
    throw fail();
  }
  if (
    !isNullOr(raw.cluster, isCluster) ||
    !isNullOr(raw.program_id, isBase58) ||
    !isNullOr(raw.usdc_mint, isBase58) ||
    !isNullOr(raw.siws_domain, isString) ||
    !isNullOr(raw.siws_uri, isString) ||
    !isString(raw.ledger_currency) ||
    !isNullOr(raw.min_payout_atomic, isDecimal) ||
    !isNullOr(raw.max_payout_atomic, isDecimal) ||
    !(
      raw.active_withdrawal_id === null ||
      (typeof raw.active_withdrawal_id === "string" &&
        ID_PATTERN.test(raw.active_withdrawal_id))
    )
  ) {
    throw fail();
  }
  if (
    raw.enabled &&
    (raw.cluster === null ||
      raw.siws_domain === null ||
      raw.siws_uri === null ||
      raw.min_payout_atomic === null ||
      raw.max_payout_atomic === null)
  ) {
    throw fail();
  }
  return {
    enabled: raw.enabled,
    unavailable_reason: reason as SolanaUnavailableReason | null,
    cluster: raw.cluster as SolanaCluster | null,
    program_id: raw.program_id as string | null,
    usdc_mint: raw.usdc_mint as string | null,
    siws_domain: raw.siws_domain as string | null,
    siws_uri: raw.siws_uri as string | null,
    ledger_currency: raw.ledger_currency,
    min_payout_atomic: raw.min_payout_atomic as string | null,
    max_payout_atomic: raw.max_payout_atomic as string | null,
    active_withdrawal_id: raw.active_withdrawal_id as string | null,
  };
}

function parseQuote(body: unknown): SolanaQuote | null {
  const raw = objectOf(body);
  const fx = objectOf(raw?.fx);
  if (!raw || !fx) return null;
  const decimals = [
    "requested_minor",
    "fee_minor",
    "net_minor",
    "value_minor",
    "deducted_minor",
    "remainder_minor",
    "payout_amount_atomic",
  ] as const;
  if (
    !isString(raw.ledger_currency) ||
    !isString(raw.dust_policy) ||
    decimals.some((name) => !isDecimal(raw[name])) ||
    !isString(fx.source) ||
    !isString(fx.raw) ||
    !isDecimal(fx.thb_per_usd_e8) ||
    fx.thb_per_usd_e8 === "0" ||
    typeof fx.spread_bps !== "number" ||
    !Number.isInteger(fx.spread_bps) ||
    !isIsoTime(fx.as_of)
  ) {
    return null;
  }
  return {
    ledger_currency: raw.ledger_currency,
    requested_minor: raw.requested_minor as string,
    fee_minor: raw.fee_minor as string,
    net_minor: raw.net_minor as string,
    value_minor: raw.value_minor as string,
    deducted_minor: raw.deducted_minor as string,
    remainder_minor: raw.remainder_minor as string,
    dust_policy: raw.dust_policy,
    payout_amount_atomic: raw.payout_amount_atomic as string,
    fx: {
      source: fx.source,
      raw: fx.raw,
      thb_per_usd_e8: fx.thb_per_usd_e8,
      spread_bps: fx.spread_bps,
      as_of: fx.as_of,
    },
  };
}

function parseChallenge(
  body: unknown,
  request: SolanaChallengeRequest,
): SolanaChallenge {
  const fail = () => new SolanaWithdrawResponseError("challenge");
  const raw = objectOf(body);
  const quote = parseQuote(raw?.quote);
  if (
    !raw ||
    !quote ||
    typeof raw.challenge_id !== "string" ||
    !ID_PATTERN.test(raw.challenge_id) ||
    typeof raw.withdrawal_id !== "string" ||
    !ID_PATTERN.test(raw.withdrawal_id) ||
    typeof raw.payout_id !== "string" ||
    !PAYOUT_ID_PATTERN.test(raw.payout_id) ||
    !isCluster(raw.cluster) ||
    !isBase58(raw.program_id) ||
    !isBase58(raw.usdc_mint) ||
    // §5.5 case-sensitive: the challenge is for exactly this wallet.
    raw.recipient !== request.recipient ||
    !isBase58(raw.recipient_token_account) ||
    typeof raw.ata_sponsored !== "boolean" ||
    !isString(raw.message) ||
    !BASE64_PATTERN.test(raw.message) ||
    // §10.3 app checks, before the confirm screen shows this quote: printable
    // ASCII, at most 1024 bytes, line 2 is the recipient. Session B checks
    // the same bytes again before signing.
    !isAcceptableConsentMessage(
      decodeStandardBase64(raw.message),
      request.recipient,
    ) ||
    typeof raw.ttl_seconds !== "number" ||
    !Number.isInteger(raw.ttl_seconds) ||
    raw.ttl_seconds <= 0 ||
    !isIsoTime(raw.issued_at) ||
    !isIsoTime(raw.expiration_time)
  ) {
    throw fail();
  }
  return {
    challenge_id: raw.challenge_id,
    withdrawal_id: raw.withdrawal_id,
    payout_id: raw.payout_id,
    cluster: raw.cluster,
    program_id: raw.program_id,
    usdc_mint: raw.usdc_mint,
    recipient: raw.recipient as string,
    recipient_token_account: raw.recipient_token_account,
    ata_sponsored: raw.ata_sponsored,
    quote,
    message: raw.message,
    ttl_seconds: raw.ttl_seconds,
    issued_at: raw.issued_at,
    expiration_time: raw.expiration_time,
  };
}

function parseStatus(
  body: unknown,
  route: string,
  expectedId: string | null,
): SolanaWithdrawalStatus {
  const fail = () => new SolanaWithdrawResponseError(route);
  const raw = objectOf(body);
  if (
    !raw ||
    typeof raw.withdrawal_id !== "string" ||
    !ID_PATTERN.test(raw.withdrawal_id) ||
    (expectedId !== null && raw.withdrawal_id !== expectedId) ||
    !isString(raw.status) ||
    !CLAIM_STATES.includes(raw.claim_state as SolanaClaimState) ||
    !DISPLAY_STATES.includes(raw.display_state as SolanaDisplayState) ||
    !isCluster(raw.cluster) ||
    !isBase58(raw.recipient) ||
    !isDecimal(raw.payout_amount_atomic) ||
    !isString(raw.ledger_currency) ||
    !isDecimal(raw.deducted_minor) ||
    !isDecimal(raw.fee_minor) ||
    !isNullOr(raw.receipt_address, isBase58) ||
    !isNullOr(raw.signature, isBase58) ||
    !(
      raw.explorer_url === null ||
      (typeof raw.explorer_url === "string" &&
        raw.explorer_url.startsWith(EXPLORER_PREFIX))
    ) ||
    !isIsoTime(raw.created_at) ||
    !isNullOr(raw.finalized_at, isIsoTime) ||
    !(
      raw.next_poll_ms === null ||
      (typeof raw.next_poll_ms === "number" &&
        Number.isInteger(raw.next_poll_ms) &&
        raw.next_poll_ms > 0)
    )
  ) {
    throw fail();
  }
  return {
    withdrawal_id: raw.withdrawal_id,
    status: raw.status,
    claim_state: raw.claim_state as SolanaClaimState,
    display_state: raw.display_state as SolanaDisplayState,
    cluster: raw.cluster,
    recipient: raw.recipient,
    payout_amount_atomic: raw.payout_amount_atomic,
    ledger_currency: raw.ledger_currency,
    deducted_minor: raw.deducted_minor,
    fee_minor: raw.fee_minor,
    receipt_address: raw.receipt_address as string | null,
    signature: raw.signature as string | null,
    explorer_url: raw.explorer_url as string | null,
    created_at: raw.created_at,
    finalized_at: raw.finalized_at as string | null,
    next_poll_ms: raw.next_poll_ms as number | null,
  };
}

export type SolanaWithdrawApi = ReturnType<typeof createSolanaWithdrawApi>;

export function createSolanaWithdrawApi(
  client: SolanaWithdrawBaseClient,
  expectedSessionIdentity?: MobileSessionIdentity,
) {
  const options = (signal?: AbortSignal): MobileApiRequestOptions => ({
    ...(expectedSessionIdentity ? { expectedSessionIdentity } : {}),
    ...(signal ? { signal } : {}),
  });

  return {
    async getConfig(): Promise<SolanaWithdrawConfig> {
      return parseConfig(
        await client.get<unknown>("/withdraw/solana/config", options()),
      );
    },

    async createChallenge(
      request: SolanaChallengeRequest,
      requestOptions?: { signal?: AbortSignal },
    ): Promise<SolanaChallenge> {
      if (!AMOUNT_PATTERN.test(request.amount)) {
        throw new Error("createChallenge requires a §6.4 amount string");
      }
      const body = {
        amount: request.amount,
        currency: request.currency,
        recipient: request.recipient,
      };
      return parseChallenge(
        await client.post<unknown>(
          "/withdraw/solana/challenge",
          body,
          undefined,
          options(requestOptions?.signal),
        ),
        body,
      );
    },

    async submitWithdrawal(
      request: SolanaWithdrawalSubmitRequest,
      idempotencyKey: string,
    ): Promise<SolanaWithdrawalSubmitResult> {
      if (
        !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey) ||
        idempotencyKey !== `solana-${request.challenge_id}`
      ) {
        throw new Error(
          "submitWithdrawal requires the Idempotency-Key solana-<challenge_id>",
        );
      }
      const response = await client.post<unknown>(
        "/withdraw/solana/withdrawals",
        {
          challenge_id: request.challenge_id,
          address: request.address,
          signed_message: request.signed_message,
          signature: request.signature,
        },
        { "Idempotency-Key": idempotencyKey },
        options(),
      );
      const reused = objectOf(response)?.reused;
      if (typeof reused !== "boolean") {
        throw new SolanaWithdrawResponseError("withdrawals");
      }
      return { ...parseStatus(response, "withdrawals", null), reused };
    },

    async getWithdrawal(withdrawalId: string): Promise<SolanaWithdrawalStatus> {
      if (!ID_PATTERN.test(withdrawalId)) {
        throw new Error("getWithdrawal requires a 24-hex withdrawal id");
      }
      return parseStatus(
        await client.get<unknown>(
          `/withdraw/solana/withdrawals/${withdrawalId}`,
          options(),
        ),
        "withdrawal",
        withdrawalId,
      );
    },
  };
}

export type SolanaWithdrawFailure =
  | { kind: "network_uncertain"; report: false; withdrawalId: string | null }
  | { kind: "active_claim"; report: false; withdrawalId: string | null }
  | {
      kind:
        | "below_minimum"
        | "above_maximum"
        | "amount_invalid"
        | "fee_exceeds_amount";
      report: false;
      minPayoutAtomic: string | null;
      maxPayoutAtomic: string | null;
    }
  | { kind: "rate_limited"; report: false; retryAfterSeconds: number | null }
  | {
      kind:
        | "challenge_consumed"
        | "expired"
        | "new_challenge"
        | "withdrawal_not_found"
        | "recipient_invalid"
        | "recipient_in_use"
        | "insufficient_balance"
        | "paused"
        | "unavailable"
        | "quote_unavailable"
        | "daily_limit"
        | "conflict"
        | "wallet_frozen"
        | "terms_required"
        | "session_expired"
        | "play_integrity";
      report: false;
    }
  | { kind: "bug"; report: true; code: string | null };

export type SolanaWithdrawFailureKind = SolanaWithdrawFailure["kind"];

const simple = (
  kind: Extract<SolanaWithdrawFailure, { report: false }>["kind"],
): SolanaWithdrawFailure => ({ kind, report: false }) as SolanaWithdrawFailure;

/**
 * §7.2: branch on `code`, never on `message`. A transport failure or a 5xx
 * without a code may have committed, so it is "network_uncertain": the app
 * polls the pre-allocated withdrawal and repeats the submit with the SAME
 * Idempotency-Key and body (§7.4).
 */
export function classifySolanaWithdrawError(
  error: unknown,
): SolanaWithdrawFailure {
  if (!(error instanceof ApiError)) {
    return {
      kind: "bug",
      report: true,
      code: error instanceof SolanaWithdrawResponseError ? "INVALID_RESPONSE" : null,
    };
  }
  const details = error.details ?? {};
  switch (error.code) {
    case "SOLANA_OUTCOME_UNKNOWN":
      return {
        kind: "network_uncertain",
        report: false,
        withdrawalId: details.withdrawal_id ?? null,
      };
    case "SOLANA_ACTIVE_CLAIM":
      return {
        kind: "active_claim",
        report: false,
        withdrawalId: details.active_withdrawal_id ?? null,
      };
    case "SOLANA_CHALLENGE_CONSUMED":
      return simple("challenge_consumed");
    case "SOLANA_CHALLENGE_EXPIRED":
      return simple("expired");
    case "SOLANA_CHALLENGE_NOT_FOUND":
    case "SOLANA_QUOTE_CHANGED":
    case "SOLANA_ADDRESS_MISMATCH":
    case "SOLANA_SIGNATURE_INVALID":
      return simple("new_challenge");
    case "SOLANA_WITHDRAWAL_NOT_FOUND":
      return simple("withdrawal_not_found");
    case "SOLANA_RECIPIENT_INVALID":
      return simple("recipient_invalid");
    case "SOLANA_RECIPIENT_IN_USE":
    case "SOLANA_RECIPIENT_NOT_ALLOWED":
      return simple("recipient_in_use");
    case "SOLANA_INSUFFICIENT_BALANCE":
      return simple("insufficient_balance");
    case "SOLANA_AMOUNT_OUT_OF_RANGE": {
      // §6.4 reasons. below_minimum may come from the FeeRate THB minimum
      // as well as the USDC bound, so the copy never names one of them.
      const kind =
        details.reason === "below_minimum"
          ? "below_minimum"
          : details.reason === "above_maximum" ||
              details.reason === "exceeds_u64"
            ? "above_maximum"
            : details.reason === "fee_exceeds_amount"
              ? "fee_exceeds_amount"
              : "amount_invalid";
      return {
        kind,
        report: false,
        minPayoutAtomic: details.min_payout_atomic ?? null,
        maxPayoutAtomic: details.max_payout_atomic ?? null,
      };
    }
    case "SOLANA_RAIL_UNAVAILABLE":
      return simple(
        details.unavailable_reason === "paused" ? "paused" : "unavailable",
      );
    case "SOLANA_CURRENCY_UNSUPPORTED":
      return simple("unavailable");
    case "SOLANA_QUOTE_UNAVAILABLE":
      return simple("quote_unavailable");
    case "SOLANA_DAILY_LIMIT":
      return simple("daily_limit");
    case "SOLANA_CONFLICT":
      return simple("conflict");
    case "SOLANA_WALLET_FROZEN":
      return simple("wallet_frozen");
    case "PLAY_INTEGRITY_FAILED":
    case "PLAY_INTEGRITY_REQUIRED":
    case "PLAY_INTEGRITY_UNAVAILABLE":
      return simple("play_integrity");
    case "RATE_LIMITED":
      return {
        kind: "rate_limited",
        report: false,
        retryAfterSeconds: error.retryAfterSeconds ?? null,
      };
    default:
      break;
  }
  if (error.status === 0 || error.status >= 500) {
    return { kind: "network_uncertain", report: false, withdrawalId: null };
  }
  if (error.status === 401) return simple("session_expired");
  if (error.status === 428) return simple("terms_required");
  if (error.status === 429) {
    return {
      kind: "rate_limited",
      report: false,
      retryAfterSeconds: error.retryAfterSeconds ?? null,
    };
  }
  // IDEMPOTENCY_KEY_INVALID, INVALID_ID, SIGNED_MESSAGE_MISMATCH, the
  // effect-hash mismatch and any code-less 400 are bugs (§7.2).
  return { kind: "bug", report: true, code: error.code ?? null };
}
