import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  PLAY_INTEGRITY_ACTIONS,
  type PlayIntegrityActionName,
} from '../play-integrity-actions';
import { PLAY_INTEGRITY_REMEDIATIONS } from '../play-integrity-verdict';

export const PLAY_INTEGRITY_VERDICT_COLLECTION = 'play_integrity_verdicts';

/** Same retention as the payout shadow histogram: long enough to judge a rollout. */
export const PLAY_INTEGRITY_VERDICT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type PlayIntegrityVerdictOutcome =
  'pass' | 'fail' | 'missing' | 'outage';
export type PlayIntegrityVerdictMode = 'shadow' | 'enforce' | 'require';

export type PlayIntegrityVerdictDocument =
  HydratedDocument<PlayIntegrityVerdict>;

/**
 * Coarse labels from the verdict. Deliberately NOT the payload: no nonce, no
 * certificate digests (only whether one matched), no device recall bits —
 * nothing that could fingerprint or track a device, which Play Integrity terms
 * §3 forbid.
 */
@Schema({ _id: false })
export class PlayIntegrityVerdictSignals {
  @Prop({ type: String })
  app_recognition?: string;

  @Prop({ type: String })
  app_version_code?: string;

  @Prop({ type: Boolean })
  cert_match?: boolean;

  @Prop({ type: [String], default: [] })
  device_labels: string[];

  @Prop({ type: String })
  device_activity_level?: string;

  @Prop({ type: Number })
  sdk_version?: number;

  @Prop({ type: String })
  licensing?: string;

  @Prop({ type: String })
  play_protect?: string;

  @Prop({ type: [String], default: [] })
  apps_detected: string[];

  @Prop({ type: [String], default: [] })
  location_spoofing: string[];

  @Prop({ type: Boolean })
  is_testing_response?: boolean;
}

export const PlayIntegrityVerdictSignalsSchema = SchemaFactory.createForClass(
  PlayIntegrityVerdictSignals,
);

/**
 * One Play Integrity check on one money request: what was presented, what
 * Google said, and what the guard did about it. Written in every mode except
 * off, so shadow data exists before anyone is blocked. Keyed by member,
 * action and Idempotency-Key so admin review can line a verdict up with a
 * withdrawal without adding a field to the Withdraw money schema.
 */
@Schema({ collection: PLAY_INTEGRITY_VERDICT_COLLECTION, timestamps: true })
// autoIndex stays ON: a new empty collection whose TTL must exist before the
// first row, like PlayIntegrityChallenge.
export class PlayIntegrityVerdict {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true, enum: PLAY_INTEGRITY_ACTIONS })
  action: PlayIntegrityActionName;

  @Prop({ type: String, required: false })
  idempotency_key?: string;

  @Prop({
    type: String,
    required: true,
    enum: ['shadow', 'enforce', 'require'],
  })
  mode: PlayIntegrityVerdictMode;

  @Prop({
    type: String,
    required: true,
    enum: ['pass', 'fail', 'missing', 'outage'],
  })
  outcome: PlayIntegrityVerdictOutcome;

  @Prop({ type: Boolean, required: true })
  blocked: boolean;

  @Prop({ type: [String], default: [] })
  reasons: string[];

  @Prop({ type: [String], default: [] })
  risk_signals: string[];

  @Prop({ type: String, required: false, enum: PLAY_INTEGRITY_REMEDIATIONS })
  remediation?: string;

  /** The client's own IntegrityErrorCode, if it sent one. Attacker-controlled. */
  @Prop({ type: Number, required: false })
  client_error_code?: number;

  @Prop({ type: Number, required: false })
  decode_ms?: number;

  @Prop({ type: PlayIntegrityVerdictSignalsSchema, default: () => ({}) })
  signals: PlayIntegrityVerdictSignals;

  @Prop({ type: Date, required: true })
  expires_at: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const PlayIntegrityVerdictSchema =
  SchemaFactory.createForClass(PlayIntegrityVerdict);

PlayIntegrityVerdictSchema.index(
  { expires_at: 1 },
  { name: 'ttl_play_integrity_verdict_expires_at', expireAfterSeconds: 0 },
);

PlayIntegrityVerdictSchema.index(
  { user_id: 1, createdAt: -1 },
  { name: 'play_integrity_verdict_user_created' },
);
