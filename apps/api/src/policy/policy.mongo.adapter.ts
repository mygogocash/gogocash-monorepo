import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  Types,
  type ClientSession,
  type Model,
  type QueryFilter,
} from 'mongoose';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Category } from 'src/offer/schemas/category.schema';

import { PolicyPort, type PolicyRow, type PolicyWrite } from './policy.port';
import { Policy } from './schemas/policy.schema';

/**
 * An active category: `lifecycle_status` is `'active'`, or absent on a row
 * written before lifecycles. The filter `PolicyService` built before the move.
 */
function activeCategoryFilter(
  categoryId?: Types.ObjectId,
): QueryFilter<Category> {
  return {
    ...(categoryId ? { _id: categoryId } : {}),
    $or: [
      { lifecycle_status: 'active' },
      { lifecycle_status: { $exists: false } },
    ],
  };
}

/** The session of the transaction, or none: `null` runs outside any. */
const sessionOf = (tx: TransactionToken | null): ClientSession | undefined =>
  tx ? mongoSessionOf(tx) : undefined;

const rowOf = (row: unknown): PolicyRow | null =>
  row ? (plainRows([row])[0] as PolicyRow) : null;

/**
 * `PolicyPort` on MongoDB (#6462 Part 11): the `policies` and `categories`
 * collections. Each method sends the call `PolicyService` sent before the
 * move, call for call: the same filter (built by the same
 * `activeCategoryFilter`), projection, sort and options, the same chain
 * (`.lean()` where the service had it, none on the policy `exists`), and the
 * session only where the service passed one, which is now when it has a
 * token. A category id is the text the service checked, made an ObjectId
 * here as the service made it. Rows leave as plain rows, every ObjectId as
 * its text (`offer-plain-rows.ts`).
 *
 * A write inside a run that a unique key refuses poisons the token
 * (`duplicateIn`), so `TransactionPort.run` ends at once with
 * `DuplicateKeyError` instead of running the transaction again for two
 * minutes. Outside a run, and for every other error, the store's error
 * leaves as the store threw it, as it did before the move.
 */
@Injectable()
export class MongoPolicyAdapter extends PolicyPort {
  constructor(
    @InjectModel(Policy.name)
    private readonly policyModel: Model<Policy>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
  ) {
    super();
  }

  async activeCategoryExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const id = new Types.ObjectId(categoryId);
    const session = sessionOf(tx);
    let query = this.categoryModel.exists(activeCategoryFilter(id));
    if (session) query = query.session(session);
    const activeCategory = await query.lean();
    return Boolean(activeCategory);
  }

  async categoryPolicy(categoryId: string): Promise<PolicyRow | null> {
    const id = new Types.ObjectId(categoryId);
    return rowOf(await this.policyModel.findOne({ category_id: id }).lean());
  }

  async activeCategoryPolicies(): Promise<PolicyRow[]> {
    const categories = await this.categoryModel
      .find(activeCategoryFilter(), { _id: 1 })
      .lean();
    const categoryIds = categories.map((category) => category._id);
    if (categoryIds.length === 0) return [];
    const policies = await this.policyModel
      .find({ category_id: { $in: categoryIds } })
      .sort({ updatedAt: -1 })
      .lean();
    return plainRows(policies) as PolicyRow[];
  }

  async policyExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const id = new Types.ObjectId(categoryId);
    const session = sessionOf(tx);
    let query = this.policyModel.exists({ category_id: id });
    if (session) query = query.session(session);
    return Boolean(await query);
  }

  async writePolicy(
    categoryId: string,
    write: PolicyWrite,
    tx: TransactionToken | null,
  ): Promise<PolicyRow | null> {
    const id = new Types.ObjectId(categoryId);
    const session = sessionOf(tx);
    const $set: Partial<Policy> = {};
    if (write.banner) $set.banner = write.banner;
    if (write.terms) $set.terms = write.terms;
    const $unset: { banner?: 1; terms?: 1 } = {};
    if (write.clearBanner) $unset.banner = 1;
    if (write.clearTerms) $unset.terms = 1;
    const update = {
      $set,
      ...(Object.keys($unset).length > 0 ? { $unset } : {}),
    };
    try {
      return rowOf(
        await this.policyModel
          .findOneAndUpdate({ category_id: id }, update, {
            upsert: write.insert,
            returnDocument: 'after',
            setDefaultsOnInsert: true,
            ...(session ? { session } : {}),
          })
          .lean(),
      );
    } catch (error) {
      if (tx && isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async deletePolicy(categoryId: string): Promise<boolean> {
    const result = await this.policyModel.deleteOne({
      category_id: new Types.ObjectId(categoryId),
    });
    return result.deletedCount > 0;
  }
}

export const POLICY_PORT_PROVIDER: Provider = {
  provide: PolicyPort,
  useExisting: MongoPolicyAdapter,
};
