import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * #4955 — singleton admin settings for the untagged-order weekly alert.
 * Env vars remain the deploy fallback when no document exists.
 */
export const UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION =
  'untagged_order_alert_settings';

/** Fixed singleton id so findOne/upsert never creates a second row. */
export const UNTAGGED_ORDER_ALERT_SETTINGS_ID = 'singleton';

@Schema({
  collection: UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION,
  timestamps: true,
  autoIndex: false,
})
export class UntaggedOrderAlertSettings {
  @Prop({
    type: String,
    required: true,
    default: UNTAGGED_ORDER_ALERT_SETTINGS_ID,
  })
  _id: string;

  /** Shops at or above this untagged count in one Bangkok ISO week alert. */
  @Prop({ type: Number, required: true })
  weekly_threshold: number;

  /** When false, the cron never emails (mirrors env fail-closed). */
  @Prop({ type: Boolean, required: true })
  alert_enabled: boolean;

  @Prop({ type: String, required: false })
  updated_by?: string;
}

export const UntaggedOrderAlertSettingsSchema = SchemaFactory.createForClass(
  UntaggedOrderAlertSettings,
);
