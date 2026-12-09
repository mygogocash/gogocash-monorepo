import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  PlayIntegrityPort,
  type ConsumedPlayIntegrityChallenge,
  type PlayIntegrityChallengeInsert,
  type PlayIntegrityChallengeRow,
  type PlayIntegrityVerdictInsert,
  type PlayIntegrityVerdictRow,
  type PlayIntegrityVerdictSignalRow,
} from './play-integrity.port';
import { PostgresPlayIntegrityAdapter } from './play-integrity.postgres.adapter';
import { PlayIntegrityChallenge } from './schemas/play-integrity-challenge.schema';
import { PlayIntegrityVerdict } from './schemas/play-integrity-verdict.schema';

/**
 * `PlayIntegrityPort` on MongoDB (#6399 Part 2). The commands are the ones
 * the three services sent before the move. Challenge consume is a hydrated
 * `findOneAndUpdate` (`returnDocument: 'after'`) so the schema's casts still
 * run. The member reads are `find().lean()`. Nothing here calls Google, and
 * nothing here opens a transaction. A duplicate nonce hash and every other
 * store error are rethrown.
 */
@Injectable()
export class MongoPlayIntegrityAdapter extends PlayIntegrityPort {
  constructor(
    @InjectModel(PlayIntegrityChallenge.name)
    private readonly challengeModel: Model<PlayIntegrityChallenge>,
    @InjectModel(PlayIntegrityVerdict.name)
    private readonly verdictModel: Model<PlayIntegrityVerdict>,
  ) {
    super();
  }

  async insertChallenge(row: PlayIntegrityChallengeInsert): Promise<void> {
    await this.challengeModel.create({
      nonce_hash: row.nonceHash,
      user_id: new Types.ObjectId(row.userId),
      action: row.action,
      ...(row.idempotencyKey ? { idempotency_key: row.idempotencyKey } : {}),
      status: 'issued',
      expires_at: row.expiresAt,
    });
  }

  async consumeIssuedChallenge(input: {
    nonceHash: string;
    userId: string;
    action: PlayIntegrityChallengeInsert['action'];
    now: Date;
  }): Promise<ConsumedPlayIntegrityChallenge | null> {
    const challenge = await this.challengeModel
      .findOneAndUpdate(
        {
          nonce_hash: input.nonceHash,
          user_id: new Types.ObjectId(input.userId),
          action: input.action,
          status: 'issued',
          expires_at: { $gt: input.now },
        },
        { $set: { status: 'consumed', consumed_at: input.now } },
        { returnDocument: 'after' },
      )
      .exec();
    if (!challenge) return null;
    return {
      idempotencyKey: challenge.idempotency_key,
      createdAt: challenge.createdAt,
      expiresAt: challenge.expires_at,
    };
  }

  async insertVerdict(row: PlayIntegrityVerdictInsert): Promise<void> {
    await this.verdictModel.create({
      user_id: new Types.ObjectId(row.userId),
      action: row.action,
      ...(row.idempotencyKey ? { idempotency_key: row.idempotencyKey } : {}),
      mode: row.mode,
      outcome: row.outcome,
      blocked: row.blocked,
      reasons: row.reasons,
      risk_signals: row.riskSignals,
      ...(row.remediation ? { remediation: row.remediation } : {}),
      ...(row.clientErrorCode !== undefined
        ? { client_error_code: row.clientErrorCode }
        : {}),
      ...(row.decodeMs !== undefined ? { decode_ms: row.decodeMs } : {}),
      signals: row.signals,
      expires_at: row.expiresAt,
    });
  }

  async findChallengesForMember(
    userId: string,
  ): Promise<PlayIntegrityChallengeRow[]> {
    const rows = await this.challengeModel
      .find({ user_id: new Types.ObjectId(userId) })
      .lean();
    return rows.map((row) => ({
      action: row.action,
      status: row.status,
      createdAt: row.createdAt,
      expires_at: row.expires_at,
      ...(row.consumed_at !== undefined
        ? { consumed_at: row.consumed_at }
        : {}),
    }));
  }

  async findVerdictsForMember(
    userId: string,
  ): Promise<PlayIntegrityVerdictRow[]> {
    const rows = await this.verdictModel
      .find({ user_id: new Types.ObjectId(userId) })
      .lean();
    return rows.map((row) => ({
      action: row.action,
      ...(row.idempotency_key !== undefined
        ? { idempotency_key: row.idempotency_key }
        : {}),
      mode: row.mode,
      outcome: row.outcome,
      blocked: row.blocked,
      reasons: row.reasons,
      risk_signals: row.risk_signals,
      ...(row.remediation !== undefined
        ? { remediation: row.remediation }
        : {}),
      ...(row.client_error_code !== undefined
        ? { client_error_code: row.client_error_code }
        : {}),
      ...(row.decode_ms !== undefined ? { decode_ms: row.decode_ms } : {}),
      signals: signalRow(row.signals),
      createdAt: row.createdAt,
      expires_at: row.expires_at,
    }));
  }

  async deleteChallengesForMember(userId: string): Promise<number> {
    const result = await this.challengeModel.deleteMany({
      user_id: new Types.ObjectId(userId),
    });
    return result.deletedCount ?? 0;
  }

  async deleteVerdictsForMember(userId: string): Promise<number> {
    const result = await this.verdictModel.deleteMany({
      user_id: new Types.ObjectId(userId),
    });
    return result.deletedCount ?? 0;
  }
}

const SIGNAL_KEYS = [
  'app_recognition',
  'app_version_code',
  'cert_match',
  'device_labels',
  'device_activity_level',
  'sdk_version',
  'licensing',
  'play_protect',
  'apps_detected',
  'location_spoofing',
  'is_testing_response',
] as const;

function signalRow(value: unknown): PlayIntegrityVerdictSignalRow | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of SIGNAL_KEYS) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

/** The Play Integrity port, routed by `DATA_STORE` (`mongo` default, `postgres` fail-closed). */
export const PLAY_INTEGRITY_PORT_PROVIDER: Provider = {
  provide: PlayIntegrityPort,
  useFactory: (
    pool: Pool | null | undefined,
    challengeModel: Model<PlayIntegrityChallenge> | undefined,
    verdictModel: Model<PlayIntegrityVerdict> | undefined,
  ): PlayIntegrityPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresPlayIntegrityAdapter(pool);
    }
    if (!challengeModel || !verdictModel) {
      throw new Error(
        'MongoPlayIntegrityAdapter requires PlayIntegrityChallenge and PlayIntegrityVerdict models when DATA_STORE is mongo.',
      );
    }
    return new MongoPlayIntegrityAdapter(challengeModel, verdictModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(PlayIntegrityChallenge.name), optional: true },
    { token: getModelToken(PlayIntegrityVerdict.name), optional: true },
  ],
};
