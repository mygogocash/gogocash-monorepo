import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { ClientSession, Model, Types } from 'mongoose';
import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireObjectId,
  requireOneOf,
} from 'src/common/mongo-query';
import { User } from 'src/user/schemas/user.schema';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { SubscriptionPlan } from './schemas/subscription-plan.schema';
import { Subscription } from './schemas/subscription.schema';
import {
  CreateSubscriptionPlanDto,
  UpdateSubscriptionPlanDto,
} from './dto/subscription.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  diffActivityFields,
  summarizeActivityChanges,
} from '../activity/admin-activity-changes';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * `Subscription.user_id` is a Mixed path (audit/mixed-object-id-paths.ts):
 * mongoose never casts it, so a row may hold the id as an ObjectId or as its
 * 24-hex text, and a stray row may hold neither. This reads a stored value as
 * an ObjectId, or null when it is no id (#5514).
 */
function storedUserId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  return typeof value === 'string' && OBJECT_ID_HEX.test(value)
    ? new Types.ObjectId(value)
    : null;
}

/** Both forms a member's id may be stored in on the Mixed `user_id` path. */
function storedForms(userId: Types.ObjectId): [Types.ObjectId, string] {
  return [userId, userId.toHexString()];
}

const SUBSCRIPTION_PLAN_AUDIT_FIELDS = [
  'name',
  'description',
  'price',
  'currency',
  'billing_cycle',
  'features',
  'trial_days',
  'is_active',
] as const;

@Injectable()
export class SubscriptionsService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(SubscriptionPlan.name)
    private readonly subscriptionPlanModel: Model<SubscriptionPlan>,
    @InjectModel(Subscription.name)
    private readonly subscriptionModel: Model<Subscription>,
    private readonly adminActivity: AdminActivityService,
  ) {}

  /**
   * The frames above the list, held to the admin's markets as the list is
   * (#5286): an admin with no markets sees zeros.
   */
  async getStats(access: AdminGeoAccess = HQ_ACCESS) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { by_status: {}, total_revenue: 0 };
    }
    const scope = await this.membersInScope(access);
    const [statusCounts, revenueResult] = await Promise.all([
      this.subscriptionModel
        .aggregate([
          ...(scope ? [{ $match: scope }] : []),
          { $group: { _id: '$status', count: mongoose.trusted({ $sum: 1 }) } },
        ])
        .exec(),
      this.subscriptionModel
        .aggregate([
          { $match: { status: 'active', ...scope } },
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
              total_revenue: mongoose.trusted({ $sum: '$plan.price' }),
            },
          },
        ])
        .exec(),
    ]);

    const byStatus: Record<string, number> = {};
    for (const entry of statusCounts) {
      byStatus[entry._id] = entry.count;
    }

    return {
      by_status: byStatus,
      total_revenue:
        revenueResult.length > 0 ? revenueResult[0].total_revenue : 0,
    };
  }

  /**
   * Every plan, cheapest first, each with `subscriber_count`: its active
   * subscriptions, counted within the admin's markets (#5286). An admin with
   * no markets still sees every plan, each at 0.
   */
  async getPlans(access: AdminGeoAccess = HQ_ACCESS) {
    const plans = await this.subscriptionPlanModel
      .find()
      .sort({ price: 1 })
      .lean()
      .exec();
    const counts = new Map<string, number>();
    if (!isEmptyCountryAssignment(access.countrySet)) {
      const scope = await this.membersInScope(access, { status: 'active' });
      const perPlan: { _id: unknown; count: number }[] =
        await this.subscriptionModel
          .aggregate([
            { $match: { status: 'active', ...scope } },
            {
              $group: { _id: '$plan_id', count: mongoose.trusted({ $sum: 1 }) },
            },
          ])
          .exec();
      // A plan stored once as an ObjectId and once as text groups twice, so
      // the counts add up instead of the last group winning.
      for (const entry of perPlan) {
        const key = String(entry._id);
        counts.set(key, (counts.get(key) ?? 0) + entry.count);
      }
    }
    return plans.map((plan) => ({
      ...plan,
      subscriber_count: counts.get(String(plan._id)) ?? 0,
    }));
  }

  /**
   * The `user_id` clause that holds a subscription read to the admin's
   * markets, or null for head office (every market). Only the holders of
   * the subscriptions matching `subscriptions` are looked at. Callers return
   * early for an empty assignment, which reads nothing.
   */
  private async membersInScope(
    access: AdminGeoAccess,
    subscriptions: Record<string, unknown> = {},
  ): Promise<{ user_id: { $in: unknown[] } } | null> {
    if (isHqCountrySet(access.countrySet)) return null;
    return {
      user_id: mongoose.trusted({
        $in: await this.holdersWhere(subscriptions, {}, access),
      }),
    };
  }

  /**
   * The ids of the members who hold a subscription matching `subscriptions`,
   * match `members` and are in the admin's markets (#5514), in both forms a
   * `user_id` may be stored in. It starts from the subscriptions: their
   * distinct `user_id`s, then the users among them, a read on the `_id`
   * index. Users have no `market` index, so a users read keyed on the market
   * alone would scan the collection, and its answer would grow with the
   * market. A stored value that is no id never reaches the users read, where
   * it would fail the cast; its row is left out, as before.
   */
  private async holdersWhere(
    subscriptions: Record<string, unknown>,
    members: Record<string, unknown>,
    access: AdminGeoAccess,
  ): Promise<unknown[]> {
    const holders: { _id: unknown }[] = await this.subscriptionModel
      .aggregate([
        ...(Object.keys(subscriptions).length > 0
          ? [{ $match: mongoFilter(subscriptions) }]
          : []),
        { $group: { _id: '$user_id' } },
      ])
      .exec();
    const byHex = new Map<string, Types.ObjectId>();
    for (const holder of holders) {
      const holderId = storedUserId(holder._id);
      if (holderId) byHex.set(holderId.toHexString(), holderId);
    }
    return this.membersIn([...byHex.values()], members, access);
  }

  /**
   * Of `holderIds`, the members who match `members` and are in the admin's
   * markets, in both forms a `user_id` may be stored in. A member with no
   * market stored is read as the home market (`mergeMarketScope`).
   */
  private async membersIn(
    holderIds: Types.ObjectId[],
    members: Record<string, unknown>,
    access: AdminGeoAccess,
  ): Promise<unknown[]> {
    if (holderIds.length === 0) return [];
    const inScope = await this.userModel
      .find(
        mongoFilter(
          mergeMarketScope(
            { ...members, _id: mongoose.trusted({ $in: holderIds }) },
            access.countrySet,
          ),
        ),
      )
      .select('_id')
      .lean()
      .exec();
    return inScope.flatMap((user) =>
      storedForms(new Types.ObjectId(String(user._id))),
    );
  }

  /**
   * #3960: a plan is a money setting (its price, cycle and trial), so each
   * save and its Platform activity event share one transaction, as a tier
   * delete's do (#4367): a lost event aborts the save, and a save that fails
   * records nothing.
   */
  async createPlan(data: CreateSubscriptionPlanDto, actor: AdminActor) {
    return this.inTransaction(async (session) => {
      const [plan] = await this.subscriptionPlanModel.create([data], {
        session,
      });
      const row = plan.toObject() as unknown as Record<string, unknown>;
      const changes = diffActivityFields(
        Object.fromEntries(
          SUBSCRIPTION_PLAN_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        Object.fromEntries(
          SUBSCRIPTION_PLAN_AUDIT_FIELDS.map((field) => [field, row[field]]),
        ),
        SUBSCRIPTION_PLAN_AUDIT_FIELDS,
      );
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'subscription_plan.created',
          entity_type: 'subscription_plan',
          entity_id: String(plan._id),
          summary: summarizeActivityChanges(changes),
          metadata: { changes },
        },
        session,
      );
      return row;
    });
  }

  async updatePlan(
    id: string,
    data: UpdateSubscriptionPlanDto,
    actor: AdminActor,
  ) {
    const planId = requireObjectId(id, 'plan id');
    const patch: Partial<UpdateSubscriptionPlanDto> = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.description !== undefined) patch.description = data.description;
    if (data.price !== undefined) patch.price = data.price;
    if (data.currency !== undefined) patch.currency = data.currency;
    if (data.billing_cycle !== undefined)
      patch.billing_cycle = data.billing_cycle;
    if (data.features !== undefined) patch.features = data.features;
    if (data.trial_days !== undefined) patch.trial_days = data.trial_days;
    if (data.is_active !== undefined) patch.is_active = data.is_active;

    // The read is in the transaction, so the before values are the ones the
    // save replaced.
    return this.inTransaction(async (session) => {
      const before = await this.subscriptionPlanModel
        .findById(planId)
        .session(session)
        .lean()
        .exec();
      if (!before) {
        throw new NotFoundException(`Plan ${id} not found`);
      }

      const plan = await this.subscriptionPlanModel
        .findByIdAndUpdate(
          planId,
          { $set: patch },
          { returnDocument: 'after', session },
        )
        .lean()
        .exec();
      if (!plan) {
        throw new NotFoundException(`Plan ${id} not found`);
      }

      const changes = diffActivityFields(
        before as unknown as Record<string, unknown>,
        plan as unknown as Record<string, unknown>,
        Object.keys(patch),
      );
      if (changes.length > 0) {
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'subscription_plan.updated',
            entity_type: 'subscription_plan',
            entity_id: id,
            summary: summarizeActivityChanges(changes),
            metadata: { changes },
          },
          session,
        );
      }
      return plan;
    });
  }

  async deletePlan(id: string, actor: AdminActor) {
    const planId = requireObjectId(id, 'plan id');

    return this.inTransaction(async (session) => {
      const plan = await this.subscriptionPlanModel
        .findById(planId)
        .session(session)
        .lean()
        .exec();
      if (!plan) {
        throw new NotFoundException(`Plan ${id} not found`);
      }

      const { deletedCount } = await this.subscriptionPlanModel
        .deleteOne({ _id: planId }, { session })
        .exec();
      if (deletedCount !== 1) {
        throw new NotFoundException(`Plan ${id} not found`);
      }

      const changes = diffActivityFields(
        plan as unknown as Record<string, unknown>,
        Object.fromEntries(
          SUBSCRIPTION_PLAN_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        SUBSCRIPTION_PLAN_AUDIT_FIELDS,
      );
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'subscription_plan.deleted',
          entity_type: 'subscription_plan',
          entity_id: id,
          summary: summarizeActivityChanges(changes),
          metadata: { changes },
        },
        session,
      );
      return { deleted: true };
    });
  }

  /** `work` in one transaction on the plan collection's connection. */
  private async inTransaction<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.subscriptionPlanModel.db.startSession();
    try {
      return await session.withTransaction(() => work(session));
    } finally {
      await session.endSession();
    }
  }

  async getSubscriptions(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      status?: string;
      planId?: string;
      userId?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      };
    }

    const filter: Record<string, any> = {};

    if (query.status) {
      filter.status = requireOneOf(
        query.status,
        ['active', 'paused', 'cancelled', 'expired'] as const,
        'status',
      );
    }

    if (query.planId) {
      filter.plan_id = requireObjectId(query.planId, 'plan id');
    }

    // One member's subscriptions (#5514): the search matches only email and
    // username. A 24-hex ID only, as the query DTO holds it.
    if (query.userId !== undefined) {
      if (!OBJECT_ID_HEX.test(query.userId)) {
        throw new BadRequestException('The user id you provided is not valid.');
      }
      filter.user_id = mongoose.trusted({
        $in: storedForms(new Types.ObjectId(query.userId)),
      });
    }

    const needsUserScope =
      Boolean(query.search) || !isHqCountrySet(access.countrySet);
    if (needsUserScope) {
      const userMatch: Record<string, unknown> = {};
      if (query.search) {
        const searchRegex = mongoCaseInsensitiveRegex(query.search);
        userMatch.$or = [{ email: searchRegex }, { username: searchRegex }];
      }
      filter.user_id = mongoose.trusted({
        $in: await this.holdersWhere(filter, userMatch, access),
      });
    }

    const [subscriptions, total] = await Promise.all([
      this.subscriptionModel
        .find(mongoFilter(filter))
        .populate('user_id', 'email username')
        .populate('plan_id', 'name price currency billing_cycle')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.subscriptionModel.countDocuments(mongoFilter(filter)).exec(),
    ]);

    return {
      data: subscriptions,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * #5570: a call with no scope, or a scope whose two halves disagree (a
   * country admin whose set claims every market), is refused before the
   * subscription is read; it is never read as head office.
   */
  async getDetail(id: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const subscriptionId = requireObjectId(id, 'subscription id');

    const subscription = await this.subscriptionModel
      .findById(subscriptionId)
      .populate('user_id', 'email username market')
      .populate(
        'plan_id',
        'name description price currency billing_cycle features',
      )
      .lean()
      .exec();

    if (!subscription) {
      throw new NotFoundException(`Subscription ${id} not found`);
    }

    // The populated member (null once the member is gone) carries its id.
    const member = subscription.user_id as unknown;
    await this.assertHolderInScope(
      member && typeof member === 'object' && '_id' in member
        ? member._id
        : member,
      access,
    );

    return subscription;
  }

  /**
   * #5570: the detail and every action hold to the admin's markets as the
   * list does. The member is read by the stored `user_id`, in either form,
   * and a member with no market stored is read as the home market. A member
   * who no longer exists, or a stored value that is no id, is outside every
   * country admin's markets. Refused with the out-of-scope 403 the other
   * scoped admin routes answer. Head office reads no member.
   */
  private async assertHolderInScope(
    storedUser: unknown,
    access: AdminGeoAccess,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    const holderId = storedUserId(storedUser);
    const inScope = holderId
      ? await this.membersIn([holderId], {}, access)
      : [];
    if (inScope.length === 0) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
  }

  /**
   * #5570: held to the admin's markets. A call with no scope, or a malformed
   * one, is refused before anything is read. The member is checked before
   * the subscription's status and before anything is written, so a refusal
   * changes nothing and does not reveal the status. As in `updateUser` and
   * the credit scores, an unknown id is answered 404 before the market
   * check, so the answer does tell whether the subscription exists.
   */
  async performAction(
    id: string,
    action: string,
    access: AdminGeoAccess,
    days?: number,
  ) {
    requireAdminGeoAccess(access);
    const subscriptionId = requireObjectId(id, 'subscription id');
    const normalizedAction = requireOneOf(
      action,
      ['cancel', 'pause', 'resume', 'extend'] as const,
      'action',
    );

    const subscription = await this.subscriptionModel
      .findById(subscriptionId)
      .exec();
    if (!subscription) {
      throw new NotFoundException(`Subscription ${id} not found`);
    }
    await this.assertHolderInScope(subscription.user_id, access);

    switch (normalizedAction) {
      case 'cancel': {
        if (subscription.status === 'cancelled') {
          throw new BadRequestException('Subscription is already cancelled');
        }
        subscription.status = 'cancelled';
        subscription.cancelled_at = new Date();
        break;
      }
      case 'pause': {
        if (subscription.status !== 'active') {
          throw new BadRequestException(
            'Only active subscriptions can be paused',
          );
        }
        subscription.status = 'paused';
        subscription.paused_at = new Date();
        break;
      }
      case 'resume': {
        if (subscription.status !== 'paused') {
          throw new BadRequestException(
            'Only paused subscriptions can be resumed',
          );
        }
        subscription.status = 'active';
        subscription.paused_at = null;
        break;
      }
      case 'extend': {
        const extensionDays = days ?? 30;
        const currentEnd = new Date(subscription.current_period_end);
        currentEnd.setDate(currentEnd.getDate() + extensionDays);
        subscription.current_period_end = currentEnd;
        break;
      }
      default: {
        // Exhaustiveness guard: unreachable for valid, typed actions.
        const _exhaustive: never = normalizedAction;
        void _exhaustive;
        throw new BadRequestException(
          "This action isn't supported. Please refresh and try again.",
        );
      }
    }

    await subscription.save();
    return subscription.toObject();
  }
}
