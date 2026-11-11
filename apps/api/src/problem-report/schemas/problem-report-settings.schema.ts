import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * #5710 E7: the singleton setting behind Send to Super Admin, the address a
 * head-office Super Admin sets on Alert routing. Same shape as
 * `untagged_order_alert_settings`: one fixed `_id`, so a read or an upsert can
 * never find or create a second row. No document, or `email: null`, means no
 * address is set and the admin hides Send to Super Admin.
 */
export const PROBLEM_REPORT_SETTINGS_COLLECTION = 'problem_report_settings';

/** Fixed singleton id so findById/upsert never creates a second row. */
export const PROBLEM_REPORT_SETTINGS_ID = 'singleton';

@Schema({
  collection: PROBLEM_REPORT_SETTINGS_COLLECTION,
  timestamps: true,
  autoIndex: false,
})
export class ProblemReportSettings {
  @Prop({
    type: String,
    required: true,
    default: PROBLEM_REPORT_SETTINGS_ID,
  })
  _id: string;

  /** The one address problem reports go to; null when none is set. */
  @Prop({ type: String, required: false, default: null })
  email?: string | null;

  /** The admin id of whoever saved it last. */
  @Prop({ type: String, required: false })
  updated_by?: string;
}

export const ProblemReportSettingsSchema = SchemaFactory.createForClass(
  ProblemReportSettings,
);
