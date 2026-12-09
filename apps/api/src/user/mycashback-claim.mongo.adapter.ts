import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type HydratedDocument, type Model } from 'mongoose';

import {
  MyCashbackClaimPort,
  SPENT_EMAIL_CLAIM_CODE_HASH,
  type MemberEmailClaimCode,
  type MemberEmailClaimSpend,
  type MyCashbackClaimAccount,
  type NewMemberEmailClaimCode,
} from './mycashback-claim.port';
import { MyCashbackClaimOtp } from './schemas/mycashback-claim-otp.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';

type StoredCode = HydratedDocument<MyCashbackClaimOtp>;

/**
 * The document behind each code `findEmailCode` answered. Module-private:
 * the code the service holds is a plain copy of its state, and only this
 * adapter reads the document back, so that a wrong attempt and the spend
 * save the document that was read (its version, and only the paths that
 * changed), as the service did before the move. The recordings pin those
 * saves' commands: `$set` holds only the changed paths, and `$inc: { __v: 1 }`
 * is sent only when a list changed.
 */
const DOCUMENTS = new WeakMap<MemberEmailClaimCode, StoredCode>();

function documentOf(code: MemberEmailClaimCode): StoredCode {
  const doc = DOCUMENTS.get(code);
  if (!doc) throw new TypeError('not a code this MongoDB adapter read');
  return doc;
}

/**
 * The account rows as the store answered them, with `_id` renamed to `id`:
 * the projection decides the fields, so a dropped projection shows in the
 * answer.
 */
function accountsOf(rows: Array<{ _id: unknown }>): MyCashbackClaimAccount[] {
  return rows.map(({ _id, ...fields }) => ({ ...fields, id: String(_id) }));
}

/**
 * #6399 Part 12, PR B: the member MyCashback claim's data access on MongoDB,
 * the calls `MyCashbackClaimService` made before the move, unchanged: the
 * same Mongoose methods, filters, chains and options.
 */
@Injectable()
export class MongoMyCashbackClaimAdapter extends MyCashbackClaimPort {
  constructor(
    @InjectModel(MyCashbackClaimOtp.name)
    private readonly otpModel: Model<MyCashbackClaimOtp>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
  ) {
    super();
  }

  async findAccountsByPhone(
    phoneNumbers: readonly string[],
    limit: number,
  ): Promise<MyCashbackClaimAccount[]> {
    const rows = await this.myCashbackModel
      .find({ phoneNumber: { $in: [...phoneNumbers] } })
      .select({ phoneNumber: 1 })
      .limit(limit)
      .lean()
      .exec();
    return accountsOf(rows as unknown as Array<{ _id: unknown }>);
  }

  async findAccountsByEmail(
    emails: readonly string[],
    limit: number,
  ): Promise<MyCashbackClaimAccount[]> {
    const rows = await this.myCashbackModel
      .find({ email: { $in: [...emails] } })
      .select({ email: 1 })
      .limit(limit)
      .lean()
      .exec();
    return accountsOf(rows as unknown as Array<{ _id: unknown }>);
  }

  async findLinkHolder(accountId: string): Promise<string | null> {
    const holder = await this.userModel
      .findOne({ mycashback_linked_ids: new Types.ObjectId(accountId) })
      .select({ _id: 1 })
      .lean()
      .exec();
    return holder ? String((holder as { _id: unknown })._id) : null;
  }

  async linkToMember(
    memberId: string,
    accountId: string,
  ): Promise<'linked' | 'held'> {
    try {
      await this.userModel
        .updateOne(
          { _id: new Types.ObjectId(memberId) },
          {
            $addToSet: {
              mycashback_linked_ids: new Types.ObjectId(accountId),
            },
          },
        )
        .exec();
    } catch (error) {
      // `uniq_user_mycashback_linked_id` decides: another member holds the
      // account. The service tested exactly this code before the move.
      if ((error as { code?: number })?.code === 11000) return 'held';
      throw error;
    }
    return 'linked';
  }

  async storeEmailCode(
    memberId: string,
    target: string,
    code: NewMemberEmailClaimCode,
  ): Promise<void> {
    await this.otpModel
      .findOneAndUpdate(
        { userId: new Types.ObjectId(memberId), channel: 'email', target },
        {
          $set: {
            otpHash: code.otpHash,
            expiresAt: code.expiresAt,
            attempts: 0,
            verified: false,
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      )
      .exec();
  }

  async giveUpEmailCode(
    memberId: string,
    target: string,
    otpHash: string,
  ): Promise<void> {
    await this.otpModel
      .deleteOne({
        userId: new Types.ObjectId(memberId),
        channel: 'email',
        target,
        otpHash,
      })
      .exec();
  }

  async findEmailCode(
    memberId: string,
    target: string,
  ): Promise<MemberEmailClaimCode | null> {
    const doc = await this.otpModel
      .findOne({
        userId: new Types.ObjectId(memberId),
        channel: 'email',
        target,
      })
      .exec();
    if (!doc) return null;
    const code: MemberEmailClaimCode = {
      verified: doc.verified,
      otpHash: doc.otpHash,
      expiresAt: doc.expiresAt,
      attempts: doc.attempts,
    };
    DOCUMENTS.set(code, doc);
    return code;
  }

  async countWrongAttempt(code: MemberEmailClaimCode): Promise<void> {
    const doc = documentOf(code);
    doc.attempts += 1;
    await doc.save();
  }

  async spendCode(
    code: MemberEmailClaimCode,
    spend: MemberEmailClaimSpend,
  ): Promise<void> {
    const doc = documentOf(code);
    doc.verified = true;
    doc.otpHash = SPENT_EMAIL_CLAIM_CODE_HASH;
    doc.verifiedAt = spend.verifiedAt;
    doc.linkedMyCashbackIds = spend.linked.map((id) => new Types.ObjectId(id));
    doc.conflictedMyCashbackIds = spend.conflicted.map(
      (id) => new Types.ObjectId(id),
    );
    await doc.save();
  }
}

export const MYCASHBACK_CLAIM_PORT_PROVIDER: Provider = {
  provide: MyCashbackClaimPort,
  useClass: MongoMyCashbackClaimAdapter,
};
