import { formatUsdc } from '@gogocash/solana-cashback';

import { encodeBase58 } from './solana-base58';

/**
 * Pure checks of the Solana receipt watcher (contract v0 §9.3). No I/O: the
 * watcher service reads the chain and the database first and passes plain
 * values in. Every amount and counter is a `bigint`; nothing here converts
 * through `Number`.
 */

export interface SolanaVaultCounters {
  readonly claimCount: bigint;
  readonly totalClaimed: bigint;
}

/** Count and atomic-USDC sum of one group of `withdraws` rows. */
export interface SolanaRowTotals {
  readonly count: bigint;
  readonly sum: bigint;
}

export interface SolanaConservationInput {
  /** The vault counters read at `finalized`. */
  readonly observed: SolanaVaultCounters;
  /** The counters recorded when the watcher first saw the vault. */
  readonly baseline: SolanaVaultCounters;
  /**
   * Lower bound: `finalized` rows of the configured vault, read BEFORE the
   * vault. A row finalized after the vault read may have landed after its
   * slot, so it must not count against those counters.
   */
  readonly paid: SolanaRowTotals;
  /**
   * Upper bound: `finalized` plus `sending`, `submitted` and `needs_review`
   * rows, read AFTER the vault. A row leaves this set only once the chain
   * proves its payout never landed (or by being paid), so nothing that
   * landed by the vault's slot can be missing from it.
   */
  readonly paidAndInflight: SolanaRowTotals;
}

export type SolanaConservationBound =
  | 'amount_below_paid'
  | 'amount_above_paid_and_inflight'
  | 'count_below_paid'
  | 'count_above_paid_and_inflight';

export type SolanaConservationResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly violated: readonly SolanaConservationBound[];
    };

/**
 * §9.3 step 4:
 *
 *   Σpaid <= total_claimed - baseline_total_claimed <= Σpaid + Σinflight
 *   N_paid <= claim_count - baseline_claim_count   <= N_paid + N_inflight
 *
 * Above the upper bound, the chain paid something no row explains (a leaked
 * claim key, a bad upgrade). Below the lower bound, a row is marked paid that
 * the chain does not show. Either way the watcher cannot prove conservation.
 */
export function checkSolanaConservation(
  input: SolanaConservationInput,
): SolanaConservationResult {
  const { observed, baseline, paid, paidAndInflight } = input;
  const claimed = observed.totalClaimed - baseline.totalClaimed;
  const claims = observed.claimCount - baseline.claimCount;
  const violated: SolanaConservationBound[] = [];
  if (claimed < paid.sum) violated.push('amount_below_paid');
  if (claimed > paidAndInflight.sum) {
    violated.push('amount_above_paid_and_inflight');
  }
  if (claims < paid.count) violated.push('count_below_paid');
  if (claims > paidAndInflight.count) {
    violated.push('count_above_paid_and_inflight');
  }
  return violated.length === 0 ? { ok: true } : { ok: false, violated };
}

/** The §6.8 `expected_vault_config` fields, in contract order. */
export const SOLANA_VAULT_CONFIG_FIELDS = [
  'admin',
  'guardian',
  'claim_authority',
  'max_per_claim',
  'max_per_day',
] as const;

export type SolanaVaultConfigField =
  (typeof SOLANA_VAULT_CONFIG_FIELDS)[number];

/** Base58 keys as stored; caps as u64 decimal strings (§6.8). */
export type SolanaVaultConfigValues = Readonly<
  Record<SolanaVaultConfigField, string>
>;

/**
 * §9.3 step 1: the fields whose observed value differs from the expectation.
 * Exact string comparison: base58 is case-sensitive and the caps are in
 * their one canonical decimal form.
 */
export function diffSolanaVaultConfig(
  expected: SolanaVaultConfigValues,
  observed: SolanaVaultConfigValues,
): SolanaVaultConfigField[] {
  return SOLANA_VAULT_CONFIG_FIELDS.filter(
    (field) => expected[field] !== observed[field],
  );
}

/** A classic SPL Token account is exactly 165 bytes (Token-2022 is refused). */
const SPL_TOKEN_ACCOUNT_SIZE = 165;
const SPL_TOKEN_STATE_OFFSET = 108;

export interface SplTokenAccount {
  readonly mint: string;
  readonly owner: string;
  readonly amount: bigint;
  readonly frozen: boolean;
}

/**
 * The fields of a classic SPL Token account the watcher reads (mint at 0,
 * owner at 32, amount u64 LE at 64, state at 108), or null when the bytes are
 * not an initialized classic token account. The caller checks the owning
 * program.
 */
export function decodeSplTokenAccount(
  data: Uint8Array,
): SplTokenAccount | null {
  if (data.length !== SPL_TOKEN_ACCOUNT_SIZE) return null;
  const state = data[SPL_TOKEN_STATE_OFFSET];
  // 0 = uninitialized, 1 = initialized, 2 = frozen.
  if (state !== 1 && state !== 2) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    mint: encodeBase58(data.subarray(0, 32)),
    owner: encodeBase58(data.subarray(32, 64)),
    amount: view.getBigUint64(64, true),
    frozen: state === 2,
  };
}

const LAMPORTS_PER_SOL = 1_000_000_000n;

/** A reader's SOL figure for an alert, e.g. 1500000000n -> "1.5". */
export function formatSolanaLamports(lamports: bigint): string {
  const whole = lamports / LAMPORTS_PER_SOL;
  const fraction = (lamports % LAMPORTS_PER_SOL)
    .toString()
    .padStart(9, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/**
 * The figures of an `ops.solana.vault_low` or `ops.solana.fee_payer_low`
 * email (§9.1 step 2, §9.3 step 7). The watcher and the sender's holds
 * (`SolanaRailAlerts.balanceLow`) raise them under one daily occurrence id,
 * so whichever raises first must carry the same rows. A balance that could
 * not be read is left out rather than shown as zero.
 */
export function solanaBalanceAlertFigures(
  kind: 'vault_low' | 'fee_payer_low',
  balance: bigint | null,
  threshold: bigint,
): { amount?: string; currency?: string; threshold: string } {
  const format = kind === 'vault_low' ? formatUsdc : formatSolanaLamports;
  const currency = kind === 'vault_low' ? 'USDC' : 'SOL';
  return {
    ...(balance === null ? {} : { amount: format(balance), currency }),
    threshold: `${format(threshold)} ${currency}`,
  };
}
