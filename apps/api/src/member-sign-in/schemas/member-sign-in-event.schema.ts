import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import {
  ADMIN_V2_SIGN_IN_ACTIONS,
  ADMIN_V2_SIGN_IN_METHODS,
  type AdminV2SignInAction,
  type AdminV2SignInMethod,
} from '@gogocash/contracts';

/**
 * #3478: how long a sign-in row lives. Privacy Notice v3.0 row 9 ("Security
 * logging, access audit, and incident response") keeps security logs for 90
 * days, so a longer window changes the notice too. The schema spec pins the
 * value so that change is made on purpose.
 */
export const MEMBER_SIGN_IN_RETENTION_DAYS = 90;

/** #3478: the most of the User-Agent header a row keeps. */
export const MEMBER_SIGN_IN_USER_AGENT_MAX = 256;

/** #3478: the TTL index's name; MemberSignInIndexReporter checks it at boot. */
export const MEMBER_SIGN_IN_TTL_INDEX = 'ttl_member_sign_in_event';

/**
 * #3478: one row per member sign-in or registration that succeeded, written
 * by MemberSignInService.record while MEMBER_SIGN_IN_LOG_ENABLED is `1`.
 * Read by the admin member page (`GET /admin/members/:userId/sign-ins`) and
 * the member's PDPA export; deleted by account erasure.
 *
 * Privacy (PDPA): the member is the internal `user_id`. The IP is the one
 * the API saw, with `ip_trusted` false unless our Cloudflare edge vouched for
 * the request and the IP is its `cf-connecting-ip` (auth/client-ip.ts). The
 * app build (a platform from a fixed list and a numeric version) is stored
 * only when the request sends `X-GoGoCash-Client`; the app's sign-in
 * requests do not send it yet, so both stay null until they do (#3478 review
 * M1). The User-Agent is cut short and never sent to the admin; the member's
 * own export carries it. No email, phone or device id.
 */
@Schema({ collection: 'member_sign_in_events', versionKey: false })
export class MemberSignInEvent {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  /** When the sign-in succeeded (server clock, UTC). */
  @Prop({ type: Date, required: true })
  at: Date;

  @Prop({ type: String, required: true, enum: [...ADMIN_V2_SIGN_IN_ACTIONS] })
  action: AdminV2SignInAction;

  /** The route, as the API names it to notifyNewSignIn. */
  @Prop({ type: String, required: true, enum: [...ADMIN_V2_SIGN_IN_METHODS] })
  auth_method: AdminV2SignInMethod;

  /** The client IP the API saw, in lower case; '' when it was not an IP. */
  @Prop({ type: String, default: '' })
  ip: string;

  /** True only when the edge proved the request and the IP is its own. */
  @Prop({ type: Boolean, required: true })
  ip_trusted: boolean;

  /** From `X-GoGoCash-Client` when sent: ios, android, web or miniapp. */
  @Prop({ type: String, default: null })
  platform: string | null;

  /** From `X-GoGoCash-Client`, for example `1.0.12`; null when not sent. */
  @Prop({ type: String, default: null })
  app_version: string | null;

  /**
   * The User-Agent header, cut to MEMBER_SIGN_IN_USER_AGENT_MAX characters;
   * null when there was none. Never sent to the admin.
   */
  @Prop({ type: String, default: null })
  user_agent: string | null;

  /** `at` plus MEMBER_SIGN_IN_RETENTION_DAYS. Drives the TTL index below. */
  @Prop({ type: Date, required: true })
  expires_at: Date;
}

export const MemberSignInEventSchema =
  SchemaFactory.createForClass(MemberSignInEvent);

/** The admin read and the PDPA export: one member's rows by time. */
MemberSignInEventSchema.index(
  { user_id: 1, at: -1 },
  { name: 'member_sign_in_user_at' },
);

/**
 * Mongo sweeps this about once a minute and only once `expires_at` has
 * passed, so the deadline is the earliest deletion, not a promise the row is
 * gone. autoIndex stays on: a new, empty collection with no unique index, so
 * both indexes build on connect with no migration step, like
 * `gogosense_detection_events` (gototrack-detection-event.schema.ts).
 * Mongoose swallows a failed build, so MemberSignInIndexReporter logs an
 * error at boot when this index is missing (#3478 review L2).
 */
MemberSignInEventSchema.index(
  { expires_at: 1 },
  { name: MEMBER_SIGN_IN_TTL_INDEX, expireAfterSeconds: 0 },
);
