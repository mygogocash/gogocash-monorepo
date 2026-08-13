import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type GototrackMerchantDocument = HydratedDocument<GototrackMerchant>;

@Schema({ timestamps: true, collection: 'gogosense_merchants' })
export class GototrackMerchant {
  @Prop({ required: true, unique: true, trim: true })
  merchant_id: string;

  @Prop({ required: true, trim: true })
  brand_id: string;

  @Prop({ required: true, trim: true, lowercase: true })
  brand_slug: string;

  @Prop({ required: true, trim: true })
  merchant_name: string;

  @Prop({ type: [String], default: [] })
  android_packages: string[];

  @Prop({ type: [String], default: [] })
  domains: string[];

  @Prop({ required: true, type: Number })
  offer_id: number;

  @Prop({ required: true, type: Number })
  network_merchant_id: number;

  @Prop({ default: '' })
  cashback_rate: string;

  @Prop({ default: 'involve' })
  affiliate_network: string;

  @Prop({ type: [String], default: ['android', 'ios', 'web', 'line'] })
  supported_platforms: string[];

  /**
   * #972 defect 4 — opt-in, not opt-out. Every seed row ships `enabled: false`
   * until ops maps it to a verified Involve offer, and `listMerchants` filters
   * `{ enabled: true }`, so a default of `true` was the one place that
   * disagreed with the policy: any writer that omitted the field published a
   * merchant to customers immediately, with an unverified `offer_id`. Pinned by
   * gototrack-merchant.schema.spec.ts.
   */
  @Prop({ default: false })
  enabled: boolean;

  @Prop({ default: 0.75, type: Number })
  confidence_threshold: number;

  /**
   * `catalog_offer` rows can enter the map -> enable workflow.
   * `partner_required` rows record a verified app identity whose commercial
   * tracking supply is still absent; operator tooling must never publish them.
   */
  @Prop({
    default: 'catalog_offer',
    enum: ['catalog_offer', 'partner_required'],
  })
  supply_status: 'catalog_offer' | 'partner_required';

  /** Operator-facing reason a partner-required row cannot be activated. */
  @Prop({ default: '', trim: true })
  supply_blocker: string;
}

export const GototrackMerchantSchema =
  SchemaFactory.createForClass(GototrackMerchant);

GototrackMerchantSchema.index({ enabled: 1 });
GototrackMerchantSchema.index({ android_packages: 1 });
GototrackMerchantSchema.index({ domains: 1 });
