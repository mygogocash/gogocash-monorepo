import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { UserIdentity } from 'src/user/schemas/user-identity.schema';
import { User } from 'src/user/schemas/user.schema';
import { isDuplicateKeyError } from 'src/user/unique-contact-fields';

import {
  UserContactOtp,
  type UserContactOtpDocument,
} from './schemas/user-contact-otp.schema';
import {
  CONTACT_SAVE_READ_FIELDS,
  UserContactOtpPort,
  type ContactOtpChannel,
  type ContactOtpMemberRow,
  type ContactSaveOutcome,
  type ContactSaveUpdate,
  type UserContactOtpSession,
} from './user-contact-otp.port';
import { PostgresUserContactOtpAdapter } from './user-contact-otp.postgres.adapter';

const MEMBER_ROW_FIELDS = [
  'market',
  'anonymized_at',
  ...CONTACT_SAVE_READ_FIELDS,
] as const;

/**
 * Module-private handle map from plain `UserContactOtpSession` objects to the
 * underlying Mongoose document so `recordFailedOtpAttempt` and
 * `markOtpVerified` save the exact loaded document without exposing document
 * methods across the port.
 */
const OTP_DOCUMENTS = new WeakMap<
  UserContactOtpSession,
  UserContactOtpDocument
>();

function documentOf(session: UserContactOtpSession): UserContactOtpDocument {
  const doc = OTP_DOCUMENTS.get(session);
  if (!doc) {
    throw new TypeError('not an OTP session this MongoDB adapter read');
  }
  return doc;
}

function toMemberRow(doc: Record<string, unknown>): ContactOtpMemberRow {
  const row: ContactOtpMemberRow = { _id: doc._id };
  for (const field of MEMBER_ROW_FIELDS) {
    if (doc[field] !== undefined) {
      row[field] = doc[field];
    }
  }
  return row;
}

/**
 * MongoDB implementation of `UserContactOtpPort`, preserving the exact queries,
 * `.exec()` calls, hydrated reads, and duplicate-key handling used by
 * `UserContactOtpService`.
 */
@Injectable()
export class MongoUserContactOtpAdapter extends UserContactOtpPort {
  constructor(
    @InjectModel(UserContactOtp.name)
    private readonly otpModel: Model<UserContactOtp>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(UserIdentity.name)
    private readonly identityModel: Model<UserIdentity>,
  ) {
    super();
  }

  async findMemberById(
    userId: Types.ObjectId,
  ): Promise<ContactOtpMemberRow | null> {
    const doc = await this.userModel.findById(userId).exec();
    if (!doc) return null;
    return toMemberRow(doc as unknown as Record<string, unknown>);
  }

  async upsertOtpSession(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    otpHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.otpModel
      .findOneAndUpdate(
        { userId, channel, target },
        {
          $set: {
            otpHash,
            expiresAt,
            attempts: 0,
            verified: false,
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      )
      .exec();
  }

  async deleteOtpByHash(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    otpHash: string,
  ): Promise<void> {
    await this.otpModel.deleteOne({ userId, channel, target, otpHash }).exec();
  }

  async findOtpSession(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
  ): Promise<UserContactOtpSession | null> {
    const doc = await this.otpModel.findOne({ userId, channel, target }).exec();
    if (!doc) return null;
    const session: UserContactOtpSession = {
      verified: doc.verified,
      otpHash: doc.otpHash,
      expiresAt: doc.expiresAt,
      attempts: doc.attempts,
    };
    OTP_DOCUMENTS.set(session, doc);
    return session;
  }

  async recordFailedOtpAttempt(session: UserContactOtpSession): Promise<void> {
    const doc = documentOf(session);
    doc.attempts += 1;
    await doc.save();
  }

  async markOtpVerified(
    session: UserContactOtpSession,
    consumedOtpHash: string,
    expiresAt: Date,
  ): Promise<void> {
    const doc = documentOf(session);
    doc.verified = true;
    doc.otpHash = consumedOtpHash;
    doc.expiresAt = expiresAt;
    await doc.save();
  }

  async hasActiveVerifiedProof(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    now: Date,
  ): Promise<boolean> {
    const proof = await this.otpModel
      .findOne({
        userId,
        channel,
        target,
        verified: true,
        expiresAt: { $gt: now },
      })
      .exec();
    return Boolean(proof);
  }

  async consumeVerifiedProof(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
  ): Promise<void> {
    await this.otpModel
      .deleteOne({
        userId,
        channel,
        target,
        verified: true,
      })
      .exec();
  }

  async isEmailTakenByOther(
    email: string,
    excludeUserId: Types.ObjectId,
  ): Promise<boolean> {
    const taken = await this.userModel
      .findOne({
        email,
        _id: { $ne: excludeUserId },
      })
      .select({ _id: 1 })
      .lean()
      .exec();
    return Boolean(taken);
  }

  async listReleasedIdentityProviders(
    userId: Types.ObjectId,
  ): Promise<Array<{ provider?: unknown }>> {
    return (await this.identityModel
      .find({ user_id: userId, released: false })
      .select('provider')
      .lean()
      .exec()) as Array<{ provider?: unknown }>;
  }

  async saveMemberContactWithCas(
    filter: Record<string, unknown>,
    update: ContactSaveUpdate,
  ): Promise<ContactSaveOutcome> {
    let saved: unknown = null;
    try {
      saved = await this.userModel
        .findOneAndUpdate(filter, update, { returnDocument: 'after' })
        .exec();
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return 'duplicate';
      }
      throw error;
    }
    return saved ? 'saved' : 'stale';
  }
}

export const USER_CONTACT_OTP_PORT_PROVIDER: Provider = {
  provide: UserContactOtpPort,
  useFactory: (
    pool?: Pool | null,
    otpModel?: Model<UserContactOtp>,
    userModel?: Model<User>,
    identityModel?: Model<UserIdentity>,
  ): UserContactOtpPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresUserContactOtpAdapter(pool);
    }
    if (!otpModel || !userModel || !identityModel) {
      throw new Error(
        'UserContactOtp, User, and UserIdentity models are required when DATA_STORE is mongo',
      );
    }
    return new MongoUserContactOtpAdapter(otpModel, userModel, identityModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(UserContactOtp.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(UserIdentity.name), optional: true },
  ],
};
