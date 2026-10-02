import type { SolanaWithdrawErrorCode } from '@gogocash/contracts';

/**
 * Solana USDC rail, contract v0 §7 part (b): the per-code extras passthrough
 * of `SanitisedExceptionFilter`.
 *
 * Each rail code may carry only the extra fields its row in §7.2 or §7.3
 * lists, and each value is validated before it is copied. A value that fails
 * validation is dropped, never passed raw. Every other field on the
 * exception body (a wallet, a recipient, a stack, a raw provider message) is
 * dropped by the filter as before, so none of these fields can carry a wallet
 * address or free text to the client.
 */

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;
/** §7: u64 decimal string grammar. */
const U64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const U64_MAX = 18_446_744_073_709_551_615n;

/** §7.1, D-A2: the three member-facing values; internal causes are logged. */
const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  'disabled',
  'paused',
  'maintenance',
]);

/** §8.1 claim states. */
const CLAIM_STATES: ReadonlySet<string> = new Set([
  'reserved',
  'sending',
  'submitted',
  'needs_review',
  'finalized',
  'released',
]);

/** §6.4: the `SOLANA_AMOUNT_OUT_OF_RANGE` reasons. */
const AMOUNT_REASONS: ReadonlySet<string> = new Set([
  'invalid_amount',
  'fee_exceeds_amount',
  'exceeds_u64',
  'below_minimum',
  'above_maximum',
]);

/** §7.3: the only names, in the only order, `failed_conditions` may list. */
const FAILED_CONDITION_ORDER: readonly string[] = [
  'mainnet_release_disabled',
  'deployment_mismatch',
  'wire_decode_mismatch',
  'P1_genesis_mismatch',
  'P2_blockhash_still_valid',
  'P3_expiry_not_passed',
  'P4_signature_succeeded',
  'P5_receipt_present',
];

type ExtraValidator = (value: unknown) => unknown;

function oneOf(allowed: ReadonlySet<string>): ExtraValidator {
  return (value) =>
    typeof value === 'string' && allowed.has(value) ? value : undefined;
}

function exactly(allowed: string): ExtraValidator {
  return (value) => (value === allowed ? value : undefined);
}

function objectIdHex(value: unknown): string | undefined {
  return typeof value === 'string' && OBJECT_ID_HEX.test(value)
    ? value
    : undefined;
}

function u64Decimal(value: unknown): string | undefined {
  return typeof value === 'string' &&
    U64_DECIMAL.test(value) &&
    BigInt(value) <= U64_MAX
    ? value
    : undefined;
}

/** Non-empty, known names only, no repeats, in the §7.3 order. */
function failedConditions(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  let previous = -1;
  for (const name of value) {
    const index =
      typeof name === 'string' ? FAILED_CONDITION_ORDER.indexOf(name) : -1;
    if (index <= previous) return undefined;
    previous = index;
  }
  return [...(value as string[])];
}

/** The extras of each §7.2 and §7.3 row; a code not listed carries none. */
const EXTRAS_BY_CODE: Partial<
  Record<SolanaWithdrawErrorCode, Readonly<Record<string, ExtraValidator>>>
> = {
  SOLANA_AMOUNT_OUT_OF_RANGE: {
    reason: oneOf(AMOUNT_REASONS),
    min_payout_atomic: u64Decimal,
    max_payout_atomic: u64Decimal,
  },
  SOLANA_ADDRESS_MISMATCH: { reason: exactly('consent_address_mismatch') },
  SOLANA_SIGNED_MESSAGE_MISMATCH: {
    reason: exactly('consent_message_mismatch'),
  },
  SOLANA_SIGNATURE_INVALID: { reason: exactly('consent_signature_invalid') },
  SOLANA_ACTIVE_CLAIM: { active_withdrawal_id: objectIdHex },
  SOLANA_CHALLENGE_CONSUMED: { reason: exactly('consent_already_used') },
  SOLANA_CHALLENGE_EXPIRED: { reason: exactly('consent_expired') },
  SOLANA_RAIL_UNAVAILABLE: { unavailable_reason: oneOf(UNAVAILABLE_REASONS) },
  SOLANA_OUTCOME_UNKNOWN: { withdrawal_id: objectIdHex },
  SOLANA_RELEASE_NOT_PROVABLE: { failed_conditions: failedConditions },
  SOLANA_ADMIN_STATE_CONFLICT: { claim_state: oneOf(CLAIM_STATES) },
};

/**
 * The validated extras for `code`, read from the exception body. Empty for a
 * code that is not a rail code or whose row lists no extra.
 */
export function solanaWithdrawErrorExtras(
  code: string,
  body: object,
): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(EXTRAS_BY_CODE, code)) return {};
  const rules = EXTRAS_BY_CODE[code as SolanaWithdrawErrorCode];
  if (!rules) return {};
  const source = body as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [field, validate] of Object.entries(rules)) {
    if (!Object.prototype.hasOwnProperty.call(source, field)) continue;
    const value = validate(source[field]);
    if (value !== undefined) out[field] = value;
  }
  return out;
}
