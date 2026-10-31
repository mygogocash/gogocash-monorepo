import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const REAUTH_PROOF_COLLECTION = 'reauth_proofs';

/**
 * How long a proof waits to be spent. Changing a phone number means typing the
 * new number and waiting for its text message after the proof is issued, so
 * this is longer than the five-minute email temp token.
 */
export const REAUTH_PROOF_TTL_MS = 10 * 60_000;

/**
 * What a proof may be spent on. A proof is only ever accepted for the purpose
 * it was issued for, so a later change adds its own purpose here instead of
 * reusing one of these.
 *
 * - `phone_change` (#3665): replace the verified phone.
 * - `email_change` (#3664): replace the verified email.
 * - `phone_add` (#3670): add a first verified phone (POST /auth/firebase).
 * - `social_link` (#4417): link a Google or Facebook login (POST /auth/link/social).
 * - `email_password_link` (#4417): link an email and password
 *   (POST /auth/link/email-password).
 * - `line_link` (#4417): link a LINE login (POST /auth/link/line).
 * - `telegram_link` (#4417): link a Telegram login (POST /auth/link/telegram).
 * - `minipay_link` (#4417): link a MiniPay wallet
 *   (POST /auth/identities/minipay/link).
 * - `payout_wallet` (#4661): be paid a manual MiniPay withdrawal to a wallet
 *   other than the account's MiniPay sign-in wallet
 *   (POST /withdraw/request-manual).
 */
export const REAUTH_PROOF_PURPOSES = [
  'phone_change',
  'email_change',
  'phone_add',
  'social_link',
  'email_password_link',
  'line_link',
  'telegram_link',
  'minipay_link',
  'payout_wallet',
] as const;
export type ReauthProofPurpose = (typeof REAUTH_PROOF_PURPOSES)[number];

/**
 * #4417: the purposes POST /auth/reauth/add-sign-in issues, one per route
 * that spends one: the add routes, and (#4661) POST /withdraw/request-manual
 * for a payout to another wallet. Each route spends only its own purpose, so
 * a proof issued for one route is never accepted by another.
 */
export const ADD_SIGN_IN_PURPOSES = [
  'phone_add',
  'social_link',
  'email_password_link',
  'line_link',
  'telegram_link',
  'minipay_link',
  'payout_wallet',
] as const satisfies readonly ReauthProofPurpose[];
export type AddSignInPurpose = (typeof ADD_SIGN_IN_PURPOSES)[number];

/**
 * How the member proved it was them.
 *
 * - `phone_code` (#3665): a fresh text-message code to the current phone.
 * - `email_code` (#3664): a fresh code to the current email.
 * - `password` (#3664): a fresh Firebase sign-in with the account's password.
 * - `google` (#3670): a fresh Firebase sign-in with one of the account's own
 *   Google logins.
 * - `facebook` (#3670): the same with one of its own Facebook logins.
 * - `telegram` (#3670 slice 2a): a fresh Telegram Login Widget confirmation
 *   through the account's main Telegram login.
 * - `line` (#3670 slice 2b): a fresh LINE sign-in (an ID token) through the
 *   account's main LINE login.
 * - `minipay` (#3670 slice 2c): a fresh SIWE signature by the account's main
 *   MiniPay wallet over a member- and purpose-bound nonce.
 */
export const REAUTH_PROOF_METHODS = [
  'phone_code',
  'email_code',
  'password',
  'google',
  'facebook',
  'telegram',
  'line',
  'minipay',
] as const;
export type ReauthProofMethod = (typeof REAUTH_PROOF_METHODS)[number];

export type ReauthProofStatus = 'issued' | 'consumed';

export type ReauthProofDocument = HydratedDocument<ReauthProof>;

/**
 * One single-use "it's really you" proof (#3665), issued after the member
 * passes a fresh check on a sign-in method the account already holds, and
 * spent by the one sensitive change it was issued for.
 *
 * Only hashes are stored: `proof_hash` is the SHA-256 of the proof the client
 * holds, so a database read cannot yield a proof that could still be spent,
 * and `subject_hash` is the SHA-256 of the identifier that was proven (for a
 * phone change, the current number; for an email change, the current email),
 * which binds the proof to it.
 */
@Schema({ collection: REAUTH_PROOF_COLLECTION, timestamps: true })
// autoIndex stays ON: this is a new empty collection, and the unique proof
// fence and the TTL must exist before the first proof is issued. Same choice
// as PlayIntegrityChallenge and RewardedAdPermit.
export class ReauthProof {
  @Prop({ type: String, required: true })
  proof_hash: string;

  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true, enum: REAUTH_PROOF_PURPOSES })
  purpose: ReauthProofPurpose;

  @Prop({ type: String, required: true, enum: REAUTH_PROOF_METHODS })
  method: ReauthProofMethod;

  @Prop({ type: String, required: true })
  subject_hash: string;

  @Prop({ type: String, required: true, enum: ['issued', 'consumed'] })
  status: ReauthProofStatus;

  @Prop({ type: Date, required: true })
  issued_at: Date;

  @Prop({ type: Date, required: true })
  expires_at: Date;

  @Prop({ type: Date, required: false })
  consumed_at?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ReauthProofSchema = SchemaFactory.createForClass(ReauthProof);

ReauthProofSchema.index(
  { proof_hash: 1 },
  { name: 'uniq_reauth_proof_hash', unique: true },
);

// Mongo's TTL sweep runs about once a minute, so consume also filters on
// `expires_at > now`; the index only keeps the collection small. Every row,
// spent or not, is gone a few minutes after it expires, which is why account
// erasure and the PDPA export need no entry for this collection.
ReauthProofSchema.index(
  { expires_at: 1 },
  { name: 'ttl_reauth_proof_expires_at', expireAfterSeconds: 0 },
);
