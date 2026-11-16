import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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
import {
  DiscoverSectionPort,
  type DiscoverSectionItemRow,
} from './discover-section.port';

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

/**
 * True when every reordered item equals the stored item at that position.
 * The old save then had no delta and sent no update.
 */
function discoverItemsUnchanged(
  current: readonly DiscoverSectionItemRow[],
  reordered: readonly DiscoverSectionItemRow[],
): boolean {
  if (current.length !== reordered.length) return false;
  return current.every((item, index) => {
    const next = reordered[index];
    return (
      item.offer_id === next.offer_id &&
      item.custom_title === next.custom_title &&
      item.sort_order === next.sort_order
    );
  });
}

@Injectable()
export class DiscoverService {
  constructor(
    private readonly discoverSections: DiscoverSectionPort,
    private readonly adminActivity: AdminActivityService,
  ) {}

  async getSections() {
    return this.discoverSections.listSections();
  }

  async reorderItems(
    type: string,
    order: string[],
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const section = await this.discoverSections.findByType(type);
    if (!section) throw new NotFoundException('Discover section not found.');
    const current = section.items ?? [];
    const previousOrder = current.map(discoverItemKey);
    // The list must be exactly the current items, each once. Anything else
    // would delete the items left out or duplicate a repeated one.
    const remaining = new Map<string, DiscoverSectionItemRow[]>();
    for (const item of current) {
      const key = discoverItemKey(item);
      remaining.set(key, [...(remaining.get(key) ?? []), item]);
    }
    const reordered: DiscoverSectionItemRow[] = [];
    for (const [i, id] of order.entries()) {
      const item = remaining.get(id)?.shift();
      if (!item) {
        throw new BadRequestException(
          'Reorder must list every item in the section exactly once.',
        );
      }
      reordered.push({ ...item, sort_order: i });
    }
    if (reordered.length !== current.length) {
      throw new BadRequestException(
        'Reorder must list every item in the section exactly once.',
      );
    }
    // Nothing changed, so the old save sent no update: the version and
    // updatedAt stay put, no activity row is written, and an add that lands
    // after this read is kept instead of answering 409.
    if (discoverItemsUnchanged(current, reordered)) {
      return { success: true };
    }
    // The update is guarded by the version read above; an add that landed
    // after the read bumps it, so the reorder answers 'stale' rather than
    // dropping the added item (#5133 L1).
    const outcome = await this.discoverSections.replaceItems(
      section.id,
      section.version,
      reordered,
    );
    if (outcome === 'stale') {
      throw new ConflictException(
        'Discover section changed; reload and try again.',
      );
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
    const result = await this.discoverSections.addItem(type, item);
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
        // A hydrated item hides a legacy `_id` (`_id: false`). The wire row
        // still carries it, because the response body does. The activity
        // row names the offer, which is what that hydrated item exposed.
        entity_id: String(item.offer_id),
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
    const section = await this.discoverSections.findByTypeAndItem(type, itemId);
    const beforeItem = section?.items?.find(
      (row) => (row as ItemLike)._id?.toString() === itemId,
    ) as unknown as Record<string, unknown> | undefined;
    const result = await this.discoverSections.updateItem(type, itemId, data);
    if (actor?.id && beforeItem && result) {
      const afterItem = (result.items ?? []).find(
        (row) => (row as ItemLike)._id?.toString() === itemId,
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
    const section = await this.discoverSections.findByTypeAndItem(type, itemId);
    const beforeItem = section?.items?.find(
      (row) => (row as ItemLike)._id?.toString() === itemId,
    ) as unknown as Record<string, unknown> | undefined;
    const result = await this.discoverSections.removeItem(type, itemId);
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
