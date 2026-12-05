import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { affSub1ForUserId } from 'src/withdraw/conversion-user-id.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { MembershipTier } from '../membership/schemas/membership-tier.schema';
import { Membership } from '../membership/schemas/membership.schema';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import {
  MEMBER_MERGE_MEMBERSHIP_PROJECTION,
  MEMBER_MERGE_SCOPE_PROJECTION,
  MEMBER_MERGE_USER_PROJECTION,
  memberMergeIdForms,
  type MemberMergeMembershipRow,
  type MemberMergeUserRow,
} from './member-merge-facts';
import {
  MemberMergePort,
  type MemberMergePointRow,
  type MemberMergeUserFields,
  type MemberMergeWithdrawalStatusRow,
} from './member-merge.port';

/** Each read stops after this long instead of scanning on (main: `READ_MAX_TIME_MS`). */
const READ_MAX_TIME_MS = 5_000;
/** Main's `MEMBERSHIP_ROWS_MAX`: a bound, not a page. */
const MEMBERSHIP_ROWS_MAX = 10;
/**
 * What naming a kept account reads: its name, erasure and market. A copy of
 * the preview service's `MEMBER_MERGE_KEPT_NAME_PROJECTION`, which leaves the
 * service when Part 6 moves it onto this port.
 */
const KEPT_NAME_PROJECTION = {
  _id: 1,
  username: 1,
  anonymized_at: 1,
  market: 1,
} as const;

const USER_PROJECTION: Record<MemberMergeUserFields, Record<string, 1>> = {
  scope: MEMBER_MERGE_SCOPE_PROJECTION,
  facts: MEMBER_MERGE_USER_PROJECTION,
  kept_name: KEPT_NAME_PROJECTION,
};

/**
 * #6405 Part 5: `MemberMergePort` on MongoDB. Each method sends the read
 * `MemberMergePreviewService` sends on main (`member-merge-preview.service.ts`),
 * with the same filter in the same key order, the same projection, limit and
 * 5-second `maxTimeMS`, in the same chain order, `.lean()` and `.exec()`. The
 * hex ids the port takes become ObjectIds here exactly where main built
 * ObjectIds. The service moves onto it in Part 6.
 *
 * The three counts are not `async`: each returns its read's promise, as main
 * put the count itself into the preview's `Promise.all` array.
 */
@Injectable()
export class MongoMemberMergeAdapter extends MemberMergePort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(MembershipTier.name)
    private readonly membershipTierModel: Model<MembershipTier>,
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel: Model<UserAdmin>,
  ) {
    super();
  }

  /** Main: `user`, for the scope rows, the members and the kept account. */
  async findMember(
    memberId: string,
    fields: MemberMergeUserFields,
  ): Promise<MemberMergeUserRow | null> {
    const [row] = (await this.userModel
      .find({ _id: { $in: [new Types.ObjectId(memberId)] } })
      .select(USER_PROJECTION[fields])
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergeUserRow[];
    return row ?? null;
  }

  /** Main: `account`, the conversions count. */
  countConversions(memberId: string): Promise<number> {
    const id = new Types.ObjectId(memberId);
    return this.conversionModel
      .countDocuments({
        $or: [
          { user_id: memberMergeIdForms(id) },
          { aff_sub1: affSub1ForUserId(id) },
        ],
      })
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec();
  }

  /** Main: `account`, the friends-invited count. */
  countInvitedFriends(memberId: string): Promise<number> {
    return this.userModel
      .countDocuments({ referred_by: memberId })
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec();
  }

  /** Main: `withdrawals`. */
  async withdrawalStatuses(
    memberId: string,
  ): Promise<MemberMergeWithdrawalStatusRow[]> {
    return (await this.withdrawModel
      .find({ user_id: memberMergeIdForms(new Types.ObjectId(memberId)) })
      .select({ _id: 0, status: 1 })
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergeWithdrawalStatusRow[];
  }

  /** Main: `account`, the payout-methods count. */
  countPayoutMethods(memberId: string): Promise<number> {
    return this.withdrawMethodModel
      .countDocuments({
        user_id: memberMergeIdForms(new Types.ObjectId(memberId)),
      })
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec();
  }

  /** Main: `questPointsThisMonth`. */
  async pointMovements(
    memberId: string,
    from: Date,
    before: Date,
  ): Promise<MemberMergePointRow[]> {
    return (await this.pointModel
      .find({
        user_id: memberMergeIdForms(new Types.ObjectId(memberId)),
        createdAt: { $gte: from, $lt: before },
      })
      .select({ _id: 0, type: 1, point: 1 })
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergePointRow[];
  }

  /** Main: `membership`, the rows. */
  async memberships(memberId: string): Promise<MemberMergeMembershipRow[]> {
    return (await this.membershipModel
      .find({ user_id: memberMergeIdForms(new Types.ObjectId(memberId)) })
      .select(MEMBER_MERGE_MEMBERSHIP_PROJECTION)
      .limit(MEMBERSHIP_ROWS_MAX)
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as MemberMergeMembershipRow[];
  }

  /** Main: `membership`, the tier's name. */
  async membershipTierName(tierId: string): Promise<{ name?: unknown } | null> {
    return (await this.membershipTierModel
      .findOne({ _id: new Types.ObjectId(tierId) })
      .select({ _id: 0, name: 1 })
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as { name?: unknown } | null;
  }

  /** Main: `adminName`. */
  async adminUsername(adminId: string): Promise<{ username?: unknown } | null> {
    return (await this.userAdminModel
      .findById(new Types.ObjectId(adminId))
      .select({ _id: 0, username: 1 })
      .lean()
      .maxTimeMS(READ_MAX_TIME_MS)
      .exec()) as unknown as { username?: unknown } | null;
  }
}

export const MEMBER_MERGE_PORT_PROVIDER: Provider = {
  provide: MemberMergePort,
  useClass: MongoMemberMergeAdapter,
};
