import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoFilter } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import type { GoGoPassIndexInfo } from 'src/customer-billing/gogopass-index.contract';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import {
  type MembershipSummaryMembers,
  type MembershipSummaryMonth,
  type MembershipSummaryPaidMembers,
  MembershipSummaryPort,
} from './membership-summary.port';
import { PostgresMembershipSummaryAdapter } from './membership-summary.postgres.adapter';
import { Membership } from './schemas/membership.schema';

type Filter = Record<string, unknown>;

/**
 * The list's member filter as `MembershipSummaryService` built it before the
 * move, its clauses in that order: `status`, `will_renew` (true, or `$ne:
 * true`), `tier_id`, then `user_id` `$in` the members. Ids go out as the
 * ObjectIds the service sent.
 */
function membersFilter(members: MembershipSummaryPaidMembers): Filter {
  const filter: Filter = {};
  if (members.status !== undefined) filter.status = members.status;
  if (members.renews !== undefined) {
    filter.will_renew = members.renews ? true : { $ne: true };
  }
  if (members.tierId !== undefined) {
    filter.tier_id = new Types.ObjectId(members.tierId);
  }
  if (members.memberIds !== undefined) {
    filter.user_id = {
      $in: members.memberIds.map((id) => new Types.ObjectId(id)),
    };
  }
  return filter;
}

/**
 * #4361 slice 8, owner question Q4 (option A, decided on 1 Nov 2026): the
 * memberships that ended in the month and have not come back. A member has
 * one row (unique `user_id`) and a return rewrites it to `active`, so a
 * stored `expired` or `cancelled` status means the member is still gone.
 * - `expired`, dated by `end_date`: the GoGoPass sync's expiry (the time ran
 *   out, a free trial that was not continued included) and an account
 *   deletion, which caps `end_date` at the deletion time
 *   (`GoGoPassAccountLifecycleService`). `benefits_terminated_at` and
 *   `provider_status` are not read: a member who left last month and then
 *   deleted the account left last month.
 * - `cancelled`, dated by `cancelled_at`: an admin cancel, which leaves
 *   `end_date` as it was.
 * Option B or C (auto-renew turned off; paying members only) reads the
 * billing record instead and replaces this filter.
 */
function membershipLeftFilter({
  monthStart,
  nextMonthStart,
}: MembershipSummaryMonth): Filter {
  return {
    $or: [
      {
        status: 'expired',
        end_date: { $gte: monthStart, $lt: nextMonthStart },
      },
      {
        status: 'cancelled',
        cancelled_at: { $gte: monthStart, $lt: nextMonthStart },
      },
    ],
  };
}

/**
 * The billing ledger rows (#4069) that are a charge in the month: a first
 * payment or a renewal, above 0 (a free-trial start is an `initial` row at
 * 0), in production, dated by `purchased_at`, else `observed_at`.
 */
function membershipChargeMatch({
  monthStart,
  nextMonthStart,
}: MembershipSummaryMonth): Filter {
  return {
    event_type: { $in: ['initial', 'renewal'] },
    price_minor: { $gt: 0 },
    environment: 'production',
    $or: [
      { purchased_at: { $gte: monthStart, $lt: nextMonthStart } },
      {
        purchased_at: null,
        observed_at: { $gte: monthStart, $lt: nextMonthStart },
      },
    ],
  };
}

/**
 * `MembershipSummaryPort` on MongoDB (#6402 Part 21b), the only file of
 * `MembershipSummaryService` that holds the Membership and
 * GoGoPassBillingEvent models. Each method is the query the service sent
 * before the move, call for call, on the same Mongoose methods with the same
 * arguments, options and chain:
 *
 * - `listLedgerIndexes`: `ledgerModel.collection.indexes()`. A failure with
 *   code 26 or `codeName` `NamespaceNotFound` (the collection does not exist
 *   yet) answers `'missing'`; any other failure is rethrown as it came;
 * - `countLeftInMonth`: `countDocuments({ $and: [<the members>,
 *   <membershipLeftFilter>] }).maxTimeMS(5000).exec()`;
 * - `listChargedMemberIds`: `aggregate([{ $match: <membershipChargeMatch> },
 *   { $group: { _id: '$user_id' } }], { maxTimeMS: 5000 }).exec()`, each
 *   group's `_id` answered as its text (a null or missing link as null);
 * - `countChargedMembers`: `countDocuments({ $and: [<the members>, { user_id:
 *   { $in: <the charged members> } }] }).maxTimeMS(5000).exec()`.
 *
 * Only the index list catches, and only for a ledger that does not exist: any
 * other store failure reaches the service unchanged.
 */
@Injectable()
export class MongoMembershipSummaryAdapter extends MembershipSummaryPort {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
  ) {
    super();
  }

  async listLedgerIndexes(): Promise<GoGoPassIndexInfo[] | 'missing'> {
    try {
      return (await this.ledgerModel.collection.indexes()) as GoGoPassIndexInfo[];
    } catch (error) {
      const mongoError = error as { code?: unknown; codeName?: unknown };
      if (
        mongoError?.code === 26 ||
        mongoError?.codeName === 'NamespaceNotFound'
      ) {
        return 'missing';
      }
      throw error;
    }
  }

  async countLeftInMonth(
    members: MembershipSummaryMembers,
    month: MembershipSummaryMonth,
  ): Promise<number> {
    const leftMembers: Filter = {
      $and: [membersFilter(members), membershipLeftFilter(month)],
    };
    return this.membershipModel
      .countDocuments(mongoFilter(leftMembers))
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }

  async listChargedMemberIds(
    month: MembershipSummaryMonth,
  ): Promise<Array<string | null>> {
    const charged = await this.ledgerModel
      .aggregate<{ _id?: unknown }>(
        [
          { $match: membershipChargeMatch(month) },
          { $group: { _id: '$user_id' } },
        ],
        { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
      )
      .exec();
    return charged.map((group) =>
      group._id == null ? null : String(group._id),
    );
  }

  async countChargedMembers(
    members: MembershipSummaryPaidMembers,
    memberIds: readonly string[],
  ): Promise<number> {
    const chargedMembers: Filter = {
      $and: [
        membersFilter(members),
        { user_id: { $in: memberIds.map((id) => new Types.ObjectId(id)) } },
      ],
    };
    return this.membershipModel
      .countDocuments(mongoFilter(chargedMembers))
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }
}

export const MEMBERSHIP_SUMMARY_PORT_PROVIDER: Provider = {
  provide: MembershipSummaryPort,
  useFactory: (
    pool: Pool | null | undefined,
    membershipModel: Model<Membership> | undefined,
    ledgerModel: Model<GoGoPassBillingEvent> | undefined,
  ): MembershipSummaryPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMembershipSummaryAdapter(pool);
    }
    if (!membershipModel || !ledgerModel) {
      throw new Error(
        'Membership and GoGoPassBillingEvent Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoMembershipSummaryAdapter(membershipModel, ledgerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Membership.name), optional: true },
    { token: getModelToken(GoGoPassBillingEvent.name), optional: true },
  ],
};
