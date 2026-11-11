import { ConflictException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import {
  ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
  type AdminV2CategoryOrderResponse,
} from '@gogocash/contracts';
import { Category } from 'src/offer/schemas/category.schema';
import {
  HQ_ACCESS,
  activityGeoMetadata,
  assertCanMutateGlobal,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  auditActivityValue,
  summarizeActivityChanges,
} from '../activity/admin-activity-changes';

/** Same active filter as `OfferService.activeCategoryFilter('')`. */
const ACTIVE_CATEGORY_FILTER: Record<string, unknown> = {
  $or: [
    { lifecycle_status: 'active' },
    { lifecycle_status: mongoose.trusted({ $exists: false }) },
  ],
};

@Injectable()
export class CategoryOrderService {
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
    private readonly adminActivity: AdminActivityService,
  ) {}

  /**
   * Save the worldwide category display order. The body must list every
   * active category exactly once; otherwise 409 and nothing is written.
   * Head office + brands:manage only (`assertCanMutateGlobal`).
   */
  async saveCategoryOrder(
    order: string[],
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ): Promise<AdminV2CategoryOrderResponse> {
    assertCanMutateGlobal(access);

    const active = await this.categoryModel
      .find(ACTIVE_CATEGORY_FILTER)
      .select('_id sort_order')
      .lean()
      .exec();
    const shown = active.map((row) => String(row._id));
    const ids = order.map(String);
    const once = new Set(ids).size === ids.length;
    const sameSize = ids.length === shown.length;
    const known = ids.every((id) => shown.includes(id));
    if (!once || !sameSize || !known) {
      throw new ConflictException(ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE);
    }

    const previousOrder = [...active]
      .sort((a, b) => {
        const aPlaced = typeof a.sort_order === 'number';
        const bPlaced = typeof b.sort_order === 'number';
        if (aPlaced && bPlaced && a.sort_order !== b.sort_order) {
          return (a.sort_order as number) - (b.sort_order as number);
        }
        if (aPlaced !== bPlaced) return aPlaced ? -1 : 1;
        return String(a._id).localeCompare(String(b._id));
      })
      .map((row) => String(row._id));

    const ops = ids.map((id, i) => ({
      updateOne: {
        filter: { _id: id },
        update: mongoose.trusted({ $set: { sort_order: i } }),
      },
    }));
    await this.categoryModel.bulkWrite(ops);

    if (actor?.id) {
      const changes = [
        {
          field: 'order',
          from: auditActivityValue(previousOrder),
          to: auditActivityValue(ids),
        },
      ];
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'category.order.updated',
        entity_type: 'category_order',
        entity_id: 'global',
        summary: summarizeActivityChanges(changes),
        metadata: {
          ...activityGeoMetadata([], access),
          changes,
        },
      });
    }

    return { order: [...ids] };
  }
}
