import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type NotificationPreferenceDocument =
  HydratedDocument<NotificationPreference>;

/**
 * Per-user notification channel opt-in.
 *
 * Absence of a document is NOT consent: `NotificationService` treats a missing
 * row as opted-out and sends nothing. That is the fail-safe reading — a member
 * who has never touched the toggle has never asked us to email them. The mobile
 * toggle therefore reflects server state rather than a hardcoded default.
 */
@Schema({ timestamps: true, collection: 'notificationpreferences' })
export class NotificationPreference {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: Boolean, required: true, default: false })
  email_enabled: boolean;

  /**
   * Stored so the member's choice survives the LINE transport landing, but no
   * sender reads it yet — the LINE channel has no transport (still "coming
   * soon" in the app).
   */
  @Prop({ type: Boolean, required: true, default: false })
  line_enabled: boolean;
}

export const NotificationPreferenceSchema = SchemaFactory.createForClass(
  NotificationPreference,
);

// One preference document per member; the upsert in
// NotificationPreferenceService relies on this to stay single-row under
// concurrent writes from two devices.
NotificationPreferenceSchema.index(
  { user_id: 1 },
  { name: 'uniq_notification_preference_user', unique: true },
);
