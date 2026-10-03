import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';

import {
  Withdraw,
  type SolanaWithdrawAttempt,
} from '../schemas/withdraw.schema';
import type {
  SolanaClaimState,
  SolanaHoldReason,
  SolanaReviewReason,
} from './solana-claim-state';

/**
 * Every write the Solana sender, reconciler and admin actions make to a
 * `withdraws` row (contract v0 §7.3, §8.2, §9.1, §9.2). Each transition is
 * ONE compare-and-set on `{_id, solana_claim_state: <from>, ...conditions}`;
 * callers decide the transition with the pure `transitionSolanaClaim` first,
 * after every chain read, so no RPC call ever runs inside a write here.
 *
 * `runTransaction` is the rail's single transaction site, listed in
 * docs/migration/tx-sites.md: `finalize` (T9 and T12) runs in it, so the
 * ledger move `pending` → `paid` and its `appendRequired 'withdraw.solana_paid'`
 * audit row commit together or not at all, and so do the admin actions (#2991:
 * T13, T14 and `rail/resume`), whose state change and `appendRequired` audit
 * row share one session.
 *
 * `solana_attempts` is append-only and each attempt's `outcome` only moves
 * forward (§8.2 notes): outcome updates match the attempt by `n` and by an
 * outcome that is not yet terminal, so a stale read can never move one back.
 */

/** Sender lease length (§9.1 step 1). */
export const SOLANA_LEASE_MS = 120_000;

/** `paid_by` of a finalized row (§8.3). */
export const SOLANA_PAID_BY = 'system:solana_reconciler';

/** Audit action of the paid transition (§9.2). */
export const SOLANA_PAID_ACTION = 'withdraw.solana_paid';

export type SolanaAttemptOutcome = SolanaWithdrawAttempt['outcome'];

/** Outcomes only the reconciler writes, and after which nothing moves (§9.2). */
const TERMINAL_ATTEMPT_OUTCOMES: readonly SolanaAttemptOutcome[] = [
  'dead',
  'landed',
  'failed',
];

/** The fields of a `withdraws` row the loops read (a lean projection). */
export interface SolanaClaimRow {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  /** Launch market, denormalised from the user (§6.7): the admin scope. */
  market?: string;
  status?: string;
  method?: string;
  amount_net?: number;
  currency?: string;
  createdAt?: Date;
  solana_cluster?: string;
  solana_genesis_hash?: string;
  solana_program_id?: string;
  solana_mint?: string;
  solana_vault?: string;
  solana_vault_token_account?: string;
  solana_recipient?: string;
  solana_recipient_token_account?: string;
  solana_receipt_address?: string;
  solana_payout_id?: string;
  solana_amount_atomic?: string;
  solana_deducted_minor?: string;
  solana_fee_minor?: string;
  /** BSON binary: a Buffer, or the driver's Binary from a lean read. */
  solana_consent_message?: unknown;
  solana_consent_signature?: string;
  solana_consent_nonce?: string;
  solana_consent_domain?: string;
  solana_consent_uri?: string;
  solana_consent_issued_at_ms?: number;
  solana_consent_expiration_ms?: number;
  solana_claim_state?: SolanaClaimState;
  solana_lease_owner?: string;
  solana_lease_until?: Date;
  solana_next_attempt_at?: Date;
  solana_hold_reason?: string;
  solana_review_reason?: string;
  solana_attempts?: SolanaWithdrawAttempt[];
  solana_attempt_limit?: number;
  solana_sim_retries?: number;
  solana_receipt_seen_at?: Date;
  solana_slot_active?: boolean;
  solana_signature?: string;
  solana_landed_slot?: string;
  solana_finalized_at?: Date;
  solana_landed_by_foreign_tx?: boolean;
  solana_released_at?: Date;
}

/**
 * The bytes of a BSON binary field as a lean read returns it: a Buffer, a
 * Uint8Array, or the driver's `Binary` (whose `buffer` may carry spare
 * capacity past `position`). Null when the value is none of these.
 */
export function solanaBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'object' && value !== null && 'buffer' in value) {
    const { buffer, position } = value as {
      buffer?: unknown;
      position?: unknown;
    };
    if (buffer instanceof Uint8Array) {
      return typeof position === 'number' && Number.isSafeInteger(position)
        ? buffer.subarray(0, position)
        : buffer;
    }
  }
  return null;
}

/** One forward move of an attempt's `outcome`, by attempt number. */
export interface SolanaAttemptOutcomeChange {
  readonly n: number;
  readonly outcome: 'dead' | 'landed' | 'failed';
  readonly errorCode?: number | null;
  readonly errorName?: string | null;
}

export interface SolanaFinalizeInput {
  readonly id: Types.ObjectId;
  /** The state the reconciler (or watcher) read: T9 from `submitted`, else T12. */
  readonly from: 'reserved' | 'sending' | 'submitted' | 'needs_review';
  readonly finalizedAt: Date;
  /** Context slot of the landing (own attempt) or of the receipt read (foreign). */
  readonly landedSlot: bigint;
  /** The attempt with a finalized success; null when the receipt is foreign. */
  readonly signature: string | null;
  readonly foreign: boolean;
  readonly outcomes: readonly SolanaAttemptOutcomeChange[];
  /** Loop recorded as the audit actor, e.g. `solana_reconciler`. */
  readonly actor: string;
}

export interface SolanaFinalizedRow {
  readonly _id: Types.ObjectId;
  readonly user_id: Types.ObjectId;
  readonly amount_net?: number;
  readonly currency?: string;
  readonly method?: string;
  readonly createdAt?: Date;
}

export type SolanaFinalizeResult =
  | { readonly applied: true; readonly row: SolanaFinalizedRow }
  | { readonly applied: false };

/** T14 (#2991, §8.2): bound to the row the admin action assessed. */
export interface SolanaRetryInput {
  readonly id: Types.ObjectId;
  /** The stored review reason the caller found retryable. */
  readonly reviewReason: string;
  /** The payout id the admin acknowledged, equal to the stored one. */
  readonly payoutId: string;
  /** The `k` attempts the caller saw, every one dead. */
  readonly attemptCount: number;
  readonly now: Date;
  readonly session: ClientSession;
}

/** `GET rail` (#2991, §7.3): totals over the non-terminal rows. */
export interface SolanaRailTotals {
  /** Sum of `solana_amount_atomic`; null when a row cannot be read exactly. */
  readonly outstandingAtomic: bigint | null;
  readonly needsReviewCount: number;
}

/** The ledger surface the loops use. Specs substitute an in-memory one. */
export interface SolanaClaimLedger {
  findDueReserved(input: {
    readonly cluster: 'devnet' | 'mainnet';
    readonly vault: string;
    readonly now: Date;
    readonly limit: number;
  }): Promise<SolanaClaimRow[]>;
  findReconcilable(input: {
    readonly now: Date;
    readonly limit: number;
  }): Promise<SolanaClaimRow[]>;
  /**
   * One Solana row by id, for the watcher's T12 (#2990): the reconciler
   * re-reads it before its own chain reads. Null when absent or not Solana.
   */
  findClaim(id: Types.ObjectId): Promise<SolanaClaimRow | null>;
  /** T2. The leased row, or null when the CAS was lost. */
  lease(input: {
    readonly id: Types.ObjectId;
    readonly owner: string;
    readonly now: Date;
  }): Promise<SolanaClaimRow | null>;
  /** T3: back to `reserved` with a hold (or none) and a next attempt time. */
  hold(input: {
    readonly id: Types.ObjectId;
    readonly owner: string;
    readonly holdReason: SolanaHoldReason | null;
    readonly nextAttemptAt: Date;
    readonly incrementSimRetries?: boolean;
  }): Promise<boolean>;
  /**
   * T4: pushes the attempt and moves to `submitted` in one CAS on the lease
   * owner and an unexpired lease, with `{w: 'majority', j: true}`. True only
   * when acknowledged; the caller broadcasts only then.
   */
  persistAttempt(input: {
    readonly id: Types.ObjectId;
    readonly owner: string;
    readonly now: Date;
    readonly attempt: SolanaWithdrawAttempt;
  }): Promise<boolean>;
  /** T5: receipt seen at `confirmed` (or `already_claimed` in simulation). */
  receiptSeen(input: {
    readonly id: Types.ObjectId;
    readonly owner: string;
    readonly now: Date;
  }): Promise<boolean>;
  /** T6: a send-time check needs a human. */
  sendReview(input: {
    readonly id: Types.ObjectId;
    readonly owner: string;
    readonly reviewReason: SolanaReviewReason;
  }): Promise<boolean>;
  /** §9.1 step 7: `persisted` → `broadcast` | `send_unknown` | `preflight_rejected`. */
  recordSendOutcome(input: {
    readonly id: Types.ObjectId;
    readonly n: number;
    readonly outcome: 'broadcast' | 'send_unknown' | 'preflight_rejected';
    readonly at: Date;
    readonly errorCode?: number | null;
    readonly errorName?: string | null;
  }): Promise<boolean>;
  /**
   * T7 (`submitted`) or T8 (`reserved`) for a `sending` row past its lease.
   * With `session`, inside the caller's transaction (admin T13, #2991); so
   * for the two below.
   */
  leaseExpired(input: {
    readonly id: Types.ObjectId;
    readonly now: Date;
    readonly attemptCount: number;
    readonly to: 'submitted' | 'reserved';
    readonly session?: ClientSession;
  }): Promise<boolean>;
  /** T10 (`reserved`) or T11 (`needs_review`) once every attempt is dead. */
  attemptsDead(input: {
    readonly id: Types.ObjectId;
    readonly attemptCount: number;
    readonly outcomes: readonly SolanaAttemptOutcomeChange[];
    readonly to: 'reserved' | 'needs_review';
    readonly holdReason: SolanaHoldReason | null;
    readonly reviewReason: SolanaReviewReason | null;
    readonly nextAttemptAt: Date;
    readonly session?: ClientSession;
  }): Promise<boolean>;
  /** T11 for a reconciler finding: mismatch, inconsistent RPC, deployment. */
  reconcileReview(input: {
    readonly id: Types.ObjectId;
    readonly attemptCount: number;
    readonly outcomes: readonly SolanaAttemptOutcomeChange[];
    readonly reviewReason: SolanaReviewReason;
    readonly session?: ClientSession;
  }): Promise<boolean>;
  /** Outcome moves with no state change (§9.2 "Attempt outcomes"). */
  updateAttemptOutcomes(input: {
    readonly id: Types.ObjectId;
    readonly outcomes: readonly SolanaAttemptOutcomeChange[];
  }): Promise<void>;
  /** T9 / T12 in one transaction with the audit row (§8.3, §9.2). */
  finalize(input: SolanaFinalizeInput): Promise<SolanaFinalizeResult>;
  /**
   * T9 / T12 and its `withdraw.solana_paid` audit row inside the caller's
   * transaction (admin reverify, #2991). Null when the CAS is lost.
   */
  finalizeInSession(
    input: SolanaFinalizeInput,
    session: ClientSession,
  ): Promise<SolanaFinalizedRow | null>;
  /** T14 inside the caller's transaction (#2991). False when the CAS is lost. */
  retry(input: SolanaRetryInput): Promise<boolean>;
  /**
   * Runs `work` in the rail's one transaction (`{w: 'majority', j: true}`).
   * The driver may run `work` more than once; it must start clean each time.
   * No chain call may run inside it.
   */
  runTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T>;
  /** `GET rail` totals (#2991): outstanding amount and needs_review count. */
  railTotals(): Promise<SolanaRailTotals>;
}

/** §8.1: the states that hold a reservation (`solana_slot_active: true`). */
const NON_TERMINAL_STATES: readonly SolanaClaimState[] = [
  'reserved',
  'sending',
  'submitted',
  'needs_review',
];
/** §9.2: "dead" means `dead` or `failed` for T14 (and T10, T11, T15). */
const DEAD_ATTEMPT_OUTCOMES: readonly SolanaAttemptOutcome[] = [
  'dead',
  'failed',
];
const PAYOUT_ATOMIC = /^[1-9][0-9]{0,19}$/;
const U64_MAX = 2n ** 64n - 1n;

const LEASE_FIELDS = { solana_lease_owner: 1, solana_lease_until: 1 } as const;

/**
 * `$set` paths and `arrayFilters` for forward-only attempt outcome moves.
 * Identifiers are `a0`, `a1`, ...: one per attempt, matched by `n` and by an
 * outcome that is not terminal yet.
 */
function attemptOutcomeUpdate(
  outcomes: readonly SolanaAttemptOutcomeChange[],
): {
  set: Record<string, unknown>;
  arrayFilters: Record<string, unknown>[];
} {
  const set: Record<string, unknown> = {};
  const arrayFilters: Record<string, unknown>[] = [];
  outcomes.forEach((change, index) => {
    const id = `a${index}`;
    set[`solana_attempts.$[${id}].outcome`] = change.outcome;
    if (change.errorCode !== undefined) {
      set[`solana_attempts.$[${id}].error_code`] = change.errorCode;
    }
    if (change.errorName !== undefined) {
      set[`solana_attempts.$[${id}].error_name`] = change.errorName;
    }
    arrayFilters.push({
      [`${id}.n`]: change.n,
      [`${id}.outcome`]: { $nin: TERMINAL_ATTEMPT_OUTCOMES },
    });
  });
  return { set, arrayFilters };
}

/** Binds a write to the attempt set the caller assessed (`k` attempts). */
function attemptCountFilter(attemptCount: number): Record<string, unknown> {
  return { [`solana_attempts.${attemptCount}`]: { $exists: false } };
}

/** The caller's transaction session, when it passed one. */
function sessionOption(session: ClientSession | undefined): {
  session?: ClientSession;
} {
  return session ? { session } : {};
}

@Injectable()
export class SolanaLedgerTransitions implements SolanaClaimLedger {
  constructor(
    @InjectModel(Withdraw.name)
    private readonly withdraws: Model<Withdraw>,
    @InjectConnection()
    private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
  ) {}

  async findDueReserved(input: {
    cluster: 'devnet' | 'mainnet';
    vault: string;
    now: Date;
    limit: number;
  }): Promise<SolanaClaimRow[]> {
    return (await this.withdraws
      .find({
        method: 'solana_usdc',
        // A row refunded by any other path is never signed, whatever its
        // claim state says (§8.3: every active claim state is `pending`).
        status: 'pending',
        solana_claim_state: 'reserved',
        // Missing or null counts as due: a row is created due (T1).
        solana_next_attempt_at: { $not: { $gt: input.now } },
        solana_cluster: input.cluster,
        solana_vault: input.vault,
      })
      .sort({ solana_next_attempt_at: 1, _id: 1 })
      .limit(input.limit)
      .lean()
      .exec()) as unknown as SolanaClaimRow[];
  }

  async findReconcilable(input: {
    now: Date;
    limit: number;
  }): Promise<SolanaClaimRow[]> {
    return (await this.withdraws
      .find({
        method: 'solana_usdc',
        $or: [
          { solana_claim_state: 'submitted' },
          {
            solana_claim_state: 'sending',
            solana_lease_until: { $not: { $gt: input.now } },
          },
        ],
      })
      .sort({ solana_next_attempt_at: 1, _id: 1 })
      .limit(input.limit)
      .lean()
      .exec()) as unknown as SolanaClaimRow[];
  }

  async findClaim(id: Types.ObjectId): Promise<SolanaClaimRow | null> {
    return (await this.withdraws
      .findOne({ _id: id, method: 'solana_usdc' })
      .lean()
      .exec()) as unknown as SolanaClaimRow | null;
  }

  async lease(input: {
    id: Types.ObjectId;
    owner: string;
    now: Date;
  }): Promise<SolanaClaimRow | null> {
    const row = await this.withdraws
      .findOneAndUpdate(
        {
          _id: input.id,
          method: 'solana_usdc',
          status: 'pending',
          solana_claim_state: 'reserved',
          solana_next_attempt_at: { $not: { $gt: input.now } },
          // No live lease: absent, null or expired.
          solana_lease_until: { $not: { $gt: input.now } },
        },
        {
          $set: {
            solana_claim_state: 'sending',
            solana_lease_owner: input.owner,
            solana_lease_until: new Date(input.now.getTime() + SOLANA_LEASE_MS),
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return (row as unknown as SolanaClaimRow | null) ?? null;
  }

  async hold(input: {
    id: Types.ObjectId;
    owner: string;
    holdReason: SolanaHoldReason | null;
    nextAttemptAt: Date;
    incrementSimRetries?: boolean;
  }): Promise<boolean> {
    const result = await this.withdraws
      .updateOne(this.ownedSending(input.id, input.owner), {
        $set: {
          solana_claim_state: 'reserved',
          solana_next_attempt_at: input.nextAttemptAt,
          ...(input.holdReason === null
            ? {}
            : { solana_hold_reason: input.holdReason }),
        },
        $unset: {
          ...LEASE_FIELDS,
          ...(input.holdReason === null ? { solana_hold_reason: 1 } : {}),
        },
        ...(input.incrementSimRetries
          ? { $inc: { solana_sim_retries: 1 } }
          : {}),
      })
      .exec();
    return result.modifiedCount === 1;
  }

  async persistAttempt(input: {
    id: Types.ObjectId;
    owner: string;
    now: Date;
    attempt: SolanaWithdrawAttempt;
  }): Promise<boolean> {
    const row = await this.withdraws
      .findOneAndUpdate(
        {
          _id: input.id,
          // Beyond the §9.1 step 6 filter: never persist (so never broadcast)
          // for a row whose balance was returned after the lease.
          status: 'pending',
          solana_claim_state: 'sending',
          solana_lease_owner: input.owner,
          solana_lease_until: { $gt: input.now },
          'solana_attempts.n': { $ne: input.attempt.n },
        },
        {
          $push: { solana_attempts: input.attempt },
          $set: { solana_claim_state: 'submitted', solana_sim_retries: 0 },
          // The lease only guards signing; a `submitted` row holds none, so
          // T15 (`solana_lease_owner` absent) can match it later.
          $unset: LEASE_FIELDS,
        },
        {
          returnDocument: 'after',
          projection: { _id: 1 },
          writeConcern: { w: 'majority', j: true },
        },
      )
      .lean()
      .exec();
    return row !== null && row !== undefined;
  }

  async receiptSeen(input: {
    id: Types.ObjectId;
    owner: string;
    now: Date;
  }): Promise<boolean> {
    const result = await this.withdraws
      .updateOne(this.ownedSending(input.id, input.owner), {
        $set: {
          solana_claim_state: 'submitted',
          solana_receipt_seen_at: input.now,
        },
        $unset: LEASE_FIELDS,
      })
      .exec();
    return result.modifiedCount === 1;
  }

  async sendReview(input: {
    id: Types.ObjectId;
    owner: string;
    reviewReason: SolanaReviewReason;
  }): Promise<boolean> {
    const result = await this.withdraws
      .updateOne(this.ownedSending(input.id, input.owner), {
        $set: {
          solana_claim_state: 'needs_review',
          solana_review_reason: input.reviewReason,
        },
        $unset: LEASE_FIELDS,
      })
      .exec();
    return result.modifiedCount === 1;
  }

  async recordSendOutcome(input: {
    id: Types.ObjectId;
    n: number;
    outcome: 'broadcast' | 'send_unknown' | 'preflight_rejected';
    at: Date;
    errorCode?: number | null;
    errorName?: string | null;
  }): Promise<boolean> {
    const result = await this.withdraws
      .updateOne(
        // Matched on the document too: `timestamps` always bumps `updatedAt`,
        // so an arrayFilter that matches nothing would still count as modified.
        {
          _id: input.id,
          solana_attempts: { $elemMatch: { n: input.n, outcome: 'persisted' } },
        },
        {
          $set: {
            'solana_attempts.$[a].outcome': input.outcome,
            'solana_attempts.$[a].broadcast_at':
              input.outcome === 'broadcast' ? input.at : null,
            ...(input.errorCode === undefined
              ? {}
              : { 'solana_attempts.$[a].error_code': input.errorCode }),
            ...(input.errorName === undefined
              ? {}
              : { 'solana_attempts.$[a].error_name': input.errorName }),
          },
        },
        { arrayFilters: [{ 'a.n': input.n, 'a.outcome': 'persisted' }] },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async leaseExpired(input: {
    id: Types.ObjectId;
    now: Date;
    attemptCount: number;
    to: 'submitted' | 'reserved';
    session?: ClientSession;
  }): Promise<boolean> {
    const result = await this.withdraws
      .updateOne(
        {
          _id: input.id,
          solana_claim_state: 'sending',
          solana_lease_until: { $not: { $gt: input.now } },
          ...attemptCountFilter(input.attemptCount),
        },
        input.to === 'submitted'
          ? { $set: { solana_claim_state: 'submitted' }, $unset: LEASE_FIELDS }
          : {
              // T8: nothing was persisted, so nothing was broadcast.
              $set: { solana_claim_state: 'reserved' },
              $unset: { ...LEASE_FIELDS, solana_hold_reason: 1 },
            },
        sessionOption(input.session),
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async attemptsDead(input: {
    id: Types.ObjectId;
    attemptCount: number;
    outcomes: readonly SolanaAttemptOutcomeChange[];
    to: 'reserved' | 'needs_review';
    holdReason: SolanaHoldReason | null;
    reviewReason: SolanaReviewReason | null;
    nextAttemptAt: Date;
    session?: ClientSession;
  }): Promise<boolean> {
    const { set, arrayFilters } = attemptOutcomeUpdate(input.outcomes);
    const toReserved = input.to === 'reserved';
    const result = await this.withdraws
      .updateOne(
        {
          _id: input.id,
          solana_claim_state: 'submitted',
          solana_receipt_seen_at: null,
          ...attemptCountFilter(input.attemptCount),
        },
        {
          $set: {
            ...set,
            solana_claim_state: input.to,
            ...(toReserved
              ? {
                  solana_next_attempt_at: input.nextAttemptAt,
                  ...(input.holdReason === null
                    ? {}
                    : { solana_hold_reason: input.holdReason }),
                }
              : { solana_review_reason: input.reviewReason }),
          },
          ...(toReserved && input.holdReason === null
            ? { $unset: { solana_hold_reason: 1 } }
            : {}),
        },
        {
          ...sessionOption(input.session),
          ...(arrayFilters.length > 0 ? { arrayFilters } : {}),
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async reconcileReview(input: {
    id: Types.ObjectId;
    attemptCount: number;
    outcomes: readonly SolanaAttemptOutcomeChange[];
    reviewReason: SolanaReviewReason;
    session?: ClientSession;
  }): Promise<boolean> {
    const { set, arrayFilters } = attemptOutcomeUpdate(input.outcomes);
    const result = await this.withdraws
      .updateOne(
        {
          _id: input.id,
          solana_claim_state: 'submitted',
          ...attemptCountFilter(input.attemptCount),
        },
        {
          $set: {
            ...set,
            solana_claim_state: 'needs_review',
            solana_review_reason: input.reviewReason,
          },
        },
        {
          ...sessionOption(input.session),
          ...(arrayFilters.length > 0 ? { arrayFilters } : {}),
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async updateAttemptOutcomes(input: {
    id: Types.ObjectId;
    outcomes: readonly SolanaAttemptOutcomeChange[];
  }): Promise<void> {
    if (input.outcomes.length === 0) return;
    const { set, arrayFilters } = attemptOutcomeUpdate(input.outcomes);
    await this.withdraws
      .updateOne({ _id: input.id }, { $set: set }, { arrayFilters })
      .exec();
  }

  async finalize(input: SolanaFinalizeInput): Promise<SolanaFinalizeResult> {
    const row = await this.runTransaction((session) =>
      this.finalizeInSession(input, session),
    );
    return row ? { applied: true, row } : { applied: false };
  }

  async runTransaction<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    let box: { value: T } | null = null;
    try {
      await session.withTransaction(
        async () => {
          // The driver may re-run this callback: start every run clean.
          box = null;
          box = { value: await work(session) };
        },
        { writeConcern: { w: 'majority', j: true } },
      );
    } finally {
      await session.endSession();
    }
    const committed = box as { value: T } | null;
    if (!committed) {
      throw new Error('solana_transaction_committed_without_a_result');
    }
    return committed.value;
  }

  async retry(input: SolanaRetryInput): Promise<boolean> {
    const result = await this.withdraws
      .updateOne(
        {
          _id: input.id,
          method: 'solana_usdc',
          status: 'pending',
          solana_claim_state: 'needs_review',
          solana_review_reason: input.reviewReason,
          solana_payout_id: input.payoutId,
          solana_lease_until: { $not: { $gt: input.now } },
          ...attemptCountFilter(input.attemptCount),
          // Every attempt dead (§9.2: `dead` or `failed`); none may be live.
          solana_attempts: {
            $not: { $elemMatch: { outcome: { $nin: DEAD_ATTEMPT_OUTCOMES } } },
          },
        },
        {
          $set: {
            solana_claim_state: 'reserved',
            solana_next_attempt_at: input.now,
            solana_sim_retries: 0,
          },
          $inc: { solana_attempt_limit: 5 },
          $unset: {
            ...LEASE_FIELDS,
            solana_review_reason: 1,
            solana_hold_reason: 1,
          },
        },
        { session: input.session },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async railTotals(): Promise<SolanaRailTotals> {
    let outstanding: bigint | null = 0n;
    let needsReviewCount = 0;
    const cursor = this.withdraws
      .find(
        {
          method: 'solana_usdc',
          solana_claim_state: { $in: NON_TERMINAL_STATES },
        },
        { _id: 0, solana_claim_state: 1, solana_amount_atomic: 1 },
      )
      .lean()
      .cursor({ batchSize: 500 });
    for await (const row of cursor) {
      if (row.solana_claim_state === 'needs_review') needsReviewCount += 1;
      const amount = row.solana_amount_atomic;
      if (
        outstanding !== null &&
        typeof amount === 'string' &&
        PAYOUT_ATOMIC.test(amount) &&
        BigInt(amount) <= U64_MAX
      ) {
        outstanding += BigInt(amount);
      } else {
        // Summed as bigint or not at all: an unreadable amount is unknown.
        outstanding = null;
      }
    }
    return { outstandingAtomic: outstanding, needsReviewCount };
  }

  async finalizeInSession(
    input: SolanaFinalizeInput,
    session: ClientSession,
  ): Promise<SolanaFinalizedRow | null> {
    const { set, arrayFilters } = attemptOutcomeUpdate(input.outcomes);
    const transition = input.from === 'submitted' ? 'T9' : 'T12';
    const row = await this.withdraws
      .findOneAndUpdate(
        {
          _id: input.id,
          method: 'solana_usdc',
          status: 'pending',
          solana_claim_state: input.from,
        },
        {
          $set: {
            ...set,
            solana_claim_state: 'finalized',
            status: 'paid',
            paid_at: input.finalizedAt,
            paid_by: SOLANA_PAID_BY,
            solana_finalized_at: input.finalizedAt,
            solana_landed_slot: input.landedSlot.toString(),
            ...(input.signature === null
              ? {}
              : { solana_signature: input.signature }),
            ...(input.foreign ? { solana_landed_by_foreign_tx: true } : {}),
          },
          $unset: {
            ...LEASE_FIELDS,
            solana_slot_active: 1,
            solana_hold_reason: 1,
            ...(input.from === 'needs_review'
              ? { solana_review_reason: 1 }
              : {}),
          },
        },
        {
          session,
          returnDocument: 'after',
          projection: {
            _id: 1,
            user_id: 1,
            amount_net: 1,
            currency: 1,
            method: 1,
            createdAt: 1,
          },
          ...(arrayFilters.length > 0 ? { arrayFilters } : {}),
        },
      )
      .lean()
      .exec();
    if (!row) return null;
    const withdrawalId = String(row._id);
    await this.adminActivity.appendRequired(
      {
        actor_type: 'system',
        actor_id: input.actor,
        actor_label: input.actor,
        action: SOLANA_PAID_ACTION,
        entity_type: 'withdraw',
        entity_id: withdrawalId,
        summary: `Solana USDC withdrawal ${withdrawalId.slice(-6)} paid: the receipt is finalized onchain.`,
        // Ids and slots only: no wallet address and no consent signature.
        metadata: {
          transition,
          from_state: input.from,
          landed_slot: input.landedSlot.toString(),
          landed_by_foreign_tx: input.foreign,
        },
        occurred_at: input.finalizedAt,
      },
      session,
    );
    return row as unknown as SolanaFinalizedRow;
  }

  /** A `sending` row this sender still holds (T3, T5, T6). */
  private ownedSending(
    id: Types.ObjectId,
    owner: string,
  ): Record<string, unknown> {
    return {
      _id: id,
      solana_claim_state: 'sending',
      solana_lease_owner: owner,
    };
  }
}
