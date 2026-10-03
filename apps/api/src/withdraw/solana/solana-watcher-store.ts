import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';

import { isDuplicateKeyError } from 'src/ops-alert/ops-alert.service';

import { Withdraw } from '../schemas/withdraw.schema';
import { SolanaRailState } from './schemas/solana-rail-state.schema';
import type { SolanaAdminObservation } from './solana-admin-views';
import { parseSolanaUint } from './solana-amounts';
import type { SolanaClaimState } from './solana-claim-state';
import {
  SOLANA_VAULT_CONFIG_FIELDS,
  type SolanaRowTotals,
  type SolanaVaultConfigValues,
  type SolanaVaultCounters,
} from './solana-watcher-checks';

/** `solana_rail_state._id` of the watcher document (§6.8). */
const WATCHER_ID = 'watcher';

const PAID_STATES: readonly SolanaClaimState[] = ['finalized'];
/** §9.3 step 2: `N_inflight` counts these; `reserved` has nothing that could land. */
const INFLIGHT_STATES: readonly SolanaClaimState[] = [
  'sending',
  'submitted',
  'needs_review',
];
const NON_TERMINAL_STATES: readonly SolanaClaimState[] = [
  'reserved',
  ...INFLIGHT_STATES,
];
const PAYOUT_ATOMIC = /^[1-9][0-9]{0,19}$/;
const U64_MAX = 2n ** 64n - 1n;
/** A slot the RPC client can send as `minContextSlot` (a JSON number). */
const SLOT_MAX = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Stored watcher state or a counted row that cannot be read exactly. The
 * watcher cannot prove conservation from it, so its tick fails (and its
 * heartbeat goes stale, which holds the sender) rather than guessing.
 */
export class SolanaWatcherDataError extends Error {
  constructor(readonly code: 'watcher_state_invalid' | 'row_unreadable') {
    super(`Solana watcher data error: ${code}`);
    this.name = 'SolanaWatcherDataError';
  }
}

export interface SolanaWatcherBaseline extends SolanaVaultCounters {
  readonly at: Date | null;
}

export interface SolanaWatcherCheckpointValue extends SolanaVaultCounters {
  readonly slot: bigint;
  readonly at: Date;
}

export interface SolanaWatcherState {
  /** The vault the baseline, expected config and checkpoint belong to. */
  readonly vault: string | null;
  readonly baseline: SolanaWatcherBaseline | null;
  readonly expectedVaultConfig: SolanaVaultConfigValues | null;
  readonly checkpoint: SolanaWatcherCheckpointValue | null;
}

/** The §6.8 "last observation written every tick". */
export interface SolanaWatcherObservation {
  readonly observedAt: Date;
  readonly observedSlot: bigint;
  readonly paused: boolean;
  readonly config: SolanaVaultConfigValues;
  readonly currentDay: bigint;
  readonly claimedToday: bigint;
  readonly claimCount: bigint;
  readonly totalClaimed: bigint;
  readonly vaultTokenBalanceAtomic: bigint;
  readonly feePayerLamports: bigint;
}

export interface SolanaVaultRowTotals {
  readonly paid: SolanaRowTotals;
  readonly inflight: SolanaRowTotals;
  /**
   * The highest readable `solana_landed_slot` of the paid rows, or null.
   * Every paid payout is in the vault counters at any finalized slot at or
   * after it, so the watcher reads the vault no older than this.
   */
  readonly maxPaidLandedSlot: bigint | null;
}

/**
 * A row whose receipt the watcher reads. Values are as stored: the deployment
 * binding (§3.8 step 1) validates them before any chain read.
 */
export interface SolanaWatcherRow {
  readonly id: string;
  readonly userId: string;
  readonly state: SolanaClaimState;
  readonly cluster?: string;
  readonly genesisHash?: string;
  readonly programId?: string;
  readonly mint?: string;
  readonly vault?: string;
  readonly vaultTokenAccount?: string;
  readonly receiptAddress?: string;
  readonly payoutIdHex?: string;
  readonly recipient?: string;
  readonly amountAtomic?: string;
}

interface WatcherDoc {
  vault?: unknown;
  baseline_claim_count?: unknown;
  baseline_total_claimed?: unknown;
  baseline_at?: unknown;
  checkpoint?: {
    slot?: unknown;
    claim_count?: unknown;
    total_claimed?: unknown;
    at?: unknown;
  } | null;
  expected_vault_config?: Record<string, unknown> | null;
}

const ROW_PROJECTION = {
  _id: 1,
  user_id: 1,
  solana_claim_state: 1,
  solana_cluster: 1,
  solana_genesis_hash: 1,
  solana_program_id: 1,
  solana_mint: 1,
  solana_vault: 1,
  solana_vault_token_account: 1,
  solana_receipt_address: 1,
  solana_payout_id: 1,
  solana_recipient: 1,
  solana_amount_atomic: 1,
} as const;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const validDate = (value: unknown): Date | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;

/**
 * The receipt watcher's database access (contract v0 §6.8, §9.3): the
 * `solana_rail_state._id = 'watcher'` document and the two `withdraws` reads.
 *
 * Only plain single-document writes: the baseline is one compare-and-set and
 * nothing here opens a transaction, so no chain read can ever sit inside one.
 * The one write that runs inside a transaction is the admin's
 * `replaceExpectedVaultConfig`, in the `rail/resume` transaction it is given.
 */
@Injectable()
export class SolanaWatcherStore {
  constructor(
    @InjectModel(SolanaRailState.name)
    private readonly railState: Model<SolanaRailState>,
    @InjectModel(Withdraw.name)
    private readonly withdraws: Model<Withdraw>,
  ) {}

  /** The watcher document, or null before the first tick wrote it. */
  async readState(): Promise<SolanaWatcherState | null> {
    const doc = (await this.railState
      .findOne(
        { _id: WATCHER_ID },
        {
          vault: 1,
          baseline_claim_count: 1,
          baseline_total_claimed: 1,
          baseline_at: 1,
          checkpoint: 1,
          expected_vault_config: 1,
        },
      )
      .lean()
      .exec()) as unknown as WatcherDoc | null;
    return doc ? parseWatcherDoc(doc) : null;
  }

  /**
   * #2991 — the last observation for `GET rail` (§7.3): each value only when
   * it is well formed, else null (unknown, never guessed).
   */
  async readObservation(): Promise<SolanaAdminObservation | null> {
    const doc = (await this.railState
      .findOne(
        { _id: WATCHER_ID },
        {
          observed_at: 1,
          paused: 1,
          vault_token_balance_atomic: 1,
          fee_payer_lamports: 1,
          max_per_claim: 1,
          max_per_day: 1,
          current_day: 1,
          claimed_today: 1,
        },
      )
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    if (!doc) return null;
    const u64 = (value: unknown): string | null =>
      parseBoundedUint(value, U64_MAX)?.toString() ?? null;
    return {
      observedAt: validDate(doc.observed_at),
      paused: typeof doc.paused === 'boolean' ? doc.paused : null,
      vaultBalanceAtomic: u64(doc.vault_token_balance_atomic),
      feePayerLamports: u64(doc.fee_payer_lamports),
      maxPerClaim: u64(doc.max_per_claim),
      maxPerDay: u64(doc.max_per_day),
      currentDay: u64(doc.current_day),
      claimedToday: u64(doc.claimed_today),
    };
  }

  /**
   * §7.8, §9.3 step 1 (#2991): replaces `expected_vault_config` inside the
   * `rail/resume` transaction, with the observed values the operator
   * acknowledged. Only onto this vault's document and only once its baseline
   * exists: the baseline and the expectation are written together (a
   * document with one and not the other is corrupt). False when nothing
   * matched; the watcher then re-latches on its next tick if the
   * difference still holds.
   */
  async replaceExpectedVaultConfig(input: {
    readonly vault: string;
    readonly expected: SolanaVaultConfigValues;
    readonly session: ClientSession;
  }): Promise<boolean> {
    const expected = Object.fromEntries(
      SOLANA_VAULT_CONFIG_FIELDS.map((field) => [field, input.expected[field]]),
    );
    const result = await this.railState
      .updateOne(
        {
          _id: WATCHER_ID,
          vault: input.vault,
          baseline_total_claimed: { $exists: true },
        },
        { $set: { expected_vault_config: expected } },
        { session: input.session },
      )
      .exec();
    return result.matchedCount === 1;
  }

  /** §6.8: the last observation, written every tick; leaves the baseline alone. */
  async writeObservation(observation: SolanaWatcherObservation): Promise<void> {
    const { config } = observation;
    await this.railState
      .updateOne(
        { _id: WATCHER_ID },
        {
          $set: {
            observed_at: observation.observedAt,
            observed_slot: observation.observedSlot.toString(),
            paused: observation.paused,
            admin: config.admin,
            guardian: config.guardian,
            claim_authority: config.claim_authority,
            max_per_claim: config.max_per_claim,
            max_per_day: config.max_per_day,
            current_day: observation.currentDay.toString(),
            claimed_today: observation.claimedToday.toString(),
            claim_count: observation.claimCount.toString(),
            total_claimed: observation.totalClaimed.toString(),
            vault_token_balance_atomic:
              observation.vaultTokenBalanceAtomic.toString(),
            fee_payer_lamports: observation.feePayerLamports.toString(),
          },
        },
        { upsert: true },
      )
      .exec();
  }

  /**
   * §9.3 step 3: writes the baseline and the expected vault config together,
   * once, by compare-and-set. It matches only a document with no baseline,
   * or one whose baseline belongs to another vault (a redeploy under a new
   * program id); the caller has already checked that nothing of this vault
   * is paid or in flight. A lost race (the filter no longer matches, so the
   * upsert collides on `_id`) returns false.
   */
  async casBaseline(input: {
    readonly vault: string;
    readonly counters: SolanaVaultCounters;
    readonly expected: SolanaVaultConfigValues;
    readonly at: Date;
  }): Promise<boolean> {
    try {
      const result = await this.railState
        .updateOne(
          {
            _id: WATCHER_ID,
            $or: [
              { baseline_total_claimed: { $exists: false } },
              { vault: { $ne: input.vault } },
            ],
          },
          {
            $set: {
              vault: input.vault,
              baseline_claim_count: input.counters.claimCount.toString(),
              baseline_total_claimed: input.counters.totalClaimed.toString(),
              baseline_at: input.at,
              expected_vault_config: { ...input.expected },
            },
            // Another vault's checkpoint means nothing for this one.
            $unset: { checkpoint: '' },
          },
          { upsert: true },
        )
        .exec();
      return result.modifiedCount + result.upsertedCount === 1;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw error;
    }
  }

  /** The last verified observation, only onto this vault's document. */
  async writeCheckpoint(
    vault: string,
    checkpoint: SolanaWatcherCheckpointValue,
  ): Promise<void> {
    await this.railState
      .updateOne(
        { _id: WATCHER_ID, vault },
        {
          $set: {
            checkpoint: {
              slot: checkpoint.slot.toString(),
              claim_count: checkpoint.claimCount.toString(),
              total_claimed: checkpoint.totalClaimed.toString(),
              at: checkpoint.at,
            },
          },
        },
      )
      .exec();
  }

  /**
   * §9.3 step 2: `N_paid`/`Σpaid` over `finalized` rows and
   * `N_inflight`/`Σinflight` over `sending`, `submitted` and `needs_review`
   * rows, for the configured vault only (the demo-mint vault is another
   * vault). Summed as bigint in the process: an amount that is not a u64
   * payout string throws instead of being skipped or rounded. A landed slot
   * is only a read floor, so one that is absent or unreadable is skipped.
   */
  async readVaultTotals(vault: string): Promise<SolanaVaultRowTotals> {
    const paid = { count: 0n, sum: 0n };
    const inflight = { count: 0n, sum: 0n };
    let maxPaidLandedSlot: bigint | null = null;
    const cursor = this.withdraws
      .find(
        {
          method: 'solana_usdc',
          solana_vault: vault,
          solana_claim_state: { $in: [...PAID_STATES, ...INFLIGHT_STATES] },
        },
        {
          _id: 0,
          solana_claim_state: 1,
          solana_amount_atomic: 1,
          solana_landed_slot: 1,
        },
      )
      .lean()
      .cursor({ batchSize: 500 });
    for await (const row of cursor) {
      const amount = parsePayoutAmount(row.solana_amount_atomic);
      const isPaid = row.solana_claim_state === 'finalized';
      const bucket = isPaid ? paid : inflight;
      bucket.count += 1n;
      bucket.sum += amount;
      if (isPaid) {
        const slot = parseSolanaUint(row.solana_landed_slot);
        if (
          slot !== null &&
          slot <= SLOT_MAX &&
          (maxPaidLandedSlot === null || slot > maxPaidLandedSlot)
        ) {
          maxPaidLandedSlot = slot;
        }
      }
    }
    return { paid, inflight, maxPaidLandedSlot };
  }

  /**
   * §9.3 steps 5 and 6: the configured vault's non-terminal rows, and its
   * `released` rows released at or after `releasedSince`.
   */
  async readReceiptRows(
    vault: string,
    releasedSince: Date,
  ): Promise<SolanaWatcherRow[]> {
    const rows = await this.withdraws
      .find(
        {
          method: 'solana_usdc',
          solana_vault: vault,
          $or: [
            { solana_claim_state: { $in: NON_TERMINAL_STATES } },
            {
              solana_claim_state: 'released',
              solana_released_at: { $gte: releasedSince },
            },
          ],
        },
        ROW_PROJECTION,
      )
      .lean()
      .exec();
    return rows.map((row) => ({
      id: String(row._id),
      userId: String(row.user_id ?? ''),
      state: row.solana_claim_state as SolanaClaimState,
      cluster: text(row.solana_cluster),
      genesisHash: text(row.solana_genesis_hash),
      programId: text(row.solana_program_id),
      mint: text(row.solana_mint),
      vault: text(row.solana_vault),
      vaultTokenAccount: text(row.solana_vault_token_account),
      receiptAddress: text(row.solana_receipt_address),
      payoutIdHex: text(row.solana_payout_id),
      recipient: text(row.solana_recipient),
      amountAtomic: text(row.solana_amount_atomic),
    }));
  }
}

function parsePayoutAmount(value: unknown): bigint {
  if (typeof value === 'string' && PAYOUT_ATOMIC.test(value)) {
    const amount = BigInt(value);
    if (amount <= U64_MAX) return amount;
  }
  throw new SolanaWatcherDataError('row_unreadable');
}

/**
 * A stored u64 (§3.2 vault counters) or slot: a canonical decimal string no
 * larger than `max`, else null. A value the chain cannot hold is corrupt,
 * never a bigger counter (the sender's watcher gate relies on it, #2989).
 */
function parseBoundedUint(value: unknown, max: bigint): bigint | null {
  const parsed = parseSolanaUint(value);
  return parsed !== null && parsed <= max ? parsed : null;
}

/**
 * Strict: a baseline, checkpoint or expected config is either complete and
 * well formed or absent. Part of one is a corrupt document, never "absent".
 */
function parseWatcherDoc(doc: WatcherDoc): SolanaWatcherState {
  const invalid = () => new SolanaWatcherDataError('watcher_state_invalid');

  const claimCount = parseBoundedUint(doc.baseline_claim_count, U64_MAX);
  const totalClaimed = parseBoundedUint(doc.baseline_total_claimed, U64_MAX);
  const hasBaseline =
    doc.baseline_claim_count !== undefined ||
    doc.baseline_total_claimed !== undefined;
  if (hasBaseline && (claimCount === null || totalClaimed === null)) {
    throw invalid();
  }

  let expectedVaultConfig: SolanaVaultConfigValues | null = null;
  if (doc.expected_vault_config) {
    const raw = doc.expected_vault_config;
    const values = SOLANA_VAULT_CONFIG_FIELDS.map((field) => raw[field]);
    if (!values.every((value) => typeof value === 'string' && value !== '')) {
      throw invalid();
    }
    expectedVaultConfig = Object.fromEntries(
      SOLANA_VAULT_CONFIG_FIELDS.map((field) => [field, raw[field]]),
    ) as SolanaVaultConfigValues;
  }
  // Written together by the one compare-and-set (§9.3 step 1).
  if (hasBaseline !== (expectedVaultConfig !== null)) throw invalid();

  let checkpoint: SolanaWatcherCheckpointValue | null = null;
  if (doc.checkpoint) {
    // The checkpoint slot is sent back as `minContextSlot` (a JSON number).
    const slot = parseBoundedUint(doc.checkpoint.slot, SLOT_MAX);
    const count = parseBoundedUint(doc.checkpoint.claim_count, U64_MAX);
    const total = parseBoundedUint(doc.checkpoint.total_claimed, U64_MAX);
    const at = validDate(doc.checkpoint.at);
    if (slot === null || count === null || total === null || at === null) {
      throw invalid();
    }
    checkpoint = { slot, claimCount: count, totalClaimed: total, at };
  }

  const vault = text(doc.vault) ?? null;
  if (hasBaseline && vault === null) throw invalid();
  return {
    vault,
    baseline:
      claimCount !== null && totalClaimed !== null
        ? { claimCount, totalClaimed, at: validDate(doc.baseline_at) }
        : null,
    expectedVaultConfig,
    checkpoint,
  };
}
