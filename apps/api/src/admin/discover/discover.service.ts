import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  HQ_ACCESS,
  assertCanMutateGlobal,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  auditActivityValue,
  diffActivityFields,
  summarizeActivityChanges,
} from '../activity/admin-activity-changes';
import { DiscoverSection } from './schemas/discover-section.schema';

/** The four sections the admin Discover page edits; nothing else may be created. */
const DISCOVER_SECTION_TYPES = [
  'hero_banner',
  'featured_merchant',
  'featured_category',
  'trending_offer',
] as const;

type ItemLike = { _id?: { toString(): string }; offer_id?: string };

function discoverItemKey(item: ItemLike): string {
  return item._id?.toString() ?? String(item.offer_id ?? '');
}

function discoverItemSnapshot(item: Record<string, unknown> | null) {
  if (!item) return null;
  return {
    offer_id: item.offer_id,
    custom_title: item.custom_title,
    sort_order: item.sort_order,
  };
}

@Injectable()
export class DiscoverService {
  constructor(
    @InjectModel(DiscoverSection.name)
    private readonly sectionModel: Model<DiscoverSection>,
    private readonly adminActivity: AdminActivityService,
  ) {}

  async getSections() {
    return this.sectionModel.find().sort({ sort_order: 1 }).lean();
  }

  async reorderItems(
    type: string,
    order: string[],
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const section = await this.sectionModel.findOne({ type });
    if (!section) throw new NotFoundException('Discover section not found.');
    const current = (section.items ?? []) as unknown as ItemLike[];
    const previousOrder = current.map(discoverItemKey);
    // The list must be exactly the current items, each once. Anything else
    // would delete the items left out or duplicate a repeated one.
    const remaining = new Map<string, ItemLike[]>();
    for (const item of current) {
      const key = discoverItemKey(item);
      remaining.set(key, [...(remaining.get(key) ?? []), item]);
    }
    const reordered: unknown[] = [];
    for (const [i, id] of order.entries()) {
      const item = remaining.get(id)?.shift();
      if (!item) {
        throw new BadRequestException(
          'Reorder must list every item in the section exactly once.',
        );
      }
      const plain =
        typeof (item as { toObject?: unknown }).toObject === 'function'
          ? (item as unknown as { toObject(): object }).toObject()
          : item;
      reordered.push({ ...plain, sort_order: i });
    }
    if (reordered.length !== current.length) {
      throw new BadRequestException(
        'Reorder must list every item in the section exactly once.',
      );
    }
    section.items = reordered as any;
    try {
      await section.save();
    } catch (error) {
      // The save is guarded by __v; an add that landed after the read bumps it
      // (addItem $inc), so the reorder is refused rather than dropping it.
      if ((error as { name?: string })?.name === 'VersionError') {
        throw new ConflictException(
          'Discover section changed; reload and try again.',
        );
      }
      throw error;
    }
    if (actor?.id && JSON.stringify(previousOrder) !== JSON.stringify(order)) {
      const changes = [
        {
          field: 'order',
          from: auditActivityValue(previousOrder),
          to: auditActivityValue(order),
        },
      ];
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'discover_item.reordered',
        entity_type: 'discover_section',
        entity_id: type,
        summary: summarizeActivityChanges(changes),
        metadata: { section_type: type, changes },
      });
    }
    return { success: true };
  }

  async addItem(
    type: string,
    item: { offer_id: string; custom_title?: string },
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    if (!(DISCOVER_SECTION_TYPES as readonly string[]).includes(type)) {
      throw new BadRequestException('Unknown Discover section type.');
    }
    const result = await this.sectionModel.findOneAndUpdate(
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
    if (actor?.id && result) {
      const added = (result.items ?? []).find(
        (row: { offer_id?: string }) => row.offer_id === item.offer_id,
      );
      const snapshot = discoverItemSnapshot(
        added as unknown as Record<string, unknown>,
      );
      const changes = diffActivityFields({ item: null }, { item: snapshot }, [
        'item',
      ]);
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'discover_item.added',
        entity_type: 'discover_item',
        entity_id: String(
          (added as { _id?: { toString(): string } })?._id?.toString() ??
            item.offer_id,
        ),
        summary: summarizeActivityChanges(changes),
        metadata: { section_type: type, changes },
      });
    }
    return result;
  }

  async updateItem(
    type: string,
    itemId: string,
    data: { custom_title?: string; sort_order?: number },
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const section = await this.sectionModel.findOne({
      type,
      'items._id': itemId,
    });
    const beforeItem = section?.items?.find(
      (row: any) => row._id?.toString() === itemId,
    ) as unknown as Record<string, unknown> | undefined;
    const update: Record<string, any> = {};
    if (data.custom_title !== undefined)
      update['items.$.custom_title'] = data.custom_title;
    if (data.sort_order !== undefined)
      update['items.$.sort_order'] = data.sort_order;
    const result = await this.sectionModel.findOneAndUpdate(
      { type, 'items._id': itemId },
      { $set: update },
      { returnDocument: 'after' },
    );
    if (actor?.id && beforeItem && result) {
      const afterItem = (result.items ?? []).find(
        (row: any) => row._id?.toString() === itemId,
      ) as unknown as Record<string, unknown> | undefined;
      const fields = Object.keys(data);
      const changes = diffActivityFields(
        Object.fromEntries(fields.map((field) => [field, beforeItem[field]])),
        Object.fromEntries(fields.map((field) => [field, afterItem?.[field]])),
        fields,
      );
      if (changes.length > 0) {
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'discover_item.updated',
          entity_type: 'discover_item',
          entity_id: itemId,
          summary: summarizeActivityChanges(changes),
          metadata: { section_type: type, changes },
        });
      }
    }
    return result;
  }

  async deleteItem(
    type: string,
    itemId: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const section = await this.sectionModel.findOne({
      type,
      'items._id': itemId,
    });
    const beforeItem = section?.items?.find(
      (row: any) => row._id?.toString() === itemId,
    ) as unknown as Record<string, unknown> | undefined;
    const result = await this.sectionModel.findOneAndUpdate(
      { type },
      { $pull: { items: { _id: itemId } } },
      { returnDocument: 'after' },
    );
    if (actor?.id && beforeItem) {
      const changes = diffActivityFields(
        { item: discoverItemSnapshot(beforeItem) },
        { item: null },
        ['item'],
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'discover_item.deleted',
        entity_type: 'discover_item',
        entity_id: itemId,
        summary: summarizeActivityChanges(changes),
        metadata: { section_type: type, changes },
      });
    }
    return result;
  }
}
