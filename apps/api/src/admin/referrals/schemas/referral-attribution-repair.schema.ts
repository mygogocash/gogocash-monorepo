import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ReferralAttributionRepairDocument =
  HydratedDocument<ReferralAttributionRepair>;

/**
 * One operator repair (or undo) of who invited whom (#2608).
 *
 * Append-only and hash-chained: `hash` covers this record's fields and
 * `prev_hash`, the previous record's hash. The unique index on `seq` stops two
 * concurrent writers from forking the chain — the loser's transaction aborts
 * and retries on top of the winner. Nothing updates or deletes these rows; see
 * `referral-attribution-repair.ts` for the rules they record.
 *
 * No TTL: this is the audit trail for a change to who earns from whom.
 */
@Schema({
  collection: 'referral_attribution_repairs',
  timestamps: false,
})
export class ReferralAttributionRepair {
  @Prop({ type: Number, required: true, immutable: true, min: 1 })
  seq!: number;

  @Prop({
    type: String,
    required: true,
    immutable: true,
    enum: ['set', 'undo'],
  })
  action!: 'set' | 'undo';

  @Prop({ type: String, required: true, immutable: true, index: true })
  friend_id!: string;

  @Prop({ type: String, required: false, immutable: true, default: null })
  from_inviter!: string | null;

  @Prop({ type: String, required: false, immutable: true, default: null })
  to_inviter!: string | null;

  @Prop({ type: String, required: true, immutable: true })
  actor_id!: string;

  @Prop({ type: String, required: true, immutable: true })
  actor_label!: string;

  @Prop({ type: String, required: true, immutable: true })
  reason!: string;

  @Prop({ type: Date, required: true, immutable: true })
  occurred_at!: Date;

  @Prop({ type: String, required: false, immutable: true, default: null })
  reverts!: string | null;

  @Prop({ type: String, required: false, immutable: true, default: null })
  prev_hash!: string | null;

  @Prop({ type: String, required: true, immutable: true })
  hash!: string;
}

export const ReferralAttributionRepairSchema = SchemaFactory.createForClass(
  ReferralAttributionRepair,
);

ReferralAttributionRepairSchema.index(
  { seq: 1 },
  { unique: true, name: 'uniq_referral_attribution_repair_seq' },
);
// One undo per repair, enforced by the database rather than a read-then-write.
ReferralAttributionRepairSchema.index(
  { reverts: 1 },
  {
    unique: true,
    name: 'uniq_referral_attribution_repair_reverts',
    partialFilterExpression: { reverts: { $type: 'string' } },
  },
);
ReferralAttributionRepairSchema.index({ friend_id: 1, seq: 1 });
