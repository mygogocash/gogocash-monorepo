import { Injectable } from '@nestjs/common';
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
    if (!section) return { success: false, message: 'Section not found' };
    const previousOrder = (section.items ?? []).map(
      (item: { _id?: { toString(): string }; offer_id?: string }) =>
        item._id?.toString() ?? String(item.offer_id ?? ''),
    );
    const reordered = order
      .map((id, i) => {
        const item = section.items?.find(
          (it: any) => it._id?.toString() === id || it.offer_id === id,
        );
        return item ? { ...item, sort_order: i } : null;
      })
      .filter(Boolean);
    section.items = reordered as any;
    await section.save();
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
      const changes = diffActivityFields(
        { item: null },
        { item: snapshot },
        ['item'],
      );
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
      (row: { _id?: { toString(): string } }) =>
        row._id?.toString() === itemId,
    ) as Record<string, unknown> | undefined;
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
        (row: { _id?: { toString(): string } }) =>
          row._id?.toString() === itemId,
      ) as Record<string, unknown> | undefined;
      const fields = Object.keys(data);
      const changes = diffActivityFields(
        Object.fromEntries(fields.map((field) => [field, beforeItem[field]])),
        Object.fromEntries(
          fields.map((field) => [field, afterItem?.[field]]),
        ),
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
      (row: { _id?: { toString(): string } }) =>
        row._id?.toString() === itemId,
    ) as Record<string, unknown> | undefined;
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
