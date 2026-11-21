import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { mongoCaseInsensitiveRegex, mongoFilter } from 'src/common/mongo-query';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';

import {
  type AdminCountrySet,
  mergeMarketScope,
} from '../scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import {
  type MembershipCountOptions,
  type MembershipCriteria,
  type MembershipPage,
  MembershipPort,
  type MembershipRow,
  type MembershipTierPatch,
  type MembershipTierRow,
  type NewMembershipTier,
} from './membership.port';
import { MembershipTier } from './schemas/membership-tier.schema';
import { Membership } from './schemas/membership.schema';

/**
 * The membership filter `MembershipService` built before the move, its
 * clauses in the order the criteria give them: `user_id` `$in` the members,
 * `status`, `will_renew` (true, or `$ne: true`), `tier_id` and `createdAt`
 * `$gte`. Ids go out as the ObjectIds the service sent.
 */
function membershipFilter(
  criteria: MembershipCriteria,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  for (const [criterion, value] of Object.entries(criteria)) {
    if (value === undefined) continue;
    switch (criterion as keyof MembershipCriteria) {
      case 'memberIds':
        filter.user_id = {
          $in: (value as readonly string[]).map((id) => new Types.ObjectId(id)),
        };
        break;
      case 'status':
        filter.status = value;
        break;
      case 'renews':
        filter.will_renew = value === true ? true : { $ne: true };
        break;
      case 'tierId':
        filter.tier_id = new Types.ObjectId(value as string);
        break;
      case 'createdSince':
        filter.createdAt = { $gte: value };
        break;
      default:
        throw new TypeError(`no membership criterion ${criterion}`);
    }
  }
  return filter;
}

/**
 * The filter of an admin's own membership of one member: the RevenueCat
 * memberships are the billing provider's (`source` `admin`, or null, which
 * also matches a membership that stores none).
 */
function adminMembershipOf(memberId: string): Record<string, unknown> {
  return {
    user_id: new Types.ObjectId(memberId),
    source: { $in: ['admin', null] },
  };
}

/**
 * `MembershipPort` on MongoDB (#6402 Part 21), the only file of
 * `MembershipService` that holds the User, MembershipTier and Membership
 * models. Each method is the query `MembershipService` sent before the move,
 * call for call, on the same Mongoose methods with the same arguments,
 * options and chain:
 *
 * - `listTiersInOrder`: `find().sort({ sort_order: 1 }).lean().exec()`;
 * - `createTier`: `create([tier], { session })`, the created document's
 *   `toObject()`. A list, not one document: `create` with one document does
 *   not use the session (the transaction port's rules);
 * - `findTierById`: `findById(id).session(session).lean().exec()`, with the
 *   run's session; with no token, the same chain without `.session()`;
 * - `findByIdAndUpdate`: `findByIdAndUpdate(id, { $set: patch }, {
 *   returnDocument: 'after', session }).lean().exec()`. The schema's
 *   timestamps add `updatedAt` to the `$set`, as before;
 * - `deleteTierById`: `deleteOne({ _id: id }, { session }).exec()`, answering
 *   its `deletedCount`;
 * - `bumpAssignmentFence`: `updateOne({ _id: id }, { $inc: {
 *   assignment_fence: 1 } }, { session, timestamps: false }).exec()`,
 *   answering its `matchedCount`;
 * - `countDocuments`: `countDocuments(filter)`, then `.session(session)` in a
 *   run (the tier delete's count) or `.maxTimeMS(5000)` when bounded (the
 *   stats), then `.exec()`;
 * - `listNewestFirst`: `find(filter).populate('user_id', 'email username')
 *   .populate('tier_id', 'name price currency').sort({ createdAt: -1 })
 *   .skip(skip).limit(limit).lean().exec()`;
 * - `assignTier`: `findOneAndUpdate({ user_id, source: { $in: ['admin',
 *   null] } }, [<the tier change's $set stage>], { returnDocument: 'after',
 *   updatePipeline: true, session }).populate('tier_id', 'name price
 *   currency').lean().exec()`. The pipeline reads the server's `$$NOW`, and
 *   the schema's timestamps add a stage for `updatedAt`, as before;
 * - `cancel`: `findOneAndUpdate(<the same filter>, { $set: { status,
 *   cancelled_at, cancellation_reason } }, { returnDocument: 'after' })
 *   .lean().exec()`;
 * - `hasMembership`: `exists({ user_id }).exec()`;
 * - `memberIdsInMarkets`: `find(<email or username search, merged with the
 *   market scope>).select('_id').lean()`, then `.maxTimeMS(5000)` when
 *   bounded, then `.exec()`; each id read back through `new
 *   Types.ObjectId(u._id?.toString())`, as the service read it;
 * - `memberInMarkets`: `exists(<the id, merged with the market scope>)
 *   .exec()`.
 *
 * No call catches: a store failure reaches the service unchanged.
 */
@Injectable()
export class MongoMembershipAdapter extends MembershipPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(MembershipTier.name)
    private readonly tierModel: Model<MembershipTier>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
  ) {
    super();
  }

  async listTiersInOrder(): Promise<MembershipTierRow[]> {
    return this.tierModel
      .find()
      .sort({ sort_order: 1 })
      .lean<MembershipTierRow[]>()
      .exec();
  }

  async createTier(
    tier: NewMembershipTier,
    tx: TransactionToken,
  ): Promise<MembershipTierRow> {
    const [created] = await this.tierModel.create([tier], {
      session: mongoSessionOf(tx),
    });
    return created.toObject() as unknown as MembershipTierRow;
  }

  async findTierById(
    id: string,
    tx?: TransactionToken,
  ): Promise<MembershipTierRow | null> {
    const query = this.tierModel.findById(new Types.ObjectId(id));
    // The service always reads in its run, as before; a read with no token
    // takes no session at all.
    if (tx) query.session(mongoSessionOf(tx));
    return query.lean<MembershipTierRow>().exec();
  }

  async findByIdAndUpdate(
    id: string,
    patch: MembershipTierPatch,
    tx: TransactionToken,
  ): Promise<MembershipTierRow | null> {
    return this.tierModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: patch },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean<MembershipTierRow>()
      .exec();
  }

  async deleteTierById(id: string, tx: TransactionToken): Promise<number> {
    const { deletedCount } = await this.tierModel
      .deleteOne(
        { _id: new Types.ObjectId(id) },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return deletedCount;
  }

  async bumpAssignmentFence(id: string, tx: TransactionToken): Promise<number> {
    const fence = await this.tierModel
      .updateOne(
        { _id: new Types.ObjectId(id) },
        { $inc: { assignment_fence: 1 } },
        { session: mongoSessionOf(tx), timestamps: false },
      )
      .exec();
    return fence.matchedCount;
  }

  async countDocuments(
    criteria: MembershipCriteria,
    options: MembershipCountOptions = {},
  ): Promise<number> {
    const query = this.membershipModel.countDocuments(
      mongoFilter(membershipFilter(criteria)),
    );
    if (options.tx) query.session(mongoSessionOf(options.tx));
    if (options.bounded) query.maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS);
    return query.exec();
  }

  async listNewestFirst(
    criteria: MembershipCriteria,
    page: MembershipPage,
  ): Promise<MembershipRow[]> {
    return this.membershipModel
      .find(mongoFilter(membershipFilter(criteria)))
      .populate('user_id', 'email username')
      .populate('tier_id', 'name price currency')
      .sort({ createdAt: -1 })
      .skip(page.skip)
      .limit(page.limit)
      .lean<MembershipRow[]>()
      .exec();
  }

  async assignTier(
    memberId: string,
    tierId: string,
    tx: TransactionToken,
  ): Promise<MembershipRow | null> {
    const tierObjectId = new Types.ObjectId(tierId);
    return this.membershipModel
      .findOneAndUpdate(
        adminMembershipOf(memberId),
        [
          {
            $set: {
              tier_id: tierObjectId,
              tier_assignment_started_at: {
                $cond: [
                  { $eq: ['$tier_id', tierObjectId] },
                  '$tier_assignment_started_at',
                  '$$NOW',
                ],
              },
            },
          },
        ],
        {
          returnDocument: 'after',
          updatePipeline: true,
          session: mongoSessionOf(tx),
        },
      )
      .populate('tier_id', 'name price currency')
      .lean<MembershipRow>()
      .exec();
  }

  async cancel(
    memberId: string,
    reason: string,
    at: Date,
  ): Promise<MembershipRow | null> {
    return this.membershipModel
      .findOneAndUpdate(
        adminMembershipOf(memberId),
        {
          $set: {
            status: 'cancelled',
            cancelled_at: at,
            cancellation_reason: reason,
          },
        },
        { returnDocument: 'after' },
      )
      .lean<MembershipRow>()
      .exec();
  }

  async hasMembership(memberId: string): Promise<boolean> {
    const existing = await this.membershipModel
      .exists({ user_id: new Types.ObjectId(memberId) })
      .exec();
    return Boolean(existing);
  }

  async memberIdsInMarkets(
    search: string | undefined,
    countrySet: AdminCountrySet,
    bounded: boolean,
  ): Promise<string[]> {
    const userMatch: Record<string, unknown> = {};
    if (search) {
      const searchRegex = mongoCaseInsensitiveRegex(search);
      userMatch.$or = [{ email: searchRegex }, { username: searchRegex }];
    }
    const read = this.userModel
      .find(mongoFilter(mergeMarketScope(userMatch, countrySet)))
      .select('_id')
      .lean();
    const matchingUsers = await (
      bounded ? read.maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS) : read
    ).exec();
    return matchingUsers.map((u) =>
      new Types.ObjectId(u._id?.toString()).toHexString(),
    );
  }

  async memberInMarkets(
    memberId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean> {
    const member = await this.userModel
      .exists(
        mongoFilter(
          mergeMarketScope({ _id: new Types.ObjectId(memberId) }, countrySet),
        ),
      )
      .exec();
    return Boolean(member);
  }
}

export const MEMBERSHIP_PORT_PROVIDER: Provider = {
  provide: MembershipPort,
  useClass: MongoMembershipAdapter,
};
