import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type PartnerFeedBaselineDocument = HydratedDocument<PartnerFeedBaseline>;

/**
 * #3112 S1: the size of each partner's last good catalogue list, for the
 * short-list guard (`catalogue-visibility.ts`).
 *
 * One document per partner network, keyed by its `source` as `_id`
 * (`involve`, `optimise`), so there is no index to create and no migration:
 * upsert by `_id` is race-safe. "Good" means the run's list was complete and
 * at least the guard's share of the previous good list, so the run was allowed
 * to hide programmes the partner no longer lists. A refused run never moves
 * the baseline, which is what keeps a shrinking outage from walking it down.
 *
 * A super admin can accept a refused short list as the new baseline
 * (`admin/partner-lists`); that is the only other writer.
 *
 * Catalogue counts and dates only; no member data.
 */
@Schema({ timestamps: true, collection: 'partner_feed_baselines' })
export class PartnerFeedBaseline {
  /** The partner network: `involve` or `optimise`. */
  @Prop({ type: String, required: true })
  _id: string;

  /** How many programmes the last good list had. */
  @Prop({ type: Number, required: false })
  last_good_count?: number;

  @Prop({ type: Date, required: false })
  last_good_at?: Date;

  /** The last list the guard refused to hide from, and why. */
  @Prop({ type: Number, required: false })
  last_refused_count?: number;

  @Prop({ type: Date, required: false })
  last_refused_at?: Date;

  @Prop({
    type: String,
    required: false,
    enum: ['feed_incomplete', 'short_list'],
  })
  last_refused_why?: 'feed_incomplete' | 'short_list';

  /**
   * The last time a super admin accepted a refused list as the new normal
   * (`POST /admin/partner-lists/:source/accept`). Accepting copies the refused
   * list into `last_good_*`; these fields say which list, who, when and why,
   * so a second accept of the same list is recognised and changes nothing.
   * The same facts are in the `catalogue.partner_list_accepted` audit row.
   */
  @Prop({ type: Number, required: false })
  accepted_count?: number;

  /** `last_good_count` just before the accept. */
  @Prop({ type: Number, required: false })
  accepted_previous_count?: number;

  /** `last_refused_at` of the list that was accepted. */
  @Prop({ type: Date, required: false })
  accepted_refused_at?: Date;

  @Prop({ type: Date, required: false })
  accepted_at?: Date;

  @Prop({ type: String, required: false, maxlength: 128 })
  accepted_by_id?: string;

  @Prop({ type: String, required: false, maxlength: 320 })
  accepted_by_label?: string;

  @Prop({ type: String, required: false, maxlength: 500 })
  accepted_reason?: string;
}

export const PartnerFeedBaselineSchema =
  SchemaFactory.createForClass(PartnerFeedBaseline);
