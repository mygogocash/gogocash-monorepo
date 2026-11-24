import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Category } from 'src/offer/schemas/category.schema';

import {
  AdminCategoryPort,
  type CategoryRow,
  type LegacyCategoryEdit,
  type LegacyCategorySave,
} from './admin-category.port';

/**
 * A document as a plain row: its `toObject()` (the row of a stand-in that is
 * plain already stays as it is).
 */
function rowOf(found: unknown): CategoryRow | null {
  if (!found) return null;
  const document = found as { toObject?: () => unknown };
  if (typeof document.toObject !== 'function') return found as CategoryRow;
  return document.toObject() as CategoryRow;
}

/**
 * Whether the legacy save's failure is the duplicate the service answered
 * with a 400 before the move: exactly its check, `code === 11000` on the
 * error itself (not 11001, not a code inside `writeErrors`).
 */
function isNamedDuplicate(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * `AdminCategoryPort` on MongoDB (#6402 Part 28): the reads and writes of
 * `categories` that the category update methods of `AdminService` made.
 * Each method sends the call the service sent before the move, call for call
 * (main's methods in `admin.service.ts`):
 * - `storedCategory`: `findById(id)` with the admin's text, lean, awaited as
 *   the query it is (`updateCategory`'s audit read);
 * - `categoryToEdit`: `findById(id)` with the admin's text, hydrated,
 *   `.exec()` (`updateCategoryLegacy`'s read and `updateCategoryWithIntegrity`'s
 *   404 read, the same call);
 * - `saveLegacyCategory`: `findByIdAndUpdate(ObjectId, { [name,] image,
 *   banner }, { returnDocument: 'after' })`, hydrated, `.exec()`, no session
 *   (`updateCategoryLegacy`'s save);
 * - `activeCategoryInRun`: `findOne({ _id, lifecycle_status: 'active' })
 *   .session(session).lean()`, awaited as the query it is (the media commit's
 *   active read);
 * - `saveCategoryAtRevision`: `findOneAndUpdate({ _id, lifecycle_status:
 *   'active', revision }, { $set, $inc: { revision: 1 } }, { returnDocument:
 *   'after', session }).lean()`, awaited as the query it is (the media
 *   commit's save by revision);
 * - `committedCategory`: `findById(ObjectId).read('primary').lean()`, awaited
 *   as the query it is (the durable media write's committed owner).
 *
 * An id goes to Mongoose as main sent it: the admin's text for the two reads
 * by the route's id, an ObjectId built from the 24 hex characters everywhere
 * else (main built it with `requireObjectId`). Mongoose casts the rest (the
 * revision as the schema's number, the image and the banner as text) and adds
 * `updatedAt` to each write, as it did. A lean row leaves as the store
 * answered it, its non-text image or banner uncast. A document leaves as its
 * `toObject()`: the schema's defaults and casts, with the same fields as the
 * document's JSON (the schema has no getter, transform, virtual or map).
 *
 * The legacy save's duplicate is the service's old check, word for word: a
 * code 11000 on the error, on a save that carries a name, is the named
 * `'duplicate'`; any other error leaves as the store threw it. Inside the
 * run a duplicate key ends the run as `DuplicateKeyError` and spoils its
 * token (#6557); every other failure leaves as the store threw it. Nothing
 * else is caught; each method is `async`, so a call that cannot even be
 * built rejects.
 */
@Injectable()
export class MongoAdminCategoryAdapter extends AdminCategoryPort {
  constructor(
    @InjectModel(Category.name) private readonly categoryModel: Model<Category>,
  ) {
    super();
  }

  async storedCategory(id: string): Promise<CategoryRow | null> {
    const row = await this.categoryModel.findById(id).lean();
    return row as unknown as CategoryRow | null;
  }

  async categoryToEdit(id: string): Promise<CategoryRow | null> {
    const document = await this.categoryModel.findById(id).exec();
    return rowOf(document);
  }

  async saveLegacyCategory(
    categoryId: string,
    edit: LegacyCategoryEdit,
  ): Promise<LegacyCategorySave> {
    try {
      const written = await this.categoryModel
        .findByIdAndUpdate(
          new Types.ObjectId(categoryId),
          {
            ...(edit.name !== undefined ? { name: edit.name } : {}),
            image: edit.image,
            banner: edit.banner,
          },
          { returnDocument: 'after' },
        )
        .exec();
      return { outcome: 'saved', category: rowOf(written) };
    } catch (error) {
      if (isNamedDuplicate(error) && edit.name !== undefined) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
  }

  async activeCategoryInRun(
    categoryId: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const row = await this.categoryModel
      .findOne({
        _id: new Types.ObjectId(categoryId),
        lifecycle_status: 'active',
      })
      .session(mongoSessionOf(tx))
      .lean();
    return row as unknown as CategoryRow | null;
  }

  async saveCategoryAtRevision(
    categoryId: string,
    revision: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    try {
      const row = await this.categoryModel
        .findOneAndUpdate(
          {
            _id: new Types.ObjectId(categoryId),
            lifecycle_status: 'active',
            revision: revision as number,
          },
          { $set: { ...set }, $inc: { revision: 1 } },
          { returnDocument: 'after', session: mongoSessionOf(tx) },
        )
        .lean();
      return row as unknown as CategoryRow | null;
    } catch (error) {
      throw isMongoDuplicateKey(error) ? duplicateIn(tx, error) : error;
    }
  }

  async committedCategory(categoryId: string): Promise<CategoryRow | null> {
    const row = await this.categoryModel
      .findById(new Types.ObjectId(categoryId))
      .read('primary')
      .lean();
    return row as unknown as CategoryRow | null;
  }
}

export const ADMIN_CATEGORY_PORT_PROVIDER: Provider = {
  provide: AdminCategoryPort,
  useClass: MongoAdminCategoryAdapter,
};
