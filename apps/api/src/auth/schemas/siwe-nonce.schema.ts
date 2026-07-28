import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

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
 */
@Schema({ timestamps: true })
export class SiweNonce {
  @Prop({ required: true, unique: true, index: true })
  nonce: string;

  /** Lowercase `0x`-prefixed EOA the nonce was issued for. */
  @Prop({ required: true, index: true })
  address: string;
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
