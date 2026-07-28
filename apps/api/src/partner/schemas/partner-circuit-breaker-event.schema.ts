import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type PartnerCircuitBreakerEventDocument =
  HydratedDocument<PartnerCircuitBreakerEvent>;

/**
 * Collection name kept explicit so grep across the repo finds the storage
 * seam, and so a rename cannot quietly land under a new Mongoose
 * auto-pluralised name that would ship an empty collection (same
 * convention as PARTNER_APP_COLLECTION / PARTNER_CREDENTIAL_COLLECTION).
 */
export const PARTNER_CIRCUIT_BREAKER_EVENT_COLLECTION =
  'partner_circuit_breaker_events';

/**
 * The three reasons the breaker can quarantine an ingest attempt today.
 * Extend by editing this literal — the service throws on an unknown
 * value, and the enum-narrowing on `reason` gives a compile-time push to
 * update the switch statement.
 */
export const PARTNER_CIRCUIT_BREAKER_REASONS = [
  'kill_switch',
  'daily_point_cap_exhausted',
  'daily_event_cap_exhausted',
] as const;

export type PartnerCircuitBreakerReason =
  (typeof PARTNER_CIRCUIT_BREAKER_REASONS)[number];

/**
 * One durable row per breaker trip. Kept append-only so an on-call can
 * reconstruct exactly which partner tripped which rule at which UTC-day
 * boundary — the greppable log line is convenient, but a Mongo query is
 * what a runbook can actually pivot on.
 *
 * We do NOT store the full attempted event body here: those live on the
 * ingest journal (Phase 6). A breaker trip only needs the enough context
 * to answer "which partner, which action, why, and how much did they
 * try to book". That keeps the collection cheap even if a runaway
 * partner trips the breaker thousands of times in one day.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: false },
  collection: PARTNER_CIRCUIT_BREAKER_EVENT_COLLECTION,
  autoIndex: false,
})
export class PartnerCircuitBreakerEvent {
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  partner_key: string;

  /** Optional — kill_switch trips are partner-wide with no action attached. */
  @Prop({ type: String, required: false, trim: true, default: null })
  action_key: string | null;

  @Prop({
    type: String,
    required: true,
    enum: [...PARTNER_CIRCUIT_BREAKER_REASONS],
  })
  reason: PartnerCircuitBreakerReason;

  /**
   * The UTC-day bucket the trip belongs to (YYYY-MM-DD). Kept as a string
   * rather than a Date so the "one bucket per calendar day" invariant is
   * legible from a Mongo shell and safe against implicit TZ conversions.
   * `null` for kill_switch trips: they aren't day-scoped.
   */
  @Prop({ type: String, required: false, trim: true, default: null })
  day_utc: string | null;

  /**
   * Point value the caller tried to book on this attempt (0 for a kill
   * switch trip because we short-circuit before the caller passes one).
   * Non-negative integer, capped by JSON safe-integer at the DTO seam.
   */
  @Prop({ type: Number, required: true, min: 0, default: 0 })
  attempted_points: number;

  /**
   * Point value the daily cap is set at (`null` = uncapped, i.e. the trip
   * came from the kill switch or from a caller that supplied no cap).
   * Stored redundantly with the `PartnerApp.daily_point_cap` snapshot so
   * a later cap change doesn't rewrite historical trips.
   */
  @Prop({ type: Number, required: false, min: 0, default: null })
  cap_points: number | null;

  /**
   * Free-form short note (<=256 chars). Optional — the reason + numbers
   * are usually enough, but on-call sometimes needs a "which
   * credential_id" or "which request_id" hint. Never contains raw
   * payload.
   */
  @Prop({ type: String, required: false, trim: true, default: null })
  detail: string | null;
}

export const PartnerCircuitBreakerEventSchema = SchemaFactory.createForClass(
  PartnerCircuitBreakerEvent,
);

// Ops query surface: "show me the last N trips for partner X".
PartnerCircuitBreakerEventSchema.index({ partner_key: 1, created_at: -1 });
// Daily-cap accounting also queries by (partner, action, day) to sum
// attempts. Kept separate from the ops index because the created_at
// descending on the first index would defeat the point.
PartnerCircuitBreakerEventSchema.index({
  partner_key: 1,
  action_key: 1,
  day_utc: 1,
});
