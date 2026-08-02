import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  PARTNER_EVENT_OUTCOMES,
  type PartnerEventOutcome,
} from '../partner-program.contract';

export type PartnerEventReceiptDocument = HydratedDocument<PartnerEventReceipt>;

/**
 * Explicit collection name so a Mongoose auto-pluralisation change cannot
 * silently point a redeploy at an empty collection. Same convention as
 * `partner_apps` / `partner_credentials`.
 */
export const PARTNER_EVENT_RECEIPT_COLLECTION = 'partner_event_receipts';

/**
 * Closed set of "why this event is currently unactionable but recoverable".
 *
 * `PARTNER_IDENTITY_UNLINKED` is the load-bearing one for Phase 6: the
 * partner told us about an event before the user linked their account. We
 * park the receipt with the raw identifiers so a later
 * `UserIdentityService.link()` can re-attribute it (see
 * `PartnerIdentityReattributionService`).
 *
 * `RATE_LIMITED_PER_USER` / `SETTLEMENT_HELD` are reserved for Phase 8; they
 * shape the enum now so a schema migration is not required when the ledger
 * path comes online.
 *
 * `PARTNER_KILL_SWITCH_TRIPPED` / `PARTNER_DAILY_CAP_EXHAUSTED` (Phase 8) are
 * the two `PartnerCircuitBreakerService.evaluate()` verdicts we surface as
 * receipts. Kill switch recovers when ops flips the env var; daily cap
 * recovers at the next UTC-day rollover. Both are recorded on the receipt
 * (with the durable breaker event id already logged in
 * `partner_circuit_breaker_events`) so ops can pivot on either collection.
 */
export const PARTNER_QUARANTINE_REASONS = [
  'PARTNER_IDENTITY_UNLINKED',
  'RATE_LIMITED_PER_USER',
  'SETTLEMENT_HELD',
  'PARTNER_KILL_SWITCH_TRIPPED',
  'PARTNER_DAILY_CAP_EXHAUSTED',
] as const;

export type PartnerQuarantineReason =
  (typeof PARTNER_QUARANTINE_REASONS)[number];

/**
 * Closed set of "why this event is permanently rejected". Each value maps
 * one-to-one with a per-event outcome the controller returns to the caller,
 * so drift here is a partner-facing API break.
 */
export const PARTNER_REJECTION_CODES = [
  'INVALID_PAYLOAD',
  'UNKNOWN_ACTION',
  'ACTION_DISABLED',
  'PARTNER_STATUS_BLOCKED',
  'IDENTITY_MISSING',
  'REPLAY_WINDOW_EXCEEDED',
  'AMOUNT_FORBIDDEN_FOR_CHAIN_RECEIPT',
  'AMOUNT_REQUIRED',
  'CHAIN_PROVENANCE_MISSING',
  'CHAIN_VERIFICATION_FAILED',
] as const;

export type PartnerRejectionCode = (typeof PARTNER_REJECTION_CODES)[number];

/**
 * `partner_event_receipts` — the durable per-event record of what we did
 * with a partner-submitted event (accepted, deduped, quarantined, rejected).
 *
 * The uniqueness contract is `(partner_key, event_id)`: partners issue their
 * own `event_id`, and idempotency across retries relies on the DB refusing
 * the second insert rather than the API racing itself in application code.
 *
 * Phase 6 (this file) NEVER writes to the ledger or the QuestOutbox — a
 * receipt row is the entire side effect. Phase 8 will read these receipts
 * to decide what to enqueue for reward, so the schema is intentionally rich
 * enough to reconstruct the decision without re-parsing the original event.
 *
 * `autoIndex: false` matches the rest of the partner collections; the
 * indexes below are created by `npm run migrate:partner-indexes`.
 */
@Schema({
  timestamps: true,
  collection: PARTNER_EVENT_RECEIPT_COLLECTION,
  autoIndex: false,
})
export class PartnerEventReceipt {
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  partner_key: string;

  /**
   * Which credential env received this event. Kept alongside `partner_key`
   * so a sandbox event and a live event with the same `event_id` cannot
   * collide — they will still trip the unique index because sandbox and live
   * SHOULD carry distinct event_ids, but this field is what the accepted
   * vs. would-match sandbox distinction hangs off downstream.
   */
  @Prop({ type: String, required: true, enum: ['sandbox', 'live'] })
  credential_env: 'sandbox' | 'live';

  /**
   * Partner-issued idempotency key. Uniqueness is enforced on
   * `(partner_key, event_id)` so two partners can (harmlessly) share an id.
   */
  @Prop({ type: String, required: true, trim: true })
  event_id: string;

  /**
   * Which action_key the partner claimed. Stored even when the action was
   * unknown/disabled so the receipt captures what the partner sent, not
   * what the registry knew about.
   */
  @Prop({ type: String, required: true, trim: true })
  action_key: string;

  @Prop({ type: String, required: true, enum: [...PARTNER_EVENT_OUTCOMES] })
  outcome: PartnerEventOutcome;

  /**
   * Populated only when `outcome === 'quarantined'`. The exhaustive list of
   * "why it is parked but recoverable" values above.
   */
  @Prop({
    type: String,
    required: false,
    enum: [...PARTNER_QUARANTINE_REASONS],
    default: null,
  })
  quarantine_reason?: PartnerQuarantineReason | null;

  /**
   * Populated only when `outcome === 'rejected'`. The rejection code that
   * caused the event to be discarded. Kept as a closed enum so partners can
   * key their retry logic against a stable identifier, not an English string.
   */
  @Prop({
    type: String,
    required: false,
    enum: [...PARTNER_REJECTION_CODES],
    default: null,
  })
  rejection_code?: PartnerRejectionCode | null;

  /**
   * Human-readable diagnostic for the rejection. Optional — the code above
   * is the machine-readable contract.
   */
  @Prop({ type: String, required: false, default: null })
  rejection_message?: string | null;

  /**
   * Resolved GoGoCash user_id when identity resolution succeeded. Null on
   * quarantine (identity unlinked) or rejection. When `quarantined` with
   * `PARTNER_IDENTITY_UNLINKED`, this stays null until re-attribution runs.
   */
  @Prop({ type: Types.ObjectId, required: false, default: null, ref: 'User' })
  user_id?: Types.ObjectId | null;

  /**
   * Which `user_identities.provider` we resolved through. Stored on every
   * receipt where we attempted identity resolution — including the
   * quarantined ones — so re-attribution can efficiently find "every
   * receipt waiting on this exact identity".
   */
  @Prop({ type: String, required: false, default: null })
  identity_provider?: string | null;

  /**
   * The raw external identifier as sent by the partner (already canonicalised
   * for the provider — e.g. lowercased wallet address for `minipay`). This is
   * what the re-attribution scan matches on.
   */
  @Prop({ type: String, required: false, default: null })
  external_user_id?: string | null;

  /**
   * Partner-supplied occurrence timestamp. Stored as-is (bounded by
   * `replay_window_hours`) so a downstream audit can reconstruct
   * partner-side ordering.
   */
  @Prop({ type: Date, required: false, default: null })
  occurred_at?: Date | null;

  /**
   * Amount in minor units when the action is amount-bearing. Never populated
   * for `chain_receipt` actions (the DTO rejects `amount` outright there —
   * the on-chain receipt is the source of truth for the value).
   */
  @Prop({ type: Number, required: false, default: null })
  amount_minor?: number | null;

  /** Chain provenance fields — populated only for `chain_receipt` actions. */
  @Prop({ type: String, required: false, default: null })
  tx_hash?: string | null;

  @Prop({ type: Number, required: false, default: null })
  log_index?: number | null;

  @Prop({ type: Number, required: false, default: null })
  chain_id?: number | null;

  /**
   * The `config_revision` of the partner app at the moment we processed
   * this event. Lets Phase 8 detect "the action config changed between
   * receipt and outbox emission" and refuse to enqueue a receipt that was
   * approved under stale rules.
   */
  @Prop({ type: Number, required: true, min: 0, default: 0 })
  config_revision: number;
}

export const PartnerEventReceiptSchema =
  SchemaFactory.createForClass(PartnerEventReceipt);

// The idempotency contract: one receipt per (partner_key, event_id) — the
// database refuses the second insert so the ingest service does not have to
// race itself on retry.
PartnerEventReceiptSchema.index(
  { partner_key: 1, event_id: 1 },
  { unique: true, name: 'uniq_partner_event' },
);

// Re-attribution scan pivot: find every quarantined receipt waiting on a
// specific (provider, external) pair. Not unique — a single unlinked
// identity may accrue many pending receipts before the user finally links.
PartnerEventReceiptSchema.index(
  { identity_provider: 1, external_user_id: 1, outcome: 1 },
  { name: 'partner_event_identity_scan' },
);

// Ops view: "give me every recent receipt for a partner in an env".
PartnerEventReceiptSchema.index(
  { partner_key: 1, credential_env: 1, createdAt: -1 },
  { name: 'partner_event_partner_env_recent' },
);
