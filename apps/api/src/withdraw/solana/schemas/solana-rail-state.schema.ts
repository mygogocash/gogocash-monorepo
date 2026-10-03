import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type SolanaRailStateDocument = HydratedDocument<SolanaRailState>;

/** The fixed `_id`s of contract v0 §6.8. `_id` is the only index. */
export const SOLANA_RAIL_STATE_IDS = [
  'halt',
  'deployment_identity',
  'watcher',
] as const;

/** One recorded halt cause (§7.8): `{key, reason, at, evidence, set_by}`. */
@Schema({ _id: false, versionKey: false })
export class SolanaRailHaltCause {
  /** `reason` + `:` + a stable event id; deduplicates a persisting cause. */
  @Prop({ type: String, required: true })
  key: string;

  @Prop({ type: String, required: true })
  reason: string;

  @Prop({ type: Date, required: true })
  at: Date;

  /** Ids, slots and observed onchain values only. Never a secret or URL. */
  @Prop({ type: Object, default: {} })
  evidence: Record<string, unknown>;

  @Prop({ type: String, required: true })
  set_by: string;
}

export const SolanaRailHaltCauseSchema =
  SchemaFactory.createForClass(SolanaRailHaltCause);

/**
 * `expected_vault_config` of the watcher document (§6.8, §9.3): the vault
 * roles and caps the watcher compares every observation with. Written with
 * the baseline and replaced only inside the audited `rail/resume`
 * transaction (§7.8). Base58 keys as read; caps as u64 decimal strings.
 */
@Schema({ _id: false, versionKey: false })
export class SolanaWatcherVaultConfig {
  @Prop({ type: String, required: true })
  admin: string;

  @Prop({ type: String, required: true })
  guardian: string;

  @Prop({ type: String, required: true })
  claim_authority: string;

  @Prop({ type: String, required: true })
  max_per_claim: string;

  @Prop({ type: String, required: true })
  max_per_day: string;
}

export const SolanaWatcherVaultConfigSchema = SchemaFactory.createForClass(
  SolanaWatcherVaultConfig,
);

/**
 * `checkpoint` of the watcher document (§6.8): the last observation whose
 * conservation check passed. The next read asks the RPC for at least this
 * slot, so a lagging node is never compared, and the counters must not have
 * gone backwards since. u64 values as decimal strings.
 */
@Schema({ _id: false, versionKey: false })
export class SolanaWatcherCheckpoint {
  @Prop({ type: String, required: true })
  slot: string;

  @Prop({ type: String, required: true })
  claim_count: string;

  @Prop({ type: String, required: true })
  total_claimed: string;

  @Prop({ type: Date, required: true })
  at: Date;
}

export const SolanaWatcherCheckpointSchema = SchemaFactory.createForClass(
  SolanaWatcherCheckpoint,
);

/**
 * `solana_rail_state`: singleton documents of the Solana withdraw rail, keyed
 * by a fixed `_id` (contract v0 §6.8), so no index beyond `_id` and no
 * migration.
 *
 * - `halt`: the DB halt latch, written only by compare-and-set
 *   (`SolanaHaltLatchService`, §7.8).
 * - `deployment_identity`: the production deployment marker that environment
 *   attestation matches exactly (§7.7). Written by an operator, read here.
 * - `watcher`: the receipt watcher's baseline, expected vault config,
 *   checkpoint and last observation (§6.8, §9.3), written by
 *   `SolanaWatcherStore` only. `vault` is shared with the deployment marker:
 *   here it is the vault the baseline belongs to.
 *
 * Base58 values (program id, vault, evidence) are stored as produced and
 * compared case-sensitively: nothing here lowercases or trims.
 * `versionKey: false` because `version` is the latch's own CAS counter.
 */
@Schema({ collection: 'solana_rail_state', versionKey: false })
export class SolanaRailState {
  @Prop({ type: String, required: true, enum: SOLANA_RAIL_STATE_IDS })
  _id: string;

  // --- _id: 'halt' ---------------------------------------------------------
  @Prop({ type: Boolean })
  halted?: boolean;

  /** `reason`, `at` and `set_by` of the first cause since the latch was set. */
  @Prop({ type: String })
  reason?: string;

  @Prop({ type: Date })
  at?: Date;

  @Prop({ type: String })
  set_by?: string;

  @Prop({ type: [SolanaRailHaltCauseSchema], default: undefined })
  causes?: SolanaRailHaltCause[];

  /** Incremented by every recorded cause and by every clear. */
  @Prop({ type: Number })
  version?: number;

  @Prop({ type: String })
  cleared_by?: string;

  @Prop({ type: Date })
  cleared_at?: Date;

  @Prop({ type: String })
  clear_reason?: string;

  @Prop({ type: [SolanaRailHaltCauseSchema], default: undefined })
  last_cleared_causes?: SolanaRailHaltCause[];

  // --- _id: 'deployment_identity' -----------------------------------------
  @Prop({ type: String })
  cluster?: string;

  @Prop({ type: String })
  genesis_hash?: string;

  @Prop({ type: String })
  program_id?: string;

  @Prop({ type: String })
  vault?: string;

  @Prop({ type: String })
  written_by?: string;

  @Prop({ type: Date })
  written_at?: Date;

  // --- _id: 'watcher' (§6.8, §9.3) ----------------------------------------
  // u64 values are decimal strings. Written once by compare-and-set, only
  // while no row of the vault is paid or in flight.
  @Prop({ type: String })
  baseline_claim_count?: string;

  @Prop({ type: String })
  baseline_total_claimed?: string;

  @Prop({ type: Date })
  baseline_at?: Date;

  @Prop({ type: SolanaWatcherCheckpointSchema })
  checkpoint?: SolanaWatcherCheckpoint;

  @Prop({ type: SolanaWatcherVaultConfigSchema })
  expected_vault_config?: SolanaWatcherVaultConfig;

  // The last observation, written every tick. `GET config` reports
  // `maintenance` when `observed_at` is absent or older than 300 s (§7.1).
  @Prop({ type: Date })
  observed_at?: Date;

  @Prop({ type: String })
  observed_slot?: string;

  @Prop({ type: Boolean })
  paused?: boolean;

  @Prop({ type: String })
  admin?: string;

  @Prop({ type: String })
  guardian?: string;

  @Prop({ type: String })
  claim_authority?: string;

  @Prop({ type: String })
  max_per_claim?: string;

  @Prop({ type: String })
  max_per_day?: string;

  /** i64 UTC day number of the program's day bucket, decimal. */
  @Prop({ type: String })
  current_day?: string;

  @Prop({ type: String })
  claimed_today?: string;

  @Prop({ type: String })
  claim_count?: string;

  @Prop({ type: String })
  total_claimed?: string;

  @Prop({ type: String })
  vault_token_balance_atomic?: string;

  @Prop({ type: String })
  fee_payer_lamports?: string;
}

export const SolanaRailStateSchema =
  SchemaFactory.createForClass(SolanaRailState);
