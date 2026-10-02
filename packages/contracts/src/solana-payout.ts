/**
 * Solana USDC payout rail vocabulary (contract v0, mygogocash/gogocash-public
 * `docs/CONTRACT.md`; ticket #2984, plan A0).
 *
 * WHY THIS EXISTS: the app and the admin need the rail's method id, cluster
 * pins, mints and claim states, but must not pull in @solana/kit (contract
 * D-M5). The API's security checks do not use this file: contract section 5.4
 * puts the one strict base58 implementation in the SDK, which the API loads
 * from the vendored `@gogocash/solana-cashback` package. This copy is for
 * shape checks and display only, and `solana-payout.contract-parity.spec.ts`
 * (apps/api) fails the build if any value or validator verdict here drifts
 * from the vendored SDK.
 *
 * Everything here is append-only under the contract's versioning rules: a
 * value changes only with a new signed contract tag and a re-vendor.
 */

/** Withdraw method id of the Solana USDC rail. */
export const SOLANA_PAYOUT_METHOD_ID = "solana_usdc" as const;
export type SolanaPayoutMethodId = typeof SOLANA_PAYOUT_METHOD_ID;

/** Cluster keys used by the contract, the manifest, the API and the DB (section 2.1). */
export const SOLANA_CLUSTERS = ["devnet", "mainnet"] as const;
export type SolanaCluster = (typeof SOLANA_CLUSTERS)[number];

export function isSolanaCluster(value: unknown): value is SolanaCluster {
  return value === "devnet" || value === "mainnet";
}

/** `getGenesisHash` per cluster; the cluster identity check (section 2.1). */
export const SOLANA_GENESIS_HASHES: Readonly<Record<SolanaCluster, string>> = {
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
};

/** USDC mint per cluster, classic SPL Token only (section 2.3). */
export const SOLANA_USDC_MINTS: Readonly<Record<SolanaCluster, string>> = {
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
};

/** 1 USDC = 10^6 atomic units (section 2.3). */
export const SOLANA_USDC_DECIMALS = 6;

// ---------------------------------------------------------------------------
// Strict base58 (section 5.4)
// ---------------------------------------------------------------------------

/** Decoded byte lengths section 5.4 defines: 32 for addresses, 64 for signatures. */
export type SolanaBase58ByteLength = 32 | 64;

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_PATTERN = /^[1-9A-HJ-NP-Za-km-z]+$/;

function base58LengthRange(byteLength: number): readonly [number, number] | null {
  if (byteLength === 32) return [32, 44];
  if (byteLength === 64) return [64, 88];
  return null;
}

/** Bitcoin-alphabet decode; each leading "1" is one zero byte. Input is pre-validated. */
function decodeBase58(value: string): Uint8Array {
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;
  const littleEndian: number[] = [];
  for (let i = zeros; i < value.length; i += 1) {
    let carry = BASE58_ALPHABET.indexOf(value[i] ?? "");
    for (let j = 0; j < littleEndian.length; j += 1) {
      carry += (littleEndian[j] ?? 0) * 58;
      littleEndian[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      littleEndian.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + littleEndian.length);
  for (let k = 0; k < littleEndian.length; k += 1) {
    out[out.length - 1 - k] = littleEndian[k] ?? 0;
  }
  return out;
}

/** Bitcoin-alphabet encode; each leading zero byte is one "1". */
function encodeBase58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const littleEndian: number[] = [];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i] ?? 0;
    for (let j = 0; j < littleEndian.length; j += 1) {
      carry += (littleEndian[j] ?? 0) * 256;
      littleEndian[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      littleEndian.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeros);
  for (let k = littleEndian.length - 1; k >= 0; k -= 1) {
    out += BASE58_ALPHABET[littleEndian[k] ?? 0];
  }
  return out;
}

/**
 * `isStrictBase58(s, n)` of contract section 5.4: true only if `value` is a
 * string of base58 alphabet characters (no whitespace, no `0 O I l`), its
 * length is in the encodable range for `byteLength`, it decodes to exactly
 * `byteLength` bytes, and those bytes re-encode to the identical string.
 * Never trims, case-folds or otherwise normalizes the input.
 */
export function isStrictSolanaBase58(
  value: unknown,
  byteLength: SolanaBase58ByteLength,
): boolean {
  if (typeof value !== "string" || !BASE58_PATTERN.test(value)) return false;
  const range = base58LengthRange(byteLength);
  if (range === null || value.length < range[0] || value.length > range[1]) {
    return false;
  }
  const bytes = decodeBase58(value);
  return bytes.length === byteLength && encodeBase58(bytes) === value;
}

// ---------------------------------------------------------------------------
// Claim states (sections 8.1 and 8.3)
// ---------------------------------------------------------------------------

/** `solana_claim_state`, the rail's own state machine, in contract order. */
export const SOLANA_CLAIM_STATES = [
  "reserved",
  "sending",
  "submitted",
  "needs_review",
  "finalized",
  "released",
] as const;
export type SolanaClaimState = (typeof SOLANA_CLAIM_STATES)[number];

/** Member-facing state, computed on read and never stored (section 8.3). */
export type SolanaDisplayState = "processing" | "paid" | "cancelled";

/** Ledger `status` a claim state implies (section 8.3). */
export type SolanaLedgerStatus = "pending" | "paid" | "rejected";

/** What the claim state means for the member's balance (section 8.3). */
export type SolanaBalanceEffect = "reserved" | "settled" | "released";

export type SolanaClaimStateDisplay = {
  readonly displayState: SolanaDisplayState;
  readonly ledgerStatus: SolanaLedgerStatus;
  readonly balance: SolanaBalanceEffect;
  /** Section 8.1: only `finalized` and `released` are terminal. */
  readonly terminal: boolean;
};

/** Contract section 8.3, row by row. */
export const SOLANA_CLAIM_STATE_DISPLAY: Readonly<
  Record<SolanaClaimState, SolanaClaimStateDisplay>
> = {
  reserved: { displayState: "processing", ledgerStatus: "pending", balance: "reserved", terminal: false },
  sending: { displayState: "processing", ledgerStatus: "pending", balance: "reserved", terminal: false },
  submitted: { displayState: "processing", ledgerStatus: "pending", balance: "reserved", terminal: false },
  needs_review: { displayState: "processing", ledgerStatus: "pending", balance: "reserved", terminal: false },
  finalized: { displayState: "paid", ledgerStatus: "paid", balance: "settled", terminal: true },
  released: { displayState: "cancelled", ledgerStatus: "rejected", balance: "released", terminal: true },
};

/** `paid_by` written with ledger `paid` on `finalized` (section 8.3). */
export const SOLANA_PAID_BY = "system:solana_reconciler" as const;

/**
 * `rejection_reason` written with ledger `rejected` on `released`, and only
 * with the release proof (section 8.3, T15).
 */
export const SOLANA_RELEASE_REJECTION_REASON = "solana_release_proven" as const;

export function isSolanaClaimState(value: unknown): value is SolanaClaimState {
  return (SOLANA_CLAIM_STATES as readonly unknown[]).includes(value);
}

/**
 * Display state for a stored claim state, or `null` for anything that is not
 * an exact contract state. A read never invents a state: the caller decides
 * how to show an unknown value.
 */
export function solanaClaimDisplayState(
  value: unknown,
): SolanaDisplayState | null {
  return isSolanaClaimState(value)
    ? SOLANA_CLAIM_STATE_DISPLAY[value].displayState
    : null;
}

/**
 * Solana USDC payout rail, contract v0 (gogocash-public `docs/CONTRACT.md`).
 *
 * Stable `code` values in the rail's `{ statusCode, code, message }` error
 * bodies: every code of §7.2 (member routes) and §7.3 (admin refusals), plus
 * the reused `IDEMPOTENCY_KEY_EFFECT_MISMATCH`. The API spreads this list into
 * the global exception filter's allowlist, so a coded refusal reaches the
 * client with its code. Clients branch on `code`, never on `message`.
 *
 * The validated extras of §7 part (b) (`reason`, `unavailable_reason`,
 * `active_withdrawal_id`, ...) pass through a separate per-code, per-field
 * check in the API filter (`solana-withdraw-error-extras.ts`); a code here
 * alone never lets an extra field through.
 */
export const SOLANA_WITHDRAW_ERROR_CODES = [
  // §7.2, member routes.
  "SOLANA_CURRENCY_UNSUPPORTED",
  "SOLANA_AMOUNT_OUT_OF_RANGE",
  "SOLANA_INSUFFICIENT_BALANCE",
  "SOLANA_RECIPIENT_INVALID",
  "SOLANA_IDEMPOTENCY_KEY_INVALID",
  "SOLANA_INVALID_ID",
  "SOLANA_ADDRESS_MISMATCH",
  "SOLANA_SIGNED_MESSAGE_MISMATCH",
  "SOLANA_SIGNATURE_INVALID",
  "SOLANA_CHALLENGE_NOT_FOUND",
  "SOLANA_WITHDRAWAL_NOT_FOUND",
  "SOLANA_ACTIVE_CLAIM",
  "SOLANA_RECIPIENT_IN_USE",
  "SOLANA_RECIPIENT_NOT_ALLOWED",
  "SOLANA_DAILY_LIMIT",
  "SOLANA_QUOTE_CHANGED",
  "SOLANA_CHALLENGE_CONSUMED",
  "SOLANA_CONFLICT",
  "SOLANA_CHALLENGE_EXPIRED",
  "SOLANA_RAIL_UNAVAILABLE",
  "SOLANA_QUOTE_UNAVAILABLE",
  "SOLANA_OUTCOME_UNKNOWN",
  "SOLANA_RELEASE_NOT_PROVABLE",
  "SOLANA_WALLET_FROZEN",
  // §7.3, admin refusals.
  "SOLANA_ADMIN_REASON_INVALID",
  "SOLANA_ALLOWLIST_WALLET_INVALID",
  "SOLANA_ALLOWLIST_ENTRY_NOT_FOUND",
  "SOLANA_ALLOWLIST_ENTRY_EXISTS",
  "SOLANA_ADMIN_STATE_CONFLICT",
  "SOLANA_ADMIN_ACK_MISMATCH",
  "SOLANA_LATCH_NOT_SET",
  // §7.2: the existing code constant, reused by the rail's replay rule.
  "IDEMPOTENCY_KEY_EFFECT_MISMATCH",
] as const;
export type SolanaWithdrawErrorCode =
  (typeof SOLANA_WITHDRAW_ERROR_CODES)[number];
