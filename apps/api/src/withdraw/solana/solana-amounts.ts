/**
 * Exact amounts for the Solana USDC payout rail (contract v0 §6.1 to §6.5,
 * ticket #2987 / plan step A3).
 *
 * Every amount between the member's request and the onchain transfer is a
 * `bigint`: satang (`*_minor`) on the ledger side, USDC base units
 * (`*_atomic`, 6 decimals) on the chain side, and the FX rate as THB per
 * 1 USD times 10^8 (`thb_per_usd_e8`). No `number`, float, `Math.round` or
 * `toFixed` touches money here, with the one exception the contract names
 * (§6.5): values that existing code authors as 2-decimal `Number`s (the
 * FeeRate policy fee and the `checkWithdraw` balance) enter through
 * `solanaMinorFromLedgerThb`, the single float-to-integer boundary.
 *
 * Pure: no I/O, no clock, no environment reads. Configuration arrives as a
 * typed object keyed by the §7.10 names; parsing the environment is the rail
 * config module's job.
 */
import type { CountryRecord } from '@gogocash/contracts';
import {
  type WithdrawFeeRateLike,
  resolveWithdrawFeePreview,
  toWithdrawMinorUnits,
} from '../resolve-withdraw-fee';

/**
 * Who keeps the sub-satang remainder of the THB to USDC conversion (§6.3).
 * Recorded on every row as `solana_dust_policy`.
 */
export type SolanaDustPolicy =
  'member_keeps_remainder' | 'treasury_keeps_remainder';

/**
 * FOUNDER DECISION D4 IS OPEN (contract §6.3, §12 O1, §13 D-L1).
 *
 * The contract v0 default is that the member keeps the remainder: the ledger
 * deducts only the THB value actually sent plus the fee, never more than
 * requested. Ticket #2987 said "the dust stays with the treasury"; D-L1
 * supersedes that. If the founder flips D4, change this one constant: both
 * branches are implemented and specced in `convertSolanaThbToUsdc`. For THB at
 * any rate below 10,000 THB/USD both policies deduct identical satang.
 */
export const SOLANA_DEFAULT_DUST_POLICY: SolanaDustPolicy =
  'member_keeps_remainder';

/** Exclusive upper bound of a Solana `u64` (§6.4 `exceeds_u64`). */
export const SOLANA_U64_LIMIT = 2n ** 64n;

/**
 * `10^6` (USDC decimals) x `10^8` (rate scale) / `10^2` (satang), the constant
 * of `usdc_atomic = floor(net_minor x 10^12 / thb_per_usd_e8)` (§6.3).
 */
const SATANG_RATE_TO_ATOMIC = 10n ** 12n;

/** §6.4 amount grammar: THB, at most 10 integer digits and 2 decimals. */
const THB_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,9})(?:\.([0-9]{1,2}))?$/;

/** §6.1 wire form of a `bigint`: no sign, exponent, leading zero or separator. */
const UINT_PATTERN = /^(?:0|[1-9][0-9]*)$/;

/** `reason` of `400 SOLANA_AMOUNT_OUT_OF_RANGE`, in the §6.4 check order. */
export type SolanaAmountRefusalReason =
  | 'invalid_amount'
  | 'fee_exceeds_amount'
  | 'exceeds_u64'
  | 'below_minimum'
  | 'above_maximum';

/** The §7.10 amount and fee settings this module needs, already parsed. */
export interface SolanaAmountConfig {
  /** USDC base units; contract default 1000000 (1 USDC). */
  SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC: bigint;
  /** USDC base units; contract default 5000000 (5 USDC). */
  SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC: bigint;
  /** Satang; covers receipt rent plus transaction fees (§6.5). */
  SOLANA_WITHDRAW_FEE_FLOOR_MINOR: bigint;
  /** Satang; one USDC token account's rent (§6.5). */
  SOLANA_WITHDRAW_ATA_FEE_MINOR: bigint;
}

/**
 * Parses the request's gross THB `amount` into satang without floats (§6.4):
 * the integer part times 100, plus the fraction right-padded to 2 digits.
 * Returns null for anything outside the grammar (signs, exponents, spaces,
 * separators, leading zeros, a third decimal, non-strings). `"0"` parses to
 * `0n`; the caller refuses it as `invalid_amount`.
 */
export function parseSolanaThbAmountMinor(amount: unknown): bigint | null {
  if (typeof amount !== 'string') {
    return null;
  }
  const match = THB_AMOUNT_PATTERN.exec(amount);
  if (!match) {
    return null;
  }
  const [, whole, fraction = ''] = match;
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/**
 * Reads a stored or wire `bigint` (§6.1: `^(0|[1-9][0-9]*)$`). Returns null
 * for any other form, so a value that was not written by this rail is never
 * silently reinterpreted.
 */
export function parseSolanaUint(value: unknown): bigint | null {
  if (typeof value !== 'string' || !UINT_PATTERN.test(value)) {
    return null;
  }
  return BigInt(value);
}

/** Renders a non-negative `bigint` in the §6.1 decimal-string form. */
export function formatSolanaUint(value: bigint): string {
  if (value < 0n) {
    throw new RangeError('Solana amounts are never negative.');
  }
  return value.toString();
}

/**
 * The single permitted float-to-integer conversion on the Solana money path
 * (§6.1, §6.5): a THB value authored by existing code as a 2-decimal `Number`
 * (the FeeRate policy fee, or `checkWithdraw(userId).netAmountTHB`) becomes
 * satang through the bank lane's own `toWithdrawMinorUnits`. A result that is
 * not a safe integer (NaN, Infinity, beyond 2^53) throws instead of guessing.
 */
export function solanaMinorFromLedgerThb(value: number): bigint {
  const minor = toWithdrawMinorUnits(value, 'THB');
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError('THB value is not representable as exact satang.');
  }
  return BigInt(minor);
}

function assertNonNegative(value: bigint, name: string): void {
  if (value < 0n) {
    throw new RangeError(`${name} must not be negative.`);
  }
}

/** The §6.3 conversion result, all `bigint` except the policy label. */
export interface SolanaConversion {
  net_minor: bigint;
  payout_amount_atomic: bigint;
  /** THB value of what is sent, `ceil(atomic x rate / 10^12)`; `<= net_minor`. */
  value_minor: bigint;
  /** THB deducted from the ledger, including the fee; `<= requested_minor`. */
  deducted_minor: bigint;
  /** THB that stays in the member's ledger balance. */
  remainder_minor: bigint;
  dust_policy: SolanaDustPolicy;
}

/**
 * THB to USDC per §6.3. `usdc_atomic` is rounded down, so the treasury never
 * sends more than `net_minor` is worth at the quoted rate; what the ledger
 * deducts follows the dust policy.
 */
export function convertSolanaThbToUsdc(input: {
  requestedMinor: bigint;
  feeMinor: bigint;
  thbPerUsdE8: bigint;
  dustPolicy: SolanaDustPolicy;
}): SolanaConversion {
  const { requestedMinor, feeMinor, thbPerUsdE8, dustPolicy } = input;
  assertNonNegative(feeMinor, 'fee_minor');
  if (thbPerUsdE8 <= 0n) {
    throw new RangeError('thb_per_usd_e8 must be positive.');
  }
  const netMinor = requestedMinor - feeMinor;
  if (netMinor <= 0n) {
    throw new RangeError('net_minor must be positive (fee < requested).');
  }

  const payoutAmountAtomic = (netMinor * SATANG_RATE_TO_ATOMIC) / thbPerUsdE8;
  // Integer ceil(a / b) for a >= 0, b > 0.
  const valueMinor =
    (payoutAmountAtomic * thbPerUsdE8 + SATANG_RATE_TO_ATOMIC - 1n) /
    SATANG_RATE_TO_ATOMIC;

  let deductedMinor: bigint;
  switch (dustPolicy) {
    case 'member_keeps_remainder':
      deductedMinor = valueMinor + feeMinor;
      break;
    case 'treasury_keeps_remainder':
      deductedMinor = requestedMinor;
      break;
    default: {
      const unknownPolicy: never = dustPolicy;
      throw new Error(`Unknown Solana dust policy: ${String(unknownPolicy)}`);
    }
  }

  return {
    net_minor: netMinor,
    payout_amount_atomic: payoutAmountAtomic,
    value_minor: valueMinor,
    deducted_minor: deductedMinor,
    remainder_minor: requestedMinor - deductedMinor,
    dust_policy: dustPolicy,
  };
}

/**
 * The payout-amount checks of §6.4, in contract order: `< 2^64` before any
 * `u64` encode, then `>= min`, then `<= max`. A zero payout is always refused
 * (D-X10), whatever the configured minimum. The submit re-check calls this
 * with the configured bounds only (the onchain cap is not re-read there).
 */
export function checkSolanaPayoutAmountBounds(
  payoutAmountAtomic: bigint,
  bounds: { minPayoutAtomic: bigint; maxPayoutAtomic: bigint },
): Extract<
  SolanaAmountRefusalReason,
  'exceeds_u64' | 'below_minimum' | 'above_maximum'
> | null {
  if (payoutAmountAtomic >= SOLANA_U64_LIMIT) {
    return 'exceeds_u64';
  }
  if (payoutAmountAtomic < 1n || payoutAmountAtomic < bounds.minPayoutAtomic) {
    return 'below_minimum';
  }
  if (payoutAmountAtomic > bounds.maxPayoutAtomic) {
    return 'above_maximum';
  }
  return null;
}

export type SolanaFeeResult =
  | {
      ok: true;
      /** `max(policy, floor)`; the fee the member pays (§6.5). */
      fee_minor: bigint;
      /** Audit: the FeeRate policy fee (`solana_fee_policy_minor`). */
      fee_policy_minor: bigint;
      /** Audit: the floor that applied (`solana_fee_floor_minor`). */
      fee_floor_minor: bigint;
      /** The recipient ATA is absent and this member's one sponsorship is unused. */
      ata_sponsored: boolean;
    }
  | {
      ok: false;
      code: 'SOLANA_AMOUNT_OUT_OF_RANGE';
      reason: 'below_minimum' | 'fee_exceeds_amount';
    }
  | { ok: false; code: 'SOLANA_INSUFFICIENT_BALANCE' };

/**
 * The fee of §6.5: the existing bank-lane policy fee from
 * `resolveWithdrawFeePreview` (method `solana_usdc`, no coupon, no GoGoPass
 * benefit, no MyCashback companion), raised to the SOL-cost floor.
 *
 * `availableBalance` is `checkWithdraw(userId).netAmountTHB` exactly as that
 * returns it (major THB); the preview owns the comparison.
 */
export function resolveSolanaFee(input: {
  feeRate: WithdrawFeeRateLike;
  requestedMinor: bigint;
  availableBalance: number;
  market?: string;
  countries?: readonly CountryRecord[];
  recipientAtaAbsent: boolean;
  ataSponsorshipUsed: boolean;
  config: Pick<
    SolanaAmountConfig,
    'SOLANA_WITHDRAW_FEE_FLOOR_MINOR' | 'SOLANA_WITHDRAW_ATA_FEE_MINOR'
  >;
}): SolanaFeeResult {
  const { config, requestedMinor } = input;
  assertNonNegative(
    config.SOLANA_WITHDRAW_FEE_FLOOR_MINOR,
    'SOLANA_WITHDRAW_FEE_FLOOR_MINOR',
  );
  assertNonNegative(
    config.SOLANA_WITHDRAW_ATA_FEE_MINOR,
    'SOLANA_WITHDRAW_ATA_FEE_MINOR',
  );
  if (
    requestedMinor <= 0n ||
    requestedMinor > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new RangeError('requested_minor is out of range for the preview.');
  }

  const preview = resolveWithdrawFeePreview({
    feeRate: input.feeRate,
    // §6.5: the preview takes major units; the satang value is below 2^53 so
    // this division is the exact nearest double of a 2-decimal amount.
    amount: Number(requestedMinor) / 100,
    availableBalance: input.availableBalance,
    currency: 'THB',
    method: 'solana_usdc',
    market: input.market,
    countries: input.countries,
  });

  if (preview.ok === false) {
    switch (preview.reason) {
      case 'below_minimum':
        return {
          ok: false,
          code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
          reason: 'below_minimum',
        };
      case 'negative_receive':
        return {
          ok: false,
          code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
          reason: 'fee_exceeds_amount',
        };
      case 'insufficient_balance':
        return { ok: false, code: 'SOLANA_INSUFFICIENT_BALANCE' };
      default:
        // Coupon reasons: no coupon is ever passed, so reaching one is a bug.
        throw new Error(
          `Unexpected withdraw fee preview failure on the Solana rail: ${preview.reason}`,
        );
    }
  }
  if (preview.currency !== 'THB') {
    throw new Error('Solana rail fee preview must be quoted in THB.');
  }

  const feePolicyMinor = solanaMinorFromLedgerThb(preview.final_fee);
  const ataSponsored = input.recipientAtaAbsent && !input.ataSponsorshipUsed;
  const feeFloorMinor =
    config.SOLANA_WITHDRAW_FEE_FLOOR_MINOR +
    (input.recipientAtaAbsent && input.ataSponsorshipUsed
      ? config.SOLANA_WITHDRAW_ATA_FEE_MINOR
      : 0n);

  return {
    ok: true,
    fee_minor: feePolicyMinor > feeFloorMinor ? feePolicyMinor : feeFloorMinor,
    fee_policy_minor: feePolicyMinor,
    fee_floor_minor: feeFloorMinor,
    ata_sponsored: ataSponsored,
  };
}

export type SolanaPayoutQuoteResult =
  | ({
      ok: true;
      requested_minor: bigint;
      fee_minor: bigint;
      fee_policy_minor: bigint;
      fee_floor_minor: bigint;
      ata_sponsored: boolean;
    } & SolanaConversion)
  | {
      ok: false;
      code: 'SOLANA_AMOUNT_OUT_OF_RANGE';
      reason: SolanaAmountRefusalReason;
      /** §6.4: decimal strings so the app can show the allowed range. */
      min_payout_atomic: string;
      max_payout_atomic: string;
    }
  | { ok: false; code: 'SOLANA_INSUFFICIENT_BALANCE' };

/**
 * Challenge steps 3 (amount grammar) and 8 (amounts, §6.3 to §6.5) as one pure
 * function. The first failure wins, in this order: amount grammar and
 * `> 0`; the FeeRate preview (minimum, balance, negative receive); fee below
 * the amount after the floor; then the payout bounds of
 * `checkSolanaPayoutAmountBounds`, where the maximum is
 * `min(SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC, onchain max_per_claim)`.
 */
export function quoteSolanaPayoutAmounts(input: {
  /** The request body's `amount`, unparsed. */
  amount: unknown;
  feeRate: WithdrawFeeRateLike;
  /** `checkWithdraw(userId).netAmountTHB`, major THB. */
  availableBalance: number;
  market?: string;
  countries?: readonly CountryRecord[];
  recipientAtaAbsent: boolean;
  ataSponsorshipUsed: boolean;
  /** The effective rate from the FX quote (§6.6). */
  thbPerUsdE8: bigint;
  /** The vault's `max_per_claim`, read at `confirmed` during the challenge. */
  onchainMaxPerClaimAtomic: bigint;
  config: SolanaAmountConfig;
  dustPolicy?: SolanaDustPolicy;
}): SolanaPayoutQuoteResult {
  const { config } = input;
  if (config.SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC < 1n) {
    throw new RangeError('SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC must be >= 1.');
  }
  assertNonNegative(
    config.SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC,
    'SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC',
  );
  assertNonNegative(input.onchainMaxPerClaimAtomic, 'max_per_claim');

  const minPayoutAtomic = config.SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC;
  const maxPayoutAtomic =
    config.SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC < input.onchainMaxPerClaimAtomic
      ? config.SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC
      : input.onchainMaxPerClaimAtomic;
  const outOfRange = (
    reason: SolanaAmountRefusalReason,
  ): SolanaPayoutQuoteResult => ({
    ok: false,
    code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
    reason,
    min_payout_atomic: formatSolanaUint(minPayoutAtomic),
    max_payout_atomic: formatSolanaUint(maxPayoutAtomic),
  });

  const requestedMinor = parseSolanaThbAmountMinor(input.amount);
  if (requestedMinor === null || requestedMinor <= 0n) {
    return outOfRange('invalid_amount');
  }

  const fee = resolveSolanaFee({
    feeRate: input.feeRate,
    requestedMinor,
    availableBalance: input.availableBalance,
    market: input.market,
    countries: input.countries,
    recipientAtaAbsent: input.recipientAtaAbsent,
    ataSponsorshipUsed: input.ataSponsorshipUsed,
    config,
  });
  if (fee.ok === false) {
    return fee.code === 'SOLANA_INSUFFICIENT_BALANCE'
      ? fee
      : outOfRange(fee.reason);
  }
  if (fee.fee_minor >= requestedMinor) {
    return outOfRange('fee_exceeds_amount');
  }

  const conversion = convertSolanaThbToUsdc({
    requestedMinor,
    feeMinor: fee.fee_minor,
    thbPerUsdE8: input.thbPerUsdE8,
    dustPolicy: input.dustPolicy ?? SOLANA_DEFAULT_DUST_POLICY,
  });
  const boundsRefusal = checkSolanaPayoutAmountBounds(
    conversion.payout_amount_atomic,
    { minPayoutAtomic, maxPayoutAtomic },
  );
  if (boundsRefusal) {
    return outOfRange(boundsRefusal);
  }

  return {
    ok: true,
    requested_minor: requestedMinor,
    fee_minor: fee.fee_minor,
    fee_policy_minor: fee.fee_policy_minor,
    fee_floor_minor: fee.fee_floor_minor,
    ata_sponsored: fee.ata_sponsored,
    ...conversion,
  };
}
