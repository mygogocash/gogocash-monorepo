import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoFilter } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { Subscription } from './schemas/subscription.schema';
import {
  type SubscriptionChange,
  type SubscriptionCountRow,
  type SubscriptionCriteria,
  type SubscriptionHolderRow,
  type SubscriptionJoins,
  type SubscriptionPage,
  type SubscriptionRevenueRow,
  type SubscriptionRow,
  SubscriptionsPort,
} from './subscriptions.port';
import { PostgresSubscriptionsAdapter } from './subscriptions.postgres.adapter';

/**
 * Both forms a member's id may be kept in on the Mixed `user_id` path
 * (#5514): the ObjectId, then its 24-hex text.
 */
function storedForms(memberId: string): [Types.ObjectId, string] {
  const id = new Types.ObjectId(memberId);
  return [id, id.toHexString()];
}

/**
 * The filter of `criteria`, built as the service built it before the move,
 * key for key and in its order: `status`, then `plan_id` (the plan's
 * ObjectId), then `user_id` (each member in both stored forms, in the list's
 * order).
 */
function filterOf(criteria: SubscriptionCriteria): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (criteria.status !== undefined) filter.status = criteria.status;
  if (criteria.planId !== undefined) {
    filter.plan_id = new Types.ObjectId(criteria.planId);
  }
  if (criteria.memberIds !== undefined) {
    filter.user_id = { $in: criteria.memberIds.flatMap(storedForms) };
  }
  return filter;
}

/** A `$match` stage for a filter with a clause, and none for `{}`. */
function matchStage(criteria: SubscriptionCriteria) {
  const filter = filterOf(criteria);
  return Object.keys(filter).length > 0
    ? [{ $match: mongoFilter(filter) }]
    : [];
}

/**
 * `SubscriptionsPort` on MongoDB (#6402 Part 22b), the only file of the
 * subscription reads and actions that holds the Subscription model. Each
 * method is the query `SubscriptionsService` sent before the move, call for
 * call, on the same Mongoose methods with the same arguments and chain:
 *
 * - `countByStatus`: `aggregate([$match?, { $group: { _id: '$status',
 *   count: { $sum: 1 } } }]).exec()`, with no `$match` stage for head
 *   office;
 * - `planRevenue`: `aggregate([$match, $lookup subscriptionplans by
 *   plan_id, $unwind '$plan' keeping a subscription with no plan, $group
 *   null summing '$plan.price']).exec()`;
 * - `countByPlan`: `aggregate([$match, { $group: { _id: '$plan_id', count:
 *   { $sum: 1 } } }]).exec()`;
 * - `holders`: `aggregate([$match?, { $group: { _id: '$user_id' } }])
 *   .exec()`;
 * - `listNewestFirst`: `find(filter)`, each join's `populate(path, fields)`,
 *   `sort({ createdAt: -1 }).skip(skip).limit(limit).lean().exec()`;
 * - `count`: `countDocuments(filter).exec()`;
 * - `findById`: `findById(id)`, each join's `populate`, `.lean().exec()`;
 * - `change`: the hydrated `findById(id).exec()`, the action's fields set on
 *   the document in their order, `save()`, and the document's `toObject()`.
 *   The save is the update it was: the fields that changed and `updatedAt`,
 *   any schema default the stored row lacked, and the schema's checks of the
 *   whole row first.
 *
 * Each read but `change` hands back the model's own `exec()`, so a model that
 * throws while the query is built throws here at once, and the read is sent
 * when the method is called, as it was in the service's `Promise.all` lists.
 * No call catches: a store failure reaches the service unchanged.
 */
@Injectable()
export class MongoSubscriptionsAdapter extends SubscriptionsPort {
  constructor(
    @InjectModel(Subscription.name)
    private readonly subscriptionModel: Model<Subscription>,
  ) {
    super();
  }

  countByStatus(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionCountRow[]> {
    return this.subscriptionModel
      .aggregate<SubscriptionCountRow>([
        ...matchStage(criteria),
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      .exec();
  }

  planRevenue(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionRevenueRow[]> {
    return this.subscriptionModel
      .aggregate<SubscriptionRevenueRow>([
        ...matchStage(criteria),
        {
          $lookup: {
            from: 'subscriptionplans',
            localField: 'plan_id',
            foreignField: '_id',
            as: 'plan',
          },
        },
        { $unwind: { path: '$plan', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: null,
            total_revenue: { $sum: '$plan.price' },
          },
        },
      ])
      .exec();
  }

  countByPlan(criteria: SubscriptionCriteria): Promise<SubscriptionCountRow[]> {
    return this.subscriptionModel
      .aggregate<SubscriptionCountRow>([
        ...matchStage(criteria),
        { $group: { _id: '$plan_id', count: { $sum: 1 } } },
      ])
      .exec();
  }

  holders(criteria: SubscriptionCriteria): Promise<SubscriptionHolderRow[]> {
    return this.subscriptionModel
      .aggregate<SubscriptionHolderRow>([
        ...matchStage(criteria),
        { $group: { _id: '$user_id' } },
      ])
      .exec();
  }

  listNewestFirst(
    criteria: SubscriptionCriteria,
    page: SubscriptionPage,
    joins: SubscriptionJoins,
  ): Promise<SubscriptionRow[]> {
    const query = this.subscriptionModel.find(mongoFilter(filterOf(criteria)));
    for (const join of joins.list) query.populate(join.path, join.fields);
    return query
      .sort({ createdAt: -1 })
      .skip(page.skip)
      .limit(page.limit)
      .lean<SubscriptionRow[]>()
      .exec();
  }

  count(criteria: SubscriptionCriteria): Promise<number> {
    return this.subscriptionModel
      .countDocuments(mongoFilter(filterOf(criteria)))
      .exec();
  }

  findById(
    id: string,
    joins: SubscriptionJoins,
  ): Promise<SubscriptionRow | null> {
    const query = this.subscriptionModel.findById(new Types.ObjectId(id));
    for (const join of joins.list) query.populate(join.path, join.fields);
    return query.lean<SubscriptionRow>().exec();
  }

  async change(
    id: string,
    decide: (row: SubscriptionRow) => Promise<SubscriptionChange>,
  ): Promise<SubscriptionRow | null> {
    const subscription = await this.subscriptionModel
      .findById(new Types.ObjectId(id))
      .exec();
    if (!subscription) return null;
    const fields = await decide(
      subscription.toObject() as unknown as SubscriptionRow,
    );
    // Each field is set as the service set it, by assignment, in order.
    Object.assign(subscription, fields);
    await subscription.save();
    return subscription.toObject() as unknown as SubscriptionRow;
  }
}

export const SUBSCRIPTIONS_PORT_PROVIDER: Provider = {
  provide: SubscriptionsPort,
  useFactory: (
    pool: Pool | null | undefined,
    subscriptionModel: Model<Subscription> | null | undefined,
  ): SubscriptionsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresSubscriptionsAdapter(pool);
    }
    if (!subscriptionModel) {
      throw new Error('Subscription model is missing for SubscriptionsPort');
    }
    return new MongoSubscriptionsAdapter(subscriptionModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Subscription.name), optional: true },
  ],
};
