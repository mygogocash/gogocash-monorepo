import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type HydratedDocument, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { ClaimCandidate } from 'src/user/mycashback-claim';
import { MyCashbackClaimOtp } from 'src/user/schemas/mycashback-claim-otp.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';

import {
  AdminMyCashbackClaimPort,
  SPENT_CLAIM_CODE_HASH,
  type MyCashbackClaimChannel,
  type MyCashbackClaimCode,
  type MyCashbackClaimLink,
  type MyCashbackClaimSpend,
  type NewMyCashbackClaimCode,
} from './admin-mycashback-claim.port';
import { PostgresAdminMyCashbackClaimAdapter } from './admin-mycashback-claim.postgres.adapter';

type StoredCode = HydratedDocument<MyCashbackClaimOtp>;

/**
 * The document behind each code `findCode` answered. Module-private: the
 * code the service holds is a plain copy of its state, and only this adapter
 * reads the document back, so that a wrong attempt and the spend save the
 * document that was read (its version, and only the paths that changed), as
 * the service did before the move.
 */
const DOCUMENTS = new WeakMap<MyCashbackClaimCode, StoredCode>();

function documentOf(code: MyCashbackClaimCode): StoredCode {
  const doc = DOCUMENTS.get(code);
  if (!doc) throw new TypeError('not a code this MongoDB adapter read');
  return doc;
}

/** The fields a claim reads of a MyCashback account. */
const CANDIDATE_FIELDS = { phoneNumber: 1, email: 1, banned: 1 } as const;
type CandidateRow = {
  _id: unknown;
  phoneNumber?: string | null;
  email?: string | null;
  banned?: boolean | null;
};

function candidatesOf(rows: CandidateRow[]): ClaimCandidate[] {
  return rows.map((row) => ({
    id: String(row._id),
    phoneNumber: row.phoneNumber,
    email: row.email,
    banned: row.banned,
  }));
}

/**
 * #6405 Part Q1b, PR B: the MyCashback claim's data access on MongoDB, the
 * calls `AdminMyCashbackClaimService` made before the move, unchanged.
 */
@Injectable()
export class MongoAdminMyCashbackClaimAdapter extends AdminMyCashbackClaimPort {
  constructor(
    @InjectModel(MyCashbackClaimOtp.name)
    private readonly otpModel: Model<MyCashbackClaimOtp>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
  ) {
    super();
  }

  async deleteExpiredCodes(
    channel: MyCashbackClaimChannel,
    target: string,
    now: Date,
  ): Promise<void> {
    await this.otpModel
      .deleteMany({
        channel,
        target,
        verified: { $ne: true },
        expiresAt: { $lte: now },
      })
      .exec();
  }

  async hasLiveCodeOfAnotherMember(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    now: Date,
  ): Promise<boolean> {
    const live = await this.otpModel
      .findOne({
        channel,
        target,
        userId: { $ne: new Types.ObjectId(memberId) },
        verified: { $ne: true },
        otpHash: { $ne: SPENT_CLAIM_CODE_HASH },
        expiresAt: { $gt: now },
      })
      .select({ _id: 1 })
      .lean()
      .exec();
    return live !== null;
  }

  async storeCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    code: NewMyCashbackClaimCode,
  ): Promise<'stored' | 'duplicate'> {
    try {
      await this.otpModel
        .findOneAndUpdate(
          { userId: new Types.ObjectId(memberId), channel, target },
          {
            $set: {
              otpHash: code.otpHash,
              deliveryEmail: code.deliveryEmail,
              expiresAt: code.expiresAt,
              attempts: 0,
              verified: false,
            },
          },
          { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
        )
        .exec();
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
    return 'stored';
  }

  async giveUpCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    otpHash: string,
  ): Promise<void> {
    await this.otpModel
      .deleteOne({
        userId: new Types.ObjectId(memberId),
        channel,
        target,
        otpHash,
      })
      .exec();
  }

  async findCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
  ): Promise<MyCashbackClaimCode | null> {
    const doc = await this.otpModel
      .findOne({ userId: new Types.ObjectId(memberId), channel, target })
      .exec();
    if (!doc) return null;
    const code: MyCashbackClaimCode = {
      verified: doc.verified,
      otpHash: doc.otpHash,
      expiresAt: doc.expiresAt,
      attempts: doc.attempts,
      deliveryEmail: doc.deliveryEmail,
    };
    DOCUMENTS.set(code, doc);
    return code;
  }

  async countWrongAttempt(code: MyCashbackClaimCode): Promise<void> {
    const doc = documentOf(code);
    doc.attempts += 1;
    await doc.save();
  }

  async findAccountsByPhone(
    phoneNumbers: readonly string[],
    limit: number,
  ): Promise<ClaimCandidate[]> {
    const rows = await this.myCashbackModel
      .find({ phoneNumber: { $in: [...phoneNumbers] } })
      .select(CANDIDATE_FIELDS)
      .limit(limit)
      .lean()
      .exec();
    return candidatesOf(rows as unknown as CandidateRow[]);
  }

  async findAccountsByEmail(
    emails: readonly string[],
    limit: number,
  ): Promise<ClaimCandidate[]> {
    const rows = await this.myCashbackModel
      .find({ email: { $in: [...emails] } })
      .collation({ locale: 'en', strength: 2 })
      .select(CANDIDATE_FIELDS)
      .limit(limit)
      .lean()
      .exec();
    return candidatesOf(rows as unknown as CandidateRow[]);
  }

  async findLinkHolder(
    accountId: string,
    tx: TransactionToken,
  ): Promise<string | null> {
    const holder = await this.userModel
      .findOne({ mycashback_linked_ids: new Types.ObjectId(accountId) })
      .select({ _id: 1 })
      .session(mongoSessionOf(tx))
      .lean()
      .exec();
    return holder ? String(holder._id) : null;
  }

  async linkToMember(
    memberId: string,
    accountId: string,
    link: MyCashbackClaimLink,
    tx: TransactionToken,
  ): Promise<boolean> {
    try {
      const updated = await this.userModel
        .updateOne(
          {
            _id: new Types.ObjectId(memberId),
            disabled: { $ne: true },
            anonymized_at: null,
            deletion_requested_at: null,
          },
          {
            $addToSet: {
              mycashback_linked_ids: new Types.ObjectId(accountId),
            },
            $set: {
              mycashback_linked_at: link.linkedAt,
              mycashback_linked_by: link.linkedBy,
            },
            $unset: { mycashback_link_released_at: 1 },
          },
          { session: mongoSessionOf(tx) },
        )
        .exec();
      return updated.matchedCount === 1;
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async spendCode(
    code: MyCashbackClaimCode,
    spend: MyCashbackClaimSpend,
    tx: TransactionToken,
  ): Promise<void> {
    const doc = documentOf(code);
    const session = mongoSessionOf(tx);
    doc.verified = true;
    doc.otpHash = SPENT_CLAIM_CODE_HASH;
    doc.verifiedAt = spend.verifiedAt;
    doc.linkedMyCashbackIds = spend.linked.map((id) => new Types.ObjectId(id));
    doc.conflictedMyCashbackIds = spend.conflicted.map(
      (id) => new Types.ObjectId(id),
    );
    await doc.save({ session });
  }
}

export const ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER: Provider = {
  provide: AdminMyCashbackClaimPort,
  useFactory: (
    pool: Pool | null | undefined,
    otpModel: Model<MyCashbackClaimOtp> | undefined,
    userModel: Model<User> | undefined,
    myCashbackModel: Model<UserMyCashback> | undefined,
  ): AdminMyCashbackClaimPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminMyCashbackClaimAdapter(pool);
    }
    if (!otpModel || !userModel || !myCashbackModel) {
      throw new Error(
        'MyCashbackClaimOtp, User, and UserMyCashback Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminMyCashbackClaimAdapter(
      otpModel,
      userModel,
      myCashbackModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(MyCashbackClaimOtp.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
  ],
};
