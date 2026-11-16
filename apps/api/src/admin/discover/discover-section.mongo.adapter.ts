import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  DiscoverSectionPort,
  type DiscoverSectionItemRow,
  type NewDiscoverSectionItem,
  type StoredDiscoverSection,
  type StoredDiscoverSectionRow,
  type UpdateDiscoverSectionItem,
} from './discover-section.port';
import {
  DiscoverSection,
  type DiscoverSectionDocument,
} from './schemas/discover-section.schema';

function toPlainSectionRow(
  doc: DiscoverSectionDocument | null | undefined,
): StoredDiscoverSectionRow | null {
  if (!doc) return null;
  return typeof (doc as { toObject?: unknown }).toObject === 'function'
    ? (doc.toObject() as unknown as StoredDiscoverSectionRow)
    : (doc as unknown as StoredDiscoverSectionRow);
}

function toStoredDiscoverSection(
  doc: DiscoverSectionDocument | null | undefined,
): StoredDiscoverSection | null {
  const plain = toPlainSectionRow(doc);
  if (!plain) return null;
  const rawItems = Array.isArray(plain.items) ? plain.items : [];
  return {
    id: plain._id !== undefined && plain._id !== null ? String(plain._id) : '',
    type: String(plain.type ?? ''),
    title: String(plain.title ?? ''),
    sort_order: typeof plain.sort_order === 'number' ? plain.sort_order : 0,
    is_active: typeof plain.is_active === 'boolean' ? plain.is_active : true,
    items: rawItems.map((item) => {
      // Stored items may carry a legacy `_id` that the subschema (`_id: false`)
      // hides on hydrated documents; drop it so reorder keys and before-reads
      // stay identical to hydrated reads.
      const { _id: _dropped, ...rest } = item as Record<string, unknown>;
      return rest as DiscoverSectionItemRow;
    }),
    // A missing version is not 0. The old save omitted `__v` from the filter
    // and the `$inc` repaired it. Matching `__v: 0` would answer stale forever.
    version: typeof plain.__v === 'number' ? plain.__v : null,
  };
}

/**
 * `DiscoverSectionPort` on MongoDB, the `discoversections` collection (#6557
 * Q1B-2). The queries match what `DiscoverService` ran before the move, call
 * for call, with `reorderItems`'s guarded `.save()` replaced by a versioned
 * `updateOne`.
 */
@Injectable()
export class MongoDiscoverSectionAdapter extends DiscoverSectionPort {
  constructor(
    @InjectModel(DiscoverSection.name)
    private readonly sectionModel: Model<DiscoverSectionDocument>,
  ) {
    super();
  }

  async listSections(): Promise<StoredDiscoverSectionRow[]> {
    return (await this.sectionModel
      .find()
      .sort({ sort_order: 1 })
      .lean()) as StoredDiscoverSectionRow[];
  }

  async findByType(type: string): Promise<StoredDiscoverSection | null> {
    const doc = await this.sectionModel.findOne({ type });
    return toStoredDiscoverSection(doc);
  }

  async findByTypeAndItem(
    type: string,
    itemId: string,
  ): Promise<StoredDiscoverSection | null> {
    const doc = await this.sectionModel.findOne({
      type,
      'items._id': itemId,
    });
    return toStoredDiscoverSection(doc);
  }

  async replaceItems(
    id: string,
    version: number | null,
    items: readonly DiscoverSectionItemRow[],
  ): Promise<'replaced' | 'stale'> {
    const result = await this.sectionModel.updateOne(
      version === null ? { _id: id } : { _id: id, __v: version },
      { $set: { items }, $inc: { __v: 1 } },
      { runValidators: true },
    );
    return result.matchedCount === 1 ? 'replaced' : 'stale';
  }

  async addItem(
    type: string,
    item: NewDiscoverSectionItem,
  ): Promise<StoredDiscoverSectionRow | null> {
    const doc = await this.sectionModel.findOneAndUpdate(
      { type },
      {
        $push: {
          items: {
            offer_id: item.offer_id,
            custom_title: item.custom_title || '',
            sort_order: 999,
          },
        },
        // Visible to the reorder's __v guard, so a concurrent reorder cannot
        // silently overwrite this add (#5133 L1).
        $inc: { __v: 1 },
        $setOnInsert: { type, title: type, sort_order: 0, is_active: true },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return toPlainSectionRow(doc);
  }

  async updateItem(
    type: string,
    itemId: string,
    data: UpdateDiscoverSectionItem,
  ): Promise<StoredDiscoverSectionRow | null> {
    const update: Record<string, unknown> = {};
    if (data.custom_title !== undefined) {
      update['items.$.custom_title'] = data.custom_title;
    }
    if (data.sort_order !== undefined) {
      update['items.$.sort_order'] = data.sort_order;
    }
    const doc = await this.sectionModel.findOneAndUpdate(
      { type, 'items._id': itemId },
      { $set: update },
      { returnDocument: 'after' },
    );
    return toPlainSectionRow(doc);
  }

  async removeItem(
    type: string,
    itemId: string,
  ): Promise<StoredDiscoverSectionRow | null> {
    const doc = await this.sectionModel.findOneAndUpdate(
      { type },
      { $pull: { items: { _id: itemId } } },
      { returnDocument: 'after' },
    );
    return toPlainSectionRow(doc);
  }
}

/** The discover section's port, on MongoDB, for a module's providers. */
export const DISCOVER_SECTION_PORT_PROVIDER: Provider = {
  provide: DiscoverSectionPort,
  useClass: MongoDiscoverSectionAdapter,
};
