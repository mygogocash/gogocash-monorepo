import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { SubscriptionPlan } from './schemas/subscription-plan.schema';
import {
  type NewSubscriptionPlan,
  type SubscriptionPlanPatch,
  type SubscriptionPlanRow,
  SubscriptionPlansPort,
} from './subscription-plans.port';
import { PostgresSubscriptionPlansAdapter } from './subscription-plans.postgres.adapter';

/**
 * `SubscriptionPlansPort` on MongoDB (#6402 Part 22), the only file of the
 * plan saves that holds the plan model. Each method is the query
 * `SubscriptionsService` sent before the move, call for call, on the same
 * Mongoose methods with the same arguments, options and chain:
 *
 * - `listCheapestFirst`: `find().sort({ price: 1 }).lean().exec()`;
 * - `create`: `create([plan], { session })`, the created document's
 *   `toObject()`. A list, not one document: `create` with one document does
 *   not use the session (the transaction port's rules);
 * - `findById`: `findById(id).session(session).lean().exec()`, with the
 *   run's session; with no token, the same chain without `.session()`;
 * - `update`: `findByIdAndUpdate(id, { $set: patch }, { returnDocument:
 *   'after', session }).lean().exec()`. The schema's timestamps add
 *   `updatedAt` to the `$set`, as before;
 * - `deleteById`: `deleteOne({ _id: id }, { session }).exec()`, answering its
 *   `deletedCount`.
 *
 * No call catches: a store failure reaches the service unchanged.
 */
@Injectable()
export class MongoSubscriptionPlansAdapter extends SubscriptionPlansPort {
  constructor(
    @InjectModel(SubscriptionPlan.name)
    private readonly planModel: Model<SubscriptionPlan>,
  ) {
    super();
  }

  async listCheapestFirst(): Promise<SubscriptionPlanRow[]> {
    return this.planModel
      .find()
      .sort({ price: 1 })
      .lean<SubscriptionPlanRow[]>()
      .exec();
  }

  async create(
    plan: NewSubscriptionPlan,
    tx: TransactionToken,
  ): Promise<SubscriptionPlanRow> {
    const [created] = await this.planModel.create([plan], {
      session: mongoSessionOf(tx),
    });
    return created.toObject() as unknown as SubscriptionPlanRow;
  }

  async findById(
    id: string,
    tx?: TransactionToken,
  ): Promise<SubscriptionPlanRow | null> {
    const query = this.planModel.findById(new Types.ObjectId(id));
    // The service always reads in its run, as before; a read with no token
    // takes no session at all.
    if (tx) query.session(mongoSessionOf(tx));
    return query.lean<SubscriptionPlanRow>().exec();
  }

  async update(
    id: string,
    patch: SubscriptionPlanPatch,
    tx: TransactionToken,
  ): Promise<SubscriptionPlanRow | null> {
    return this.planModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: patch },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean<SubscriptionPlanRow>()
      .exec();
  }

  async deleteById(id: string, tx: TransactionToken): Promise<number> {
    const { deletedCount } = await this.planModel
      .deleteOne(
        { _id: new Types.ObjectId(id) },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return deletedCount;
  }
}

export const SUBSCRIPTION_PLANS_PORT_PROVIDER: Provider = {
  provide: SubscriptionPlansPort,
  useFactory: (
    pool: Pool | null | undefined,
    planModel: Model<SubscriptionPlan> | null | undefined,
  ): SubscriptionPlansPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresSubscriptionPlansAdapter(pool);
    }
    if (!planModel) {
      throw new Error(
        'SubscriptionPlan model is missing for SubscriptionPlansPort',
      );
    }
    return new MongoSubscriptionPlansAdapter(planModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(SubscriptionPlan.name), optional: true },
  ],
};
