import { isSolanaLatchSet } from './solana-halt-latch.service';
import type { SolanaRailConfig } from './solana-rail-config';

/**
 * #2991 — what the Solana admin routes return (contract v0 §7.3, "Admin row
 * view and GET rail body"). Pure.
 *
 * The row view never carries the signed wire bytes, the consent message, its
 * signature or its nonce, or the sender's lease owner. The rail body never
 * carries a secret, the RPC URL or a halt cause's key (the evidence is ids,
 * slots and observed onchain values only, §7.8). u64 values are decimal
 * strings and unknown values are `null`.
 */

type RowLike = Record<string, unknown>;

export interface SolanaAdminAttemptView {
  readonly n: number | null;
  readonly signature: string | null;
  readonly blockhash: string | null;
  readonly last_valid_block_height: string | null;
  readonly expires_at: number | null;
  readonly created_at: string | null;
  readonly broadcast_at: string | null;
  readonly outcome: string | null;
  readonly error_code: number | null;
  readonly error_name: string | null;
}

/** `GET withdrawals/:id`, and the success body of reverify and retry. */
export interface SolanaAdminRowView {
  readonly withdrawal_id: string;
  readonly user_id: string | null;
  readonly market: string | null;
  readonly cluster: string | null;
  readonly status: string | null;
  readonly claim_state: string | null;
  readonly hold_reason: string | null;
  readonly review_reason: string | null;
  readonly payout_id: string | null;
  readonly recipient: string | null;
  readonly amount_atomic: string | null;
  readonly deducted_minor: string | null;
  readonly fee_minor: string | null;
  readonly attempt_limit: number | null;
  readonly sim_retries: number | null;
  readonly lease_live: boolean;
  readonly attempts: SolanaAdminAttemptView[];
  readonly receipt_address: string | null;
  readonly signature: string | null;
  readonly landed_by_foreign_tx: boolean;
  readonly finalized_at: string | null;
  readonly released_at: string | null;
  readonly created_at: string | null;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const integer = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

const validDate = (value: unknown): Date | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;

const iso = (value: unknown): string | null =>
  validDate(value)?.toISOString() ?? null;

/** An ObjectId (or its hex string) as 24-hex text. */
const idText = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function attemptView(value: unknown): SolanaAdminAttemptView {
  const attempt = (value && typeof value === 'object' ? value : {}) as RowLike;
  return {
    n: integer(attempt.n),
    signature: text(attempt.signature),
    blockhash: text(attempt.blockhash),
    last_valid_block_height: text(attempt.last_valid_block_height),
    expires_at: integer(attempt.expires_at),
    created_at: iso(attempt.created_at),
    broadcast_at: iso(attempt.broadcast_at),
    outcome: text(attempt.outcome),
    error_code: integer(attempt.error_code),
    error_name: text(attempt.error_name),
  };
}

export function solanaAdminRowView(
  row: RowLike,
  now: Date,
): SolanaAdminRowView {
  const leaseUntil = validDate(row.solana_lease_until);
  return {
    withdrawal_id: String(row._id),
    user_id: idText(row.user_id),
    market: text(row.market),
    cluster: text(row.solana_cluster),
    status: text(row.status),
    claim_state: text(row.solana_claim_state),
    hold_reason: text(row.solana_hold_reason),
    review_reason: text(row.solana_review_reason),
    payout_id: text(row.solana_payout_id),
    recipient: text(row.solana_recipient),
    amount_atomic: text(row.solana_amount_atomic),
    deducted_minor: text(row.solana_deducted_minor),
    fee_minor: text(row.solana_fee_minor),
    attempt_limit: integer(row.solana_attempt_limit),
    sim_retries: integer(row.solana_sim_retries),
    lease_live: leaseUntil !== null && leaseUntil > now,
    attempts: Array.isArray(row.solana_attempts)
      ? row.solana_attempts.map(attemptView)
      : [],
    receipt_address: text(row.solana_receipt_address),
    signature: text(row.solana_signature),
    landed_by_foreign_tx: row.solana_landed_by_foreign_tx === true,
    finalized_at: iso(row.solana_finalized_at),
    released_at: iso(row.solana_released_at),
    created_at: iso(row.createdAt),
  };
}

/** One recorded halt cause as read (§7.8). */
export interface SolanaAdminLatchCause {
  readonly key: string;
  readonly reason: string;
  readonly at: Date;
  readonly set_by: string;
  readonly evidence: Record<string, unknown>;
}

/** The `solana_rail_state._id = 'halt'` document as read, or null. */
export interface SolanaAdminLatchRead {
  readonly halted?: boolean;
  readonly reason?: string;
  readonly at?: Date;
  readonly version?: number;
  readonly causes?: readonly SolanaAdminLatchCause[];
}

/** The watcher's last observation (§6.8), validated, as decimal strings. */
export interface SolanaAdminObservation {
  readonly observedAt: Date | null;
  readonly paused: boolean | null;
  readonly vaultBalanceAtomic: string | null;
  readonly feePayerLamports: string | null;
  readonly maxPerClaim: string | null;
  readonly maxPerDay: string | null;
  readonly currentDay: string | null;
  readonly claimedToday: string | null;
}

export type SolanaHeartbeatAges = Readonly<
  Record<
    'solana_sender' | 'solana_reconciler' | 'solana_watcher',
    number | null
  >
>;

export interface SolanaAdminRailViewInput {
  readonly config: SolanaRailConfig;
  /** `WITHDRAWAL_SETTLEMENTS_ENABLED` under the master switch, as the gates read it. */
  readonly settlements: boolean;
  /** Every reason the config is incomplete (names, never values). */
  readonly incomplete: readonly string[];
  readonly attested: boolean;
  readonly latch: SolanaAdminLatchRead | null;
  readonly observation: SolanaAdminObservation | null;
  /** Sum over the non-terminal rows; null when a row cannot be read exactly. */
  readonly outstandingAtomic: bigint | null;
  readonly needsReviewCount: number;
  readonly heartbeatAgeSeconds: SolanaHeartbeatAges;
}

export interface SolanaAdminRailView {
  readonly flags: {
    readonly enabled: boolean;
    readonly requests: boolean;
    readonly sender: boolean;
    readonly reconciler: boolean;
    readonly settlements: boolean;
  };
  readonly cluster: string | null;
  readonly program_id: string | null;
  readonly vault: string | null;
  readonly onchain_paused: boolean | null;
  readonly vault_balance_atomic: string | null;
  readonly fee_payer_lamports: string | null;
  readonly max_per_claim: string | null;
  readonly max_per_day: string | null;
  readonly day: number | null;
  readonly claimed_today: string | null;
  readonly outstanding_atomic: string | null;
  readonly needs_review_count: number;
  readonly latch: {
    readonly halted: boolean;
    readonly reason: string | null;
    readonly at: string | null;
    readonly version: number;
    readonly causes: {
      readonly reason: string;
      readonly at: string | null;
      readonly set_by: string;
      readonly evidence: Record<string, unknown>;
    }[];
  };
  readonly config: { readonly complete: boolean; readonly missing: string[] };
  readonly heartbeat_age_seconds: SolanaHeartbeatAges;
  readonly observed_at: string | null;
}

/** The program's i64 day number as a JSON integer, when it is a safe one. */
function dayNumber(value: string | null): number | null {
  if (value === null) return null;
  const day = Number(value);
  return Number.isSafeInteger(day) ? day : null;
}

export function solanaAdminRailView(
  input: SolanaAdminRailViewInput,
): SolanaAdminRailView {
  const { config, latch, observation } = input;
  // The gates' own fail-closed rule (§7.8): a document that does not say
  // `halted: false` is set, so this never shows clear while they are paused.
  const halted = isSolanaLatchSet(latch);
  return {
    flags: {
      enabled: config.brakes.enabled,
      requests: config.brakes.requests,
      sender: config.brakes.sender,
      reconciler: config.brakes.reconciler,
      settlements: input.settlements,
    },
    cluster: config.cluster,
    program_id: config.programId,
    vault: config.vault,
    onchain_paused: observation?.paused ?? null,
    vault_balance_atomic: observation?.vaultBalanceAtomic ?? null,
    fee_payer_lamports: observation?.feePayerLamports ?? null,
    max_per_claim: observation?.maxPerClaim ?? null,
    max_per_day: observation?.maxPerDay ?? null,
    day: dayNumber(observation?.currentDay ?? null),
    claimed_today: observation?.claimedToday ?? null,
    outstanding_atomic:
      input.outstandingAtomic === null
        ? null
        : input.outstandingAtomic.toString(),
    needs_review_count: input.needsReviewCount,
    latch: {
      halted,
      // `reason` and `at` describe the first cause since the latch was set.
      reason: halted ? (latch?.reason ?? null) : null,
      at: halted ? iso(latch?.at) : null,
      version: integer(latch?.version) ?? 0,
      causes: (latch?.causes ?? []).map((cause) => ({
        reason: cause.reason,
        at: iso(cause.at),
        set_by: cause.set_by,
        evidence: { ...cause.evidence },
      })),
    },
    config: {
      complete: input.attested && input.incomplete.length === 0,
      missing: [...input.incomplete],
    },
    heartbeat_age_seconds: { ...input.heartbeatAgeSeconds },
    observed_at: iso(observation?.observedAt),
  };
}
