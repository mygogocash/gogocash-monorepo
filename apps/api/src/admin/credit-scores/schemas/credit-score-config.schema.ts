import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type CreditScoreConfigDocument = HydratedDocument<CreditScoreConfig>;

@Schema({ _id: false })
export class CreditScoreTier {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true, type: Number })
  min_score: number;

  @Prop({ required: true, type: Number })
  max_score: number;

  @Prop({ required: true })
  color: string;

  /**
   * Free-text benefit prose. Admin-authored, English-only by nature.
   *
   * #1426 — DO NOT send this to the customer app. The app translates by reverse
   * lookup on the English sentence against a build-time catalog, so any string
   * authored in Mongo is untranslatable: 5 of the 7 seeded values here have no
   * catalog entry and would render English to Thai members. `benefit_keys` below
   * is the customer-facing channel.
   *
   * Retained for the admin surface and for backwards compatibility — this is the
   * EXPAND step of expand → backfill → contract. Do not rename or drop it in
   * place.
   */
  @Prop({ type: [String], default: [] })
  benefits: string[];

  /**
   * Stable identifiers for the benefits this tier unlocks, e.g.
   * `cashback_every_purchase`. The app maps each key to translated copy, so
   * admin owns WHICH benefits a tier grants and the catalog owns HOW THEY READ.
   *
   * A key with no catalog entry is skipped by the app rather than rendered raw —
   * an unknown key must never leak to a member as an identifier.
   */
  @Prop({ type: [String], default: [] })
  benefit_keys: string[];
}

export const CreditScoreTierSchema =
  SchemaFactory.createForClass(CreditScoreTier);

@Schema({ _id: false })
export class CreditScoreWeights {
  @Prop({ type: Number, default: 0.25 })
  conversion_count: number;

  @Prop({ type: Number, default: 0.25 })
  total_spend: number;

  @Prop({ type: Number, default: 0.25 })
  referral_count: number;

  @Prop({ type: Number, default: 0.25 })
  account_age_days: number;
}

export const CreditScoreWeightsSchema =
  SchemaFactory.createForClass(CreditScoreWeights);

@Schema({ timestamps: true })
export class CreditScoreConfig {
  @Prop({ type: [CreditScoreTierSchema], default: [] })
  tiers: CreditScoreTier[];

  @Prop({ type: CreditScoreWeightsSchema, default: () => ({}) })
  weights: CreditScoreWeights;

  @Prop({ type: Number, default: 1000 })
  max_score: number;
}

export const CreditScoreConfigSchema =
  SchemaFactory.createForClass(CreditScoreConfig);
