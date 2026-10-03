import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export const SCHEDULED_FLOW_HEALTH_COLLECTION = 'scheduled_flow_health';

/**
 * The flows that write a health record.
 *
 * Deliberately NOT every scheduled job: the daily note names four things an
 * operator understands, and a key here is a promise that a real job writes to
 * it. Adding a key without wiring its job produces a flow that is permanently
 * "never ran", which reads as an outage but is a bookkeeping gap.
 *
 * The Solana rail's keys (`solana_sender`, `solana_reconciler`,
 * `solana_watcher`, contract v0 §9.6) are added here by the PR that adds each
 * loop, never before. Adding one is what lets that loop write its heartbeat
 * and what makes the watchdog read it: see `solana-flow-heartbeat.service.ts`.
 * `solana_watcher` is written by `SolanaWatcherCron` (#2990).
 */
export const SCHEDULED_FLOW_KEYS = [
  'monthly_ranking_payout',
  'daily_points',
  'purchase_pull',
  // #2989 (A5): written by SolanaRailCron's sender and reconciler ticks.
  'solana_sender',
  'solana_reconciler',
  // #2990 (A6): written by SolanaWatcherCron's watcher tick.
  'solana_watcher',
] as const;

export type ScheduledFlowKey = (typeof SCHEDULED_FLOW_KEYS)[number];

export type ScheduledFlowHealthDocument = HydratedDocument<ScheduledFlowHealth>;

/**
 * One document PER FLOW, keyed by flow name as `_id`.
 *
 * Same shape as `SchedulerHeartbeat` and for the same reasons: upsert-by-`_id`
 * is race-safe without a unique index or a migration, and two replicas running
 * the same job cannot produce two rows.
 *
 * This records whether the WORK happened. The heartbeat records only that the
 * machine is alive — a worker can be perfectly alive while a job inside it
 * throws every night, which is the blind spot this closes.
 */
@Schema({
  collection: SCHEDULED_FLOW_HEALTH_COLLECTION,
  autoIndex: false,
  timestamps: true,
})
export class ScheduledFlowHealth {
  /** The flow key. See SCHEDULED_FLOW_KEYS. */
  @Prop({ type: String, required: true })
  _id: string;

  /** When the flow last finished, whether it succeeded or not. */
  @Prop({ type: Date, required: true })
  last_run_at: Date;

  @Prop({ type: String, required: true, enum: ['ok', 'failed'] })
  last_outcome: 'ok' | 'failed';

  /**
   * When it last SUCCEEDED. Kept separately from `last_run_at` so a flow that
   * has been failing for a week can say how long it has been broken, rather
   * than only that it broke again this morning.
   */
  @Prop({ type: Date })
  last_ok_at?: Date;

  /**
   * Operator-readable failure reason, already shortened. Never a stack trace
   * and never a raw provider payload: this string is written straight into an
   * email a non-technical reader is expected to act on.
   */
  @Prop({ type: String })
  last_error?: string;
}

export const ScheduledFlowHealthSchema =
  SchemaFactory.createForClass(ScheduledFlowHealth);
