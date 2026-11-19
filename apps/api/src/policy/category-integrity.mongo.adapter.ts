import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  CategoryIntegrityPort,
  type CategoryInsert,
  type CategoryIntegrityLatchRow,
  type CategoryMetadataChange,
  type CategoryNamesRow,
  type CategoryRow,
  type CategorySourceRow,
  type LegacyAliasReservation,
  type LegacyCategoryCreate,
} from './category-integrity.port';
import { CategoryIntegrityCallerSession } from './category-integrity.session';
import { CATEGORY_INTEGRITY_STATE_KEY } from './policy-integrity-fence.service';
import { PolicyCategorySource } from './schemas/policy-category-source.schema';
import { PolicyIntegrityState } from './schemas/policy-integrity-state.schema';

/** A write inside a run that a unique key refused ends the run. */
function rethrowInRun(tx: TransactionToken, error: unknown): never {
  if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
  throw error;
}

/**
 * `CategoryIntegrityPort` on MongoDB (#6462 Part 8). Its queries are the ones
 * `CategoryIntegrityService` ran itself, call for call: the activation latch
 * read, the four reference-count reads (`referenceCounts` keeps its
 * `distinct`), the legacy create and its duplicate check, and the enforced
 * create's and the legacy metadata update's reads and writes. It also serves
 * `CategoryIntegrityCallerSession`, the reference-count reads of a caller that
 * still owns its MongoDB session.
 */
@Injectable()
export class MongoCategoryIntegrityAdapter
  extends CategoryIntegrityPort
  implements CategoryIntegrityCallerSession
{
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(PolicyCategorySource.name)
    private readonly sourceModel: Model<PolicyCategorySource>,
    @InjectModel(PolicyIntegrityState.name)
    private readonly stateModel: Model<PolicyIntegrityState>,
  ) {
    super();
  }

  async activationLatch(): Promise<CategoryIntegrityLatchRow | null> {
    const latch = await this.stateModel
      .findOne({ key: CATEGORY_INTEGRITY_STATE_KEY })
      .read('primary')
      .lean();
    return latch as unknown as CategoryIntegrityLatchRow | null;
  }

  // The reference counts, with a token or with the caller's own session.

  async categoryNames(
    categoryId: unknown,
    tx?: TransactionToken,
  ): Promise<CategoryNamesRow | null> {
    return this.namesRead(categoryId, tx && mongoSessionOf(tx));
  }

  async categoryNamesInSession(
    categoryId: unknown,
    session: ClientSession,
  ): Promise<CategoryNamesRow | null> {
    return this.namesRead(categoryId, session);
  }

  async aliasKeys(
    categoryId: unknown,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    return this.aliasKeysRead(categoryId, tx && mongoSessionOf(tx));
  }

  async aliasKeysInSession(
    categoryId: unknown,
    session: ClientSession,
  ): Promise<unknown[]> {
    return this.aliasKeysRead(categoryId, session);
  }

  async offerIdsByPolicyCategory(
    categoryIdText: string,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    return this.offerIdsRead(
      { policy_category_id: categoryIdText },
      tx && mongoSessionOf(tx),
    );
  }

  async offerIdsByPolicyCategoryInSession(
    categoryIdText: string,
    session: ClientSession,
  ): Promise<unknown[]> {
    return this.offerIdsRead({ policy_category_id: categoryIdText }, session);
  }

  async offerIdsByNormalizedCategory(
    keys: string[],
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    return this.offerIdsRead(
      { categories_normalized: { $in: keys } },
      tx && mongoSessionOf(tx),
    );
  }

  async offerIdsByNormalizedCategoryInSession(
    keys: string[],
    session: ClientSession,
  ): Promise<unknown[]> {
    return this.offerIdsRead({ categories_normalized: { $in: keys } }, session);
  }

  private async namesRead(
    categoryId: unknown,
    session: ClientSession | undefined,
  ): Promise<CategoryNamesRow | null> {
    let query = this.categoryModel.findOne(
      { _id: categoryId },
      { name_normalized: 1, name: 1 },
    );
    if (session) query = query.session(session);
    return (await query.lean()) as unknown as CategoryNamesRow | null;
  }

  private async aliasKeysRead(
    categoryId: unknown,
    session: ClientSession | undefined,
  ): Promise<unknown[]> {
    let query = this.sourceModel.distinct('source_key', {
      category_id: categoryId,
    });
    if (session) query = query.session(session);
    return query.exec();
  }

  private async offerIdsRead(
    filter: Record<string, unknown>,
    session: ClientSession | undefined,
  ): Promise<unknown[]> {
    let query = this.offerModel.distinct('_id', filter);
    if (session) query = query.session(session);
    return query.exec();
  }

  async createLegacyCategory(name: string): Promise<LegacyCategoryCreate> {
    try {
      const created = await this.categoryModel.create({ name });
      return {
        outcome: 'created',
        category: created.toObject() as unknown as CategoryRow,
      };
    } catch (error) {
      // The service read only a top-level 11000 before the move: 11001 and a
      // bulk write's duplicate still throw as the store threw them.
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 11000
      ) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
  }

  // The enforced create, inside a run.

  async categoryByNormalizedName(
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const category = await this.categoryModel
      .findOne({ name_normalized: normalized })
      .session(mongoSessionOf(tx))
      .lean();
    return category as unknown as CategoryRow | null;
  }

  async aliasByKey(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const alias = await this.sourceModel
      .findOne({ source_key: sourceKey })
      .session(mongoSessionOf(tx))
      .lean();
    return alias as unknown as CategorySourceRow | null;
  }

  async insertCategory(
    category: CategoryInsert,
    tx: TransactionToken,
  ): Promise<CategoryRow> {
    try {
      // An array, so `create` uses the session (the transaction port's rule).
      const [created] = await this.categoryModel.create(
        [category as unknown as Category],
        { session: mongoSessionOf(tx) },
      );
      return created.toObject() as unknown as CategoryRow;
    } catch (error) {
      rethrowInRun(tx, error);
    }
  }

  async reserveLegacyAlias(
    reservation: LegacyAliasReservation,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      await this.sourceModel.findOneAndUpdate(
        { source: 'legacy', source_key: reservation.source_key },
        {
          $setOnInsert: {
            category_id: reservation.category_id,
            source: 'legacy',
            source_key: reservation.source_key,
            request_key: reservation.request_key,
            active: true,
            tombstoned: false,
            revision: 1,
          },
        },
        { upsert: true, returnDocument: 'after', session: mongoSessionOf(tx) },
      );
    } catch (error) {
      rethrowInRun(tx, error);
    }
  }

  // The legacy metadata update, inside a run.

  async activeCategory(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const category = await this.categoryModel
      .findOne({ _id: categoryId, lifecycle_status: 'active' })
      .session(mongoSessionOf(tx))
      .lean();
    return category as unknown as CategoryRow | null;
  }

  async otherCategoryByNormalizedName(
    categoryId: unknown,
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const category = await this.categoryModel
      .findOne({ _id: { $ne: categoryId }, name_normalized: normalized })
      .session(mongoSessionOf(tx))
      .lean();
    return category as unknown as CategoryRow | null;
  }

  async tombstonedAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const alias = await this.sourceModel
      .findOne({ source_key: sourceKey, tombstoned: true })
      .session(mongoSessionOf(tx))
      .lean();
    return alias as unknown as CategorySourceRow | null;
  }

  async inactiveAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const alias = await this.sourceModel
      .findOne({ source_key: sourceKey, active: false })
      .session(mongoSessionOf(tx))
      .lean();
    return alias as unknown as CategorySourceRow | null;
  }

  async aliasOfAnotherCategory(
    sourceKey: string,
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const alias = await this.sourceModel
      .findOne({
        source_key: sourceKey,
        category_id: { $ne: categoryId },
      } as never)
      .session(mongoSessionOf(tx))
      .lean();
    return alias as unknown as CategorySourceRow | null;
  }

  async updateCategoryMetadata(
    categoryId: unknown,
    expectedRevision: unknown,
    change: CategoryMetadataChange,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    try {
      const category = await this.categoryModel
        .findOneAndUpdate(
          {
            _id: categoryId,
            lifecycle_status: 'active',
            revision: expectedRevision,
          } as never,
          {
            $set: change.set,
            ...(Object.keys(change.unset).length > 0
              ? { $unset: change.unset }
              : {}),
            $inc: { revision: 1 },
          },
          { returnDocument: 'after', session: mongoSessionOf(tx) },
        )
        .lean();
      return category as unknown as CategoryRow | null;
    } catch (error) {
      rethrowInRun(tx, error);
    }
  }
}

export const CATEGORY_INTEGRITY_PORT_PROVIDER: Provider = {
  provide: CategoryIntegrityPort,
  useExisting: MongoCategoryIntegrityAdapter,
};

export const CATEGORY_INTEGRITY_CALLER_SESSION_PROVIDER: Provider = {
  provide: CategoryIntegrityCallerSession,
  useExisting: MongoCategoryIntegrityAdapter,
};
