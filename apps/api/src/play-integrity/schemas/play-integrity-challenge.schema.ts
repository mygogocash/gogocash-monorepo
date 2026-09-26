import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  PLAY_INTEGRITY_ACTIONS,
  type PlayIntegrityActionName,
} from '../play-integrity-actions';

export const PLAY_INTEGRITY_CHALLENGE_COLLECTION = 'play_integrity_challenges';

/** How long a nonce may wait for its token, matching Google's codelab. */
export const PLAY_INTEGRITY_CHALLENGE_TTL_MS = 5 * 60_000;

export type PlayIntegrityChallengeStatus = 'issued' | 'consumed';

export type PlayIntegrityChallengeDocument =
  HydratedDocument<PlayIntegrityChallenge>;

/**
 * One single-use nonce, minted by POST /play-integrity/challenge for one member
 * and one money action, and consumed by PlayIntegrityGuard.
 *
 * Only `nonce_hash` (SHA-256 hex) is stored, never the nonce itself: a
 * database read must not yield a nonce that could still be redeemed.
 */
@Schema({ collection: PLAY_INTEGRITY_CHALLENGE_COLLECTION, timestamps: true })
// autoIndex stays ON: this is a new empty collection, and the unique nonce
// fence and the TTL must exist before the first challenge is issued. Same
// choice as RewardedAdPermit and WithdrawSchema.
export class PlayIntegrityChallenge {
  @Prop({ type: String, required: true })
  nonce_hash: string;

  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true, enum: PLAY_INTEGRITY_ACTIONS })
  action: PlayIntegrityActionName;

  /** When set, the guarded request must carry this exact Idempotency-Key. */
  @Prop({ type: String, required: false })
  idempotency_key?: string;

  @Prop({ type: String, required: true, enum: ['issued', 'consumed'] })
  status: PlayIntegrityChallengeStatus;

  @Prop({ type: Date, required: true })
  expires_at: Date;

  @Prop({ type: Date, required: false })
  consumed_at?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const PlayIntegrityChallengeSchema = SchemaFactory.createForClass(
  PlayIntegrityChallenge,
);

PlayIntegrityChallengeSchema.index(
  { nonce_hash: 1 },
  { name: 'uniq_play_integrity_challenge_nonce_hash', unique: true },
);

// Mongo's TTL sweep runs about once a minute, so the guard also filters on
// `expires_at > now`; the index only keeps the collection small.
PlayIntegrityChallengeSchema.index(
  { expires_at: 1 },
  { name: 'ttl_play_integrity_challenge_expires_at', expireAfterSeconds: 0 },
);

// Account erasure deletes by member.
PlayIntegrityChallengeSchema.index(
  { user_id: 1 },
  { name: 'play_integrity_challenge_user' },
);
