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
 * `solana_rail_state`: singleton documents of the Solana withdraw rail, keyed
 * by a fixed `_id` (contract v0 §6.8), so no index beyond `_id` and no
 * migration.
 *
 * - `halt`: the DB halt latch, written only by compare-and-set
 *   (`SolanaHaltLatchService`, §7.8).
 * - `deployment_identity`: the production deployment marker that environment
 *   attestation matches exactly (§7.7). Written by an operator, read here.
 * - `watcher`: the watcher baseline and last observation (§9.3); its fields
 *   are added with the watcher slice.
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
}

export const SolanaRailStateSchema =
  SchemaFactory.createForClass(SolanaRailState);
