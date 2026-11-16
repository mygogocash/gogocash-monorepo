import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import { buildMyCashbackLinkOwnerFilter } from './mycashback-link';
import { User, type UserDocument } from './schemas/user.schema';
import {
  UserReadPort,
  type UserActivityMemberRow,
  type UserEmailVerifiedRow,
  type UserGoGoPassMemberRow,
  type UserMarketRow,
  type UserMemberSummaryRow,
  type UserMyCashbackClaimSubjectRow,
  type UserTermsAcceptanceRow,
} from './user-read.port';

/**
 * The same 2 seconds ProductAccessGate puts on its switch read. The member
 * read used this bound before the move (`GATE_READ_MAX_TIME_MS`).
 */
const USER_MARKET_READ_MAX_TIME_MS = 2_000;

/** The same 5 seconds AdminGoGoPassService puts on its member read. */
const GOGOPASS_MEMBER_READ_MAX_TIME_MS = 5_000;

const TERMS_ACCEPTANCE_SELECT =
  'terms_version_accepted terms_content_sha256_accepted terms_accepted_at age_attested_at';

const GOGOPASS_MEMBER_SELECT = '_id username market anonymized_at';

/** The same columns MemberSummaryService selects. Contact fields stay off. */
const MEMBER_SUMMARY_SELECT = [
  'market',
  'createdAt',
  'disabled',
  'wallet_frozen',
  'membership_tier',
  'merged_into_user_id',
  'anonymized_at',
  'email_verified',
  'verified_phone_e164',
  'mycashback_linked_ids',
  'deletion_scheduled_for',
].join(' ');

const ACTIVITY_MEMBER_SELECT = '_id market';

const CLAIM_SUBJECT_FIELDS = [
  'market',
  'country',
  'disabled',
  'anonymized_at',
  'deletion_requested_at',
] as const;

function plainClaimSubject(
  doc: UserMyCashbackClaimSubjectRow & Record<string, unknown>,
): UserMyCashbackClaimSubjectRow {
  const row: Record<string, unknown> = { _id: doc._id };
  for (const field of CLAIM_SUBJECT_FIELDS) {
    if (doc[field] !== undefined) row[field] = doc[field];
  }
  // A select wider than these fields must show up on the row. Hiding it
  // here would let that read pass the contract.
  for (const key of Object.keys(doc)) {
    if (key === '_id' || Object.prototype.hasOwnProperty.call(row, key)) {
      continue;
    }
    if (key.startsWith('_') || key.startsWith('$')) continue;
    if (typeof doc[key] === 'function') continue;
    row[key] = doc[key];
  }
  return row as UserMyCashbackClaimSubjectRow;
}

/**
 * `UserReadPort` on MongoDB, the `users` collection (#6399 Part 0). Each
 * method sends the command the caller sent before the move:
 * - `existsById`: `exists({ _id: ObjectId })`, which is a find of `_id`
 *   only, limit 1.
 * - `findMarketById`: `findById(id).select({ market: 1 }).maxTimeMS(2000).lean()`.
 * - `findEmailVerifiedById`: `findById(id).select({ email_verified: 1 }).lean()`.
 * - `findTermsAcceptanceById`: the Terms select, lean.
 * - `findGoGoPassMemberById`: the GoGoPass select, lean, `maxTimeMS` 5000.
 * - `findMyCashbackClaimSubjectById`: the claim select, hydrated, then a plain row.
 * - `findMemberSummaryById`: `findOne({ _id })` with the summary select, lean.
 * - `findActivityMemberById`: `findById` of `_id` and `market`, lean.
 * - `findActivityMemberByMyCashbackId`: the link-owner filter, lean.
 *
 * The lean rows are returned as the driver sent them. A projection is not
 * widened, and `_id` stays because `{ field: 1 }` keeps it.
 */
@Injectable()
export class MongoUserReadAdapter extends UserReadPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {
    super();
  }

  async existsById(id: string): Promise<boolean> {
    const found = await this.userModel.exists({
      _id: new Types.ObjectId(id),
    });
    return found != null;
  }

  async findMarketById(id: string): Promise<UserMarketRow | null> {
    const row = await this.userModel
      .findById(id)
      .select({ market: 1 })
      .maxTimeMS(USER_MARKET_READ_MAX_TIME_MS)
      .lean();
    return row as UserMarketRow | null;
  }

  async findEmailVerifiedById(
    id: string,
  ): Promise<UserEmailVerifiedRow | null> {
    const row = await this.userModel
      .findById(id)
      .select({ email_verified: 1 })
      .lean();
    return row as UserEmailVerifiedRow | null;
  }

  async findTermsAcceptanceById(
    id: string,
  ): Promise<UserTermsAcceptanceRow | null> {
    const row = await this.userModel
      .findById(id)
      .select(TERMS_ACCEPTANCE_SELECT)
      .lean();
    return row as UserTermsAcceptanceRow | null;
  }

  async findGoGoPassMemberById(
    id: string,
  ): Promise<UserGoGoPassMemberRow | null> {
    const row = await this.userModel
      .findById(new Types.ObjectId(id))
      .select(GOGOPASS_MEMBER_SELECT)
      .lean()
      .maxTimeMS(GOGOPASS_MEMBER_READ_MAX_TIME_MS)
      .exec();
    return row as UserGoGoPassMemberRow | null;
  }

  async findMyCashbackClaimSubjectById(
    id: string,
  ): Promise<UserMyCashbackClaimSubjectRow | null> {
    const doc = await this.userModel
      .findById(new Types.ObjectId(id))
      .select({
        market: 1,
        country: 1,
        disabled: 1,
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .exec();
    if (!doc) return null;
    return plainClaimSubject(
      doc as unknown as UserMyCashbackClaimSubjectRow & Record<string, unknown>,
    );
  }

  async findMemberSummaryById(
    id: string,
  ): Promise<UserMemberSummaryRow | null> {
    const row = await this.userModel
      .findOne({ _id: id })
      .select(MEMBER_SUMMARY_SELECT)
      .lean()
      .exec();
    return row as UserMemberSummaryRow | null;
  }

  async findActivityMemberById(
    id: string,
  ): Promise<UserActivityMemberRow | null> {
    const row = await this.userModel
      .findById(new Types.ObjectId(id))
      .select(ACTIVITY_MEMBER_SELECT)
      .lean()
      .exec();
    return row as UserActivityMemberRow | null;
  }

  async findActivityMemberByMyCashbackId(
    id: string,
  ): Promise<UserActivityMemberRow | null> {
    const filter = buildMyCashbackLinkOwnerFilter(id);
    if (!filter) return null;
    const row = await this.userModel
      .findOne(filter)
      .select(ACTIVITY_MEMBER_SELECT)
      .lean()
      .exec();
    return row as UserActivityMemberRow | null;
  }
}

/** The User read port, on MongoDB, for a module's providers. */
export const USER_READ_PORT_PROVIDER: Provider = {
  provide: UserReadPort,
  useClass: MongoUserReadAdapter,
};
