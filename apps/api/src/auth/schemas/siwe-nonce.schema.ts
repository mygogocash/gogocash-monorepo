import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import {
  ADD_SIGN_IN_PURPOSES,
  type AddSignInPurpose,
} from './reauth-proof.schema';

export type SiweNonceDocument = HydratedDocument<SiweNonce>;

/**
 * Short-lived single-use nonce for EIP-4361 (SIWE) sign-in.
 *
 * Written by `GET /auth/siwe-nonce?address=…`, consumed (deleted) inside
 * `signInMiniPaySiwe` when the verified SIWE message's `Nonce:` field matches
 * a pending record **bound to the same wallet address**. Binding the address at
 * issue time stops a nonce fetched for wallet A from authenticating wallet B
 * (malicious-dapp replay across accounts). The TTL index anchored on the
 * Mongoose `createdAt` timestamp expires orphaned nonces automatically so
 * nothing piles up; the unique index ensures random collisions would fail the
 * insert rather than silently overwrite.
 *
 * #3670 slice 2c: `POST /auth/reauth/minipay-nonce` stores the nonce for a
 * MiniPay "prove it's you" in this same collection, with `user_id` and
 * `purpose` set. Only that proof spends it, for the same member, wallet and
 * purpose; MiniPay sign-in and linking consume only nonces without a
 * `purpose`. Neither field is indexed: every consume finds the row by its
 * unique `nonce`. Rows are gone minutes after their TTL, so account erasure
 * and the PDPA export need no entry for them, as for `reauth_proofs`.
 */
@Schema({ timestamps: true })
export class SiweNonce {
  @Prop({ required: true, unique: true, index: true })
  nonce: string;

  /** Lowercase `0x`-prefixed EOA the nonce was issued for. */
  @Prop({ required: true, index: true })
  address: string;

  /** #3670 slice 2c: the member a proof nonce was issued to; unset for sign-in. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  user_id?: Types.ObjectId;

  /** #3670 slice 2c: the add route a proof nonce is for; unset for sign-in. */
  @Prop({ type: String, required: false, enum: ADD_SIGN_IN_PURPOSES })
  purpose?: AddSignInPurpose;
}

export const SIWE_NONCE_TTL_SECONDS = 5 * 60;

export const SiweNonceSchema = SchemaFactory.createForClass(SiweNonce);

// TTL on Mongoose's `createdAt` (supplied by `timestamps: true`) — one
// timestamp field instead of two keeps the insert path simple and can't
// drift out of sync.
SiweNonceSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: SIWE_NONCE_TTL_SECONDS },
);
