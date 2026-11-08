import {
  PUSH_DEVICE_PLATFORMS,
  PUSH_TRANSPORTS,
  USER_LOCALES,
  type PushDevicePlatform,
  type PushTransport,
  type UserLocale,
  type WebPushSubscription,
} from '@gogocash/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PushDeviceDocument = HydratedDocument<PushDevice>;

/**
 * The one unique constraint this collection has, declared as data so the
 * schema, the migration, and the acceptance spec all read the same contract
 * (the `WITHDRAW_METHOD_IDENTITY_INDEX` precedent).
 *
 * Keyed on `token` alone, NOT on `(user_id, token)`. A physical device may only
 * ever be registered to one account at a time: a compound key would happily
 * store the same handset under two members and then deliver one member's
 * balance notifications to whoever is holding the phone. Registration
 * reassigns the row instead — see `PushDeviceService.registerDevice`.
 *
 * Partial filter so a legacy or half-written row without a usable token cannot
 * collide with another one on `null`.
 */
export const PUSH_DEVICE_TOKEN_INDEX = {
  collection: 'pushdevices',
  name: 'uniq_push_device_token',
  key: { token: 1 },
  partialFilterExpression: {
    token: { $type: 'string', $gt: '' },
  },
} as const;

/**
 * One reachable device for one member.
 *
 * Written by `POST /notifications/devices` and read by the push dispatcher.
 * A row existing is NOT consent: `NotificationPreference.push_enabled` is the
 * opt-in, and a sender must check it separately. A device with no matching
 * preference row is simply never sent to.
 *
 * `autoIndex: false` on purpose. The unique token index is staged through
 * `push-device-index.migration.ts`, so an API deploy can never race an
 * unaudited unique-index build over duplicate production rows. Declaring the
 * index below therefore does NOT create it — an operator must run the
 * migration.
 */
@Schema({ timestamps: true, collection: 'pushdevices', autoIndex: false })
export class PushDevice {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true, enum: PUSH_TRANSPORTS })
  transport: PushTransport;

  /**
   * The device's stable delivery identity, and the unique key of this
   * collection.
   *
   * One column for both transports on purpose: `expo` stores its
   * `ExponentPushToken[...]` string and `web` stores its subscription
   * `endpoint` URL. Both are the value the remote push service treats as the
   * address of exactly one installation, so one unique index over one column
   * enforces "one row per device" for both without a per-transport branch.
   */
  @Prop({ type: String, required: true })
  token: string;

  /**
   * Full VAPID subscription, `web` only.
   *
   * Stored verbatim because `web-push` needs the original `keys` pair to
   * encrypt a payload; a lossy re-shape makes every web send fail. `expo` rows
   * leave this unset rather than storing an empty object.
   */
  @Prop({ type: Object, required: false })
  subscription?: WebPushSubscription;

  @Prop({ type: String, required: true, enum: PUSH_DEVICE_PLATFORMS })
  platform: PushDevicePlatform;

  /**
   * Locale to render THIS device's notifications in.
   *
   * Per-device rather than per-user because one member can hold a Thai phone
   * and an English desktop browser, and the copy should follow the device the
   * message lands on. Resolved by the service from the request, then
   * `User.locale`, then the default — never left unset, so a sender never has
   * to decide.
   */
  @Prop({ type: String, required: true, enum: USER_LOCALES })
  locale: UserLocale;

  /**
   * Last time the client proved this registration is still live.
   *
   * Refreshed on every register call (clients re-register on cold start), so a
   * later phase can prune devices that stopped checking in without needing a
   * failed send to tell it.
   */
  @Prop({ type: Date, required: true })
  last_seen_at: Date;

  /**
   * #5862 L5: when the web adapter first refused this row because its
   * endpoint is not on a browser push service host (a row stored before
   * registration checked the host). The row is kept, and the dispatcher no
   * longer sends to it or logs it while the host stays off the list; if the
   * host is added later, the row is sent to again. Unset on every other row.
   */
  @Prop({ type: Date, required: false })
  endpoint_refused_at?: Date;
}

export const PushDeviceSchema = SchemaFactory.createForClass(PushDevice);

// Fan-out reads devices by member, so this one is cheap and non-unique — safe
// to leave to the (disabled) autoIndex path and to the migration alike.
PushDeviceSchema.index({ user_id: 1 });

// Declared for parity with the migration's expectation; NOT created at boot
// (`autoIndex: false` above).
PushDeviceSchema.index(PUSH_DEVICE_TOKEN_INDEX.key, {
  name: PUSH_DEVICE_TOKEN_INDEX.name,
  unique: true,
  partialFilterExpression: PUSH_DEVICE_TOKEN_INDEX.partialFilterExpression,
});
