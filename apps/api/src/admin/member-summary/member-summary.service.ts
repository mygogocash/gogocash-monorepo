import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  ADMIN_V2_MEMBER_SUMMARY_ID_MESSAGE,
  ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE,
  adminV2MemberSummary,
  type AdminV2MemberSummary,
} from '@gogocash/contracts';
import { toIso2Server } from 'src/utils/country';
import { User } from 'src/user/schemas/user.schema';
import { buildWithdrawUserSummary } from 'src/withdraw/admin-user-summary';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  assertInScope,
  isEmptyCountryAssignment,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;
const MAX_TIME_MS = 5_000;

/**
 * Columns the summary is allowed to read. Contact, address, wallet and
 * bank fields stay off the query. `email_verified` is a boolean, not an
 * address.
 */
const USER_SELECT = [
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

type MemberSummaryRead = {
  summary: AdminV2MemberSummary;
  /** The market the read was held to. A stored label is its country code. */
  heldMarket: string;
};

type StoredMember = {
  _id?: Types.ObjectId | string;
  market?: unknown;
  createdAt?: Date | string;
  disabled?: unknown;
  wallet_frozen?: unknown;
  membership_tier?: unknown;
  merged_into_user_id?: unknown;
  anonymized_at?: Date | string | null;
  email_verified?: boolean;
  verified_phone_e164?: string;
  mycashback_linked_ids?: (Types.ObjectId | string)[] | null;
  deletion_scheduled_for?: Date | string | null;
};

type MoneyGroup = {
  _id?: unknown;
  count?: unknown;
  cashback_total?: unknown;
  withdrawn_total?: unknown;
};

/**
 * A missing or blank market is Thailand's, the same fold the withdrawal
 * detail uses. A stored label such as "Vietnam" is that country's code.
 */
function scopeMarket(value: unknown): string {
  if (typeof value !== 'string') return 'TH';
  return toIso2Server(value) || 'TH';
}

/** A country admin learns nothing about a member outside their markets. */
function inScope(market: string, access: AdminGeoAccess): boolean {
  try {
    assertInScope([market], access.countrySet);
    return true;
  } catch {
    return false;
  }
}

function counted(rows: readonly MoneyGroup[]): number {
  return rows.reduce((sum, row) => {
    return sum + (typeof row.count === 'number' ? row.count : 0);
  }, 0);
}

/**
 * #5708 S18 slice 3: one member, read only. `buildWithdrawUserSummary` is
 * called for the join time and the verified flags. Its profile (email,
 * phone, wallet address, street) is not returned and not logged.
 * `adminV2MemberSummary` is the only object that leaves.
 */
@Injectable()
export class MemberSummaryService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
  ) {}

  async getOne(id: string, access: AdminGeoAccess): Promise<MemberSummaryRead> {
    if (isEmptyCountryAssignment(access.countrySet)) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    if (!OBJECT_ID.test(id)) {
      throw new BadRequestException(ADMIN_V2_MEMBER_SUMMARY_ID_MESSAGE);
    }
    const user = (await this.userModel
      .findOne({ _id: id })
      .select(USER_SELECT)
      .lean()
      .exec()) as StoredMember | null;
    if (!user || !inScope(scopeMarket(user.market), access)) {
      throw new NotFoundException(ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE);
    }
    const profile = buildWithdrawUserSummary(user);
    if (!profile.createdAt) {
      throw new NotFoundException(ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE);
    }
    const heldMarket = scopeMarket(user.market);
    const objectId = new Types.ObjectId(id);
    const userMatch = mongoose.trusted({ $in: [objectId, id] });
    const [conversions, withdraws] = await Promise.all([
      this.conversionModel
        .aggregate<MoneyGroup>([
          {
            $match: {
              user_id: userMatch,
              conversion_status: mongoose.trusted({ $ne: 'rejected' }),
            },
          },
          {
            $group: {
              _id: mongoose.trusted({ $ifNull: ['$currency', 'THB'] }),
              count: mongoose.trusted({ $sum: 1 }),
              cashback_total: mongoose.trusted({
                $sum: { $ifNull: ['$locked_cashback', 0] },
              }),
            },
          },
        ])
        .option({ maxTimeMS: MAX_TIME_MS })
        .exec(),
      this.withdrawModel
        .aggregate<MoneyGroup>([
          {
            $match: {
              user_id: userMatch,
              status: mongoose.trusted({ $nin: ['rejected', 'returned'] }),
              $or: [
                { parent_withdraw_id: null },
                { parent_withdraw_id: mongoose.trusted({ $exists: false }) },
              ],
            },
          },
          {
            $group: {
              _id: mongoose.trusted({ $ifNull: ['$currency', 'THB'] }),
              count: mongoose.trusted({ $sum: 1 }),
              withdrawn_total: mongoose.trusted({
                $sum: { $ifNull: ['$amount_net', 0] },
              }),
            },
          },
        ])
        .option({ maxTimeMS: MAX_TIME_MS })
        .exec(),
    ]);
    const summary = adminV2MemberSummary({
      _id: id,
      createdAt: profile.createdAt,
      market: user.market,
      membership_tier: user.membership_tier,
      conversion_count: counted(conversions),
      withdrawal_count: counted(withdraws),
      anonymized_at: user.anonymized_at,
      merged_into_user_id: user.merged_into_user_id,
      disabled: user.disabled === true,
      wallet_frozen: user.wallet_frozen === true,
      deletion_scheduled: profile.deletionScheduledFor != null,
      email_verified: profile.emailVerified === true,
      phone_verified: profile.phoneVerified === true,
      linked_mycashback: profile.hasLinkedMyCashback === true,
      money: [
        ...conversions.map((group) => ({
          currency: group._id,
          cashback_total: group.cashback_total,
          withdrawn_total: 0,
        })),
        ...withdraws.map((group) => ({
          currency: group._id,
          cashback_total: 0,
          withdrawn_total: group.withdrawn_total,
        })),
      ],
    });
    if (!summary) {
      throw new NotFoundException(ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE);
    }
    return { summary, heldMarket };
  }
}
