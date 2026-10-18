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
   * LINE opt-in for transactional notifications. Writable, and read by the
   * sender, only while `LINE_NOTIFY_ENABLED` is on; otherwise the app shows
   * LINE as "coming soon" and nothing reads it. Turning it on also needs a
   * linked `User.id_line`.
   */
  @Prop({ type: Boolean, required: true, default: false })
  line_enabled: boolean;

  /**
   * Push opt-in. Defaults to `false`, like every other channel, and for the same
   * reason: a member who has never seen the toggle has never asked to be
   * notified, and a missing document already reads as opted out. Defaulting to
   * `true` here would silently enrol the entire existing user base the moment a
   * push transport landed.
   *
   * Storable before it is deliverable — the device registry and the transport
   * arrive in later phases — so `NotificationPreferenceService` reports this
   * channel as `available: false` until then, and no catalog entry lists `push`
   * in its `channels`. Both fences must be lifted before anything sends.
   */
  @Prop({ type: Boolean, required: true, default: false })
  push_enabled: boolean;

  /**
   * Promotional "GoGoCash updates" consent. Off unless the member turned it on.
   *
   * The campaign drain and the send preview already read this exact field, so
   * declaring it here changes nothing they see; it only gives the member a way
   * to write it (PATCH `marketingInApp`).
   *
   * Deliberately NO stored default, unlike the channel toggles above. The
   * preference upsert runs with `setDefaultsOnInsert`, so a `default: false`
   * would be written into every row a push or email toggle creates, and
   * `PROMO_UPDATES_CONSENT_MODE=opt_out` reads a stored `false` as "this member
   * said no". A member who never answered must stay absent. Every read is
   * `=== true`, so absent still reports as off (the effective default is false).
   */
  @Prop({ type: Boolean, required: false })
  marketing_in_app_enabled?: boolean;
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
