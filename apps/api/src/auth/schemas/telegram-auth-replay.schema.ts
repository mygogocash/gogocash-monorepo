import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type TelegramAuthReplayDocument = HydratedDocument<TelegramAuthReplay>;

/**
 * One row per Telegram-signed callback that has already been redeemed (#620B).
 *
 * Telegram signs a payload and lets it stand until `auth_date` ages out; the
 * HMAC + freshness window prove the payload is GENUINE and RECENT, they do not
 * make it ONE-TIME. Anyone who observes a signed callback — a shared browser's
 * history, a referrer leak, a proxy log — can re-POST the identical bytes
 * inside the window and be issued a second session as that user. This
 * collection is what makes the redemption single-use: the digest of the
 * verified signature is inserted exactly once, and the second attempt loses.
 *
 * `signature_digest` is SHA-256 over `"<scope>:<telegram hash>"`, never the
 * Telegram hash itself: the hash is a live credential for the freshness window,
 * and the scope prefix keeps a Widget hash from consuming the Mini App slot (or
 * vice versa) since the two paths key their HMAC differently.
 *
 * `expires_at` drives a `expireAfterSeconds: 0` TTL, and each writer sets it
 * PAST the end of that payload's own acceptance window. That ordering is
 * load-bearing: a row that expired while its payload was still fresh would hand
 * the replay back.
 *
 * #3670 slice 2: the "prove it's you" step burns Login Widget payloads in the
 * same `widget` scope (slice 2a), and LINE ID tokens under `line_id_token`
 * (slice 2b), keyed on the claims LINE verified, so one confirmation or one
 * LINE sign-in proves once.
 */
@Schema({ timestamps: true })
export class TelegramAuthReplay {
  /** SHA-256 of `"<scope>:<telegram hash>"`. Unique — this IS the guarantee. */
  @Prop({ required: true, unique: true, index: true })
  signature_digest: string;

  /** Deletion point; always after the payload stops being accepted. */
  @Prop({ type: Date, required: true })
  expires_at: Date;
}

/**
 * Retained past the acceptance window so the TTL monitor (which sweeps roughly
 * once a minute, and only after the date has passed) can never delete a row
 * while the payload it guards is still redeemable.
 */
export const TELEGRAM_AUTH_REPLAY_RETENTION_SLACK_SECONDS = 300;

export const TelegramAuthReplaySchema =
  SchemaFactory.createForClass(TelegramAuthReplay);

TelegramAuthReplaySchema.index(
  { expires_at: 1 },
  { name: 'ttl_telegram_auth_replay', expireAfterSeconds: 0 },
);
