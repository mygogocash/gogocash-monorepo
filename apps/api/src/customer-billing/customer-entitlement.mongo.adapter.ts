import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types, type QueryFilter } from 'mongoose';

import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { User } from 'src/user/schemas/user.schema';
import {
  CustomerEntitlementPort,
  type EntitlementMember,
  type EntitlementMembership,
  type EntitlementPeriod,
  type EntitlementPermit,
  type EntitlementTier,
  type EntitlementWrite,
  type InactiveLook,
  type InactiveLookRelease,
  type MembershipExpiryFields,
  type MembershipProjectionFence,
  type MembershipPurchaseFields,
  type PermitIdentity,
  type SlotReservation,
} from './customer-entitlement.port';
import { GoGoPassEnrollmentPermit } from './schemas/gogopass-enrollment-permit.schema';

/** The member fields every eligibility read selects. */
const BILLING_MEMBER_FIELDS =
  '_id revenuecat_app_user_id disabled deletion_requested_at anonymized_at';

/** The service's own duplicate test, word for word: code 11000 only. */
function isDuplicate(error: unknown): boolean {
  return (error as { code?: number })?.code === 11000;
}

function isObjectId(value: unknown): value is Types.ObjectId {
  return (
    value instanceof Types.ObjectId ||
    (value !== null &&
      typeof value === 'object' &&
      (value as { _bsontype?: unknown })._bsontype === 'ObjectId')
  );
}

/**
 * A lean row with every ObjectId, at any depth, as its 24 lower-case hex
 * characters; every other value exactly as stored.
 */
function plain(value: unknown): unknown {
  if (isObjectId(value)) return value.toHexString();
  if (Array.isArray(value)) return value.map(plain);
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, plain(field)]),
    );
  }
  return value;
}

function plainRow<Row>(row: unknown): Row | null {
  return row ? (plain(row) as Row) : null;
}

/** A tier with only whether it is active: absent when not stored. */
function tierRow(tier: unknown): EntitlementTier | null {
  if (!tier) return null;
  const stored = tier as { is_active?: unknown };
  return 'is_active' in stored ? { is_active: stored.is_active } : {};
}

/** A period as the service built it before the move: the tier id an ObjectId. */
function storedPeriod(period: EntitlementPeriod) {
  return { ...period, tier_id: new Types.ObjectId(period.tier_id) };
}

/** The fence of both membership projection writes, in the service's key order. */
function projectionFilter(
  fence: MembershipProjectionFence,
): QueryFilter<Membership> {
  return {
    benefits_terminated_at: { $exists: false },
    user_id: new Types.ObjectId(fence.userId),
    source: 'revenuecat',
    $or: [
      { provider_observed_at: { $exists: false } },
      { provider_observed_at: { $lte: fence.observedAt } },
    ],
  };
}

/** A started purchase's identity, in the reconciliation's key order. */
function startedPurchaseIdentity(identity: PermitIdentity) {
  return {
    app_user_id: identity.appUserId,
    status: 'purchase_started' as const,
    user_id: new Types.ObjectId(identity.userId),
  };
}

/** The activation's identity, in the activation's key order. */
function activationIdentity(identity: PermitIdentity) {
  return {
    app_user_id: identity.appUserId,
    user_id: new Types.ObjectId(identity.userId),
  };
}

/** The marks an activation clears, in the service's order. */
const ACTIVATION_UNSET = {
  last_provider_inactive_at: '',
  last_provider_status: '',
  provider_inactive_observations: '',
  reservation_attempt_id: '',
  reserved_until: '',
};

/**
 * #6404 Part 6: the MongoDB side of `CustomerEntitlementPort`, and the only
 * part of `CustomerEntitlementService` that injects a model. Each method
 * sends the query the service sent before the move at the call sites named
 * on it (`customer-entitlement.service.ts` lines on main `197e448b71`): the
 * same filter with its keys in the same order, the same update, options,
 * projection, `lean()` or hydrated read and `.exec()`. Ids the service now
 * hands in as text become the ObjectIds it built or read before; rows go
 * back with their ObjectIds as text.
 *
 * Each method is `async` and builds and starts its query before its first
 * `await`, so the reads the service runs together still start together, in
 * the order it calls them. Only the three writes the service caught a
 * duplicate key on (the slot reservation, the app user id claim and the
 * purchase projection) catch, with the service's own test (code 11000
 * only); every other error is rethrown as the same object, and nothing is
 * logged.
 */
@Injectable()
export class MongoCustomerEntitlementAdapter extends CustomerEntitlementPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(MembershipTier.name)
    private readonly membershipTierModel: Model<MembershipTier>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassEnrollmentPermit.name)
    private readonly enrollmentPermitModel: Model<GoGoPassEnrollmentPermit>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
  ) {
    super();
  }

  /** Main `:420` (`findEligibleBillingUser`, after `isValidObjectId`) and `:323`. */
  async findBillingMember(userId: string): Promise<EntitlementMember | null> {
    if (!isValidObjectId(userId)) return null;
    const user = await this.userModel
      .findById(new Types.ObjectId(userId))
      .select(BILLING_MEMBER_FIELDS)
      .lean()
      .exec();
    return plainRow<EntitlementMember>(user);
  }

  /** Main `:383` (`ensureAppUserId`), with its duplicate catch at `:404`. */
  async claimAppUserId(
    userId: string,
    candidate: string,
  ): Promise<EntitlementWrite<EntitlementMember>> {
    try {
      const claimed = await this.userModel
        .findOneAndUpdate(
          {
            _id: new Types.ObjectId(userId),
            anonymized_at: null,
            deletion_requested_at: null,
            disabled: { $ne: true },
            $or: [
              { revenuecat_app_user_id: { $exists: false } },
              { revenuecat_app_user_id: null },
              { revenuecat_app_user_id: '' },
            ],
          },
          { $set: { revenuecat_app_user_id: candidate } },
          { returnDocument: 'after', runValidators: true },
        )
        .select('_id revenuecat_app_user_id')
        .lean()
        .exec();
      return {
        outcome: 'written',
        row: plainRow<EntitlementMember>(claimed),
      };
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      return { outcome: 'duplicate' };
    }
  }

  /** Main `:278` (`syncByAppUserIds`): the ids handed on as given. */
  async findEligibleMembersByAppUserIds(
    appUserIds: string[],
  ): Promise<EntitlementMember[]> {
    const users = await this.userModel
      .find({
        anonymized_at: null,
        deletion_requested_at: null,
        disabled: { $ne: true },
        revenuecat_app_user_id: { $in: appUserIds },
      })
      .select('_id revenuecat_app_user_id')
      .lean()
      .exec();
    return users.map((user) => plain(user) as EntitlementMember);
  }

  /** Main `:701` (`syncCosmeticMembershipTier`): hydrated, no options. */
  async projectMembershipBadge(
    userId: string,
    revenueCatAppUserId: unknown,
    active: boolean,
  ): Promise<void> {
    await this.userModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(userId),
          anonymized_at: null,
          deletion_requested_at: null,
          disabled: { $ne: true },
          revenuecat_app_user_id: revenueCatAppUserId,
        },
        active
          ? { $set: { membership_tier: 'gogopass' } }
          : { $unset: { membership_tier: '' } },
      )
      .exec();
  }

  /** Main `:736` (`toStatus`) and `:856` (`assertPurchaseReady`): the id as text. */
  async findEnrollmentTier(tierId: string): Promise<EntitlementTier | null> {
    const tier = await this.membershipTierModel.findById(tierId).lean().exec();
    return tierRow(tier);
  }

  /** Main `:521` (`projectSnapshot`), which built the ObjectId at `:520`. */
  async findPurchaseTier(tierId: string): Promise<EntitlementTier | null> {
    const tier = await this.membershipTierModel
      .findById(new Types.ObjectId(tierId))
      .lean()
      .exec();
    return tierRow(tier);
  }

  /** Main `:96`, `:448`, `:670` and `:855`. */
  async findMembership(userId: string): Promise<EntitlementMembership | null> {
    const membership = await this.membershipModel
      .findOne({ user_id: new Types.ObjectId(userId) })
      .lean()
      .exec();
    return plainRow<EntitlementMembership>(membership);
  }

  /** Main `:75` (`getSubscriptionStatus` while RevenueCat is off). */
  async findRevenueCatMembership(
    userId: string,
  ): Promise<EntitlementMembership | null> {
    const membership = await this.membershipModel
      .findOne({ source: 'revenuecat', user_id: new Types.ObjectId(userId) })
      .lean()
      .exec();
    return plainRow<EntitlementMembership>(membership);
  }

  /** Main `:478` (`projectSnapshot`, an inactive snapshot). */
  async expireMembership(
    fence: MembershipProjectionFence,
    fields: MembershipExpiryFields,
  ): Promise<EntitlementMembership | null> {
    const membership = await this.membershipModel
      .findOneAndUpdate(
        projectionFilter(fence),
        {
          $set: {
            ...fields,
            provider_entitlement_periods:
              fields.provider_entitlement_periods.map(storedPeriod),
          },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
    return plainRow<EntitlementMembership>(membership);
  }

  /** Main `:600` (`projectSnapshot`, an active snapshot), its catch at `:614`. */
  async writePurchasedMembership(
    fence: MembershipProjectionFence,
    fields: MembershipPurchaseFields,
  ): Promise<EntitlementWrite<EntitlementMembership>> {
    try {
      const membership = await this.membershipModel
        .findOneAndUpdate(
          projectionFilter(fence),
          {
            $set: {
              ...fields,
              user_id: new Types.ObjectId(fields.user_id),
              tier_id: new Types.ObjectId(fields.tier_id),
              provider_entitlement_periods:
                fields.provider_entitlement_periods.map(storedPeriod),
            },
          },
          { returnDocument: 'after', runValidators: true, upsert: true },
        )
        .lean()
        .exec();
      return {
        outcome: 'written',
        row: plainRow<EntitlementMembership>(membership),
      };
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      return { outcome: 'duplicate' };
    }
  }

  /** Main `:112`, `:167` and `:732`. */
  async findPermit(userId: string): Promise<EntitlementPermit | null> {
    const permit = await this.enrollmentPermitModel
      .findOne({ user_id: new Types.ObjectId(userId) })
      .lean()
      .exec();
    return plainRow<EntitlementPermit>(permit);
  }

  /** Main `:129` (`reserveEnrollment`'s slot loop), its catch at `:166`. */
  async reserveSlot(
    reservation: SlotReservation,
  ): Promise<EntitlementWrite<EntitlementPermit>> {
    const { slot } = reservation;
    try {
      const permit = await this.enrollmentPermitModel
        .findOneAndUpdate(
          {
            slot,
            $or: [
              { status: 'available' },
              { status: 'reserved', reserved_until: { $lte: reservation.now } },
            ],
          },
          {
            $set: {
              app_user_id: reservation.appUserId,
              reservation_attempt_id: reservation.attemptId,
              reserved_until: reservation.reservedUntil,
              status: 'reserved',
              user_id: new Types.ObjectId(reservation.userId),
            },
            $setOnInsert: { slot },
            $unset: {
              activated_at: '',
              last_provider_inactive_at: '',
              last_provider_status: '',
              provider_inactive_observations: '',
              purchase_started_at: '',
            },
          },
          {
            returnDocument: 'after',
            runValidators: true,
            setDefaultsOnInsert: true,
            upsert: true,
          },
        )
        .lean()
        .exec();
      return { outcome: 'written', row: plainRow<EntitlementPermit>(permit) };
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      return { outcome: 'duplicate' };
    }
  }

  /** Main `:191` (`releaseEnrollment`). */
  async releaseReservation(
    userId: string,
    attemptId: string,
  ): Promise<boolean> {
    if (typeof userId !== 'string' || !isValidObjectId(userId)) {
      throw new BadRequestException('The user id you provided is not valid.');
    }
    if (typeof attemptId !== 'string') {
      throw new BadRequestException(
        'The attempt id you provided is not valid.',
      );
    }
    const safeUserId = new Types.ObjectId(userId);
    const safeAttemptId = String(attemptId);
    const released = await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          reservation_attempt_id: safeAttemptId,
          status: 'reserved',
          user_id: safeUserId,
        },
        {
          $set: { status: 'available' },
          $unset: {
            activated_at: '',
            app_user_id: '',
            reservation_attempt_id: '',
            reserved_until: '',
            purchase_started_at: '',
            last_provider_inactive_at: '',
            last_provider_status: '',
            provider_inactive_observations: '',
            user_id: '',
          },
        },
        { returnDocument: 'before', runValidators: true },
      )
      .lean()
      .exec();
    return Boolean(released);
  }

  /** Main `:232` (`startEnrollmentPurchase`). */
  async startPurchase(
    reservation: PermitIdentity & { attemptId: string; now: Date },
  ): Promise<EntitlementPermit | null> {
    if (typeof reservation.appUserId !== 'string') {
      throw new BadRequestException(
        'The app user id you provided is not valid.',
      );
    }
    if (typeof reservation.attemptId !== 'string') {
      throw new BadRequestException(
        'The attempt id you provided is not valid.',
      );
    }
    if (
      !(reservation.now instanceof Date) ||
      !Number.isFinite(reservation.now.getTime())
    ) {
      throw new BadRequestException('The now you provided is not valid.');
    }
    if (
      typeof reservation.userId !== 'string' ||
      !isValidObjectId(reservation.userId)
    ) {
      throw new BadRequestException('The user id you provided is not valid.');
    }
    const safeAppUserId = String(reservation.appUserId);
    const safeAttemptId = String(reservation.attemptId);
    const safeNow = reservation.now;
    const safeUserId = new Types.ObjectId(reservation.userId);
    const permit = await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          app_user_id: safeAppUserId,
          reservation_attempt_id: safeAttemptId,
          reserved_until: { $gt: safeNow },
          status: 'reserved',
          user_id: safeUserId,
        },
        {
          $set: {
            purchase_started_at: safeNow,
            status: 'purchase_started',
          },
          $unset: { reserved_until: '' },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
    return plainRow<EntitlementPermit>(permit);
  }

  /** Main `:314` (`reconcilePurchaseStartedAppUserId`). */
  async findStartedPurchase(
    appUserId: string,
  ): Promise<EntitlementPermit | null> {
    const permit = await this.enrollmentPermitModel
      .findOne({ app_user_id: appUserId, status: 'purchase_started' })
      .select('_id app_user_id user_id status')
      .lean()
      .exec();
    return plainRow<EntitlementPermit>(permit);
  }

  /** Main `:341` (`reconcilePurchaseStartedAppUserId`, an active snapshot). */
  async activateStartedPurchase(
    identity: PermitIdentity & { now: Date },
  ): Promise<void> {
    await this.enrollmentPermitModel
      .findOneAndUpdate(
        startedPurchaseIdentity(identity),
        {
          $set: { activated_at: identity.now, status: 'activated' },
          $unset: ACTIVATION_UNSET,
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
  }

  /** Main `:723` (`toStatus`). */
  async countCommittedSeats(now: Date): Promise<number> {
    return this.enrollmentPermitModel
      .countDocuments({
        $or: [
          { status: 'activated' },
          { status: 'purchase_started' },
          { status: 'reserved', reserved_until: { $gt: now } },
        ],
      })
      .exec();
  }

  /** Main `:932` (`activateEnrollmentPermit`). */
  async hasActivatedPermit(identity: PermitIdentity): Promise<boolean> {
    const activated = await this.enrollmentPermitModel
      .findOne({ ...activationIdentity(identity), status: 'activated' })
      .lean()
      .exec();
    return Boolean(activated);
  }

  /** Main `:938` (`activateEnrollmentPermit`). */
  async activatePermit(
    identity: PermitIdentity & { now: Date },
  ): Promise<boolean> {
    const permit = await this.enrollmentPermitModel
      .findOneAndUpdate(
        { ...activationIdentity(identity), status: 'purchase_started' },
        {
          $set: { activated_at: identity.now, status: 'activated' },
          $unset: ACTIVATION_UNSET,
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
    return Boolean(permit);
  }

  /** Main `:995` (`reconcileInactivePurchaseStartedPermit`). */
  async releaseAfterInactiveLooks(
    release: InactiveLookRelease,
  ): Promise<boolean> {
    const released = await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          ...startedPurchaseIdentity(release),
          last_provider_inactive_at: { $lte: release.observationCutoff },
          provider_inactive_observations: {
            $gte: release.minInactiveObservations,
          },
          purchase_started_at: { $lte: release.startedAtOrBefore },
        },
        {
          $push: {
            reconciliation_history: {
              $each: [release.history],
              $slice: -20,
            },
          },
          $set: { status: 'available' },
          $unset: {
            activated_at: '',
            app_user_id: '',
            last_provider_inactive_at: '',
            last_provider_status: '',
            provider_inactive_observations: '',
            purchase_started_at: '',
            reservation_attempt_id: '',
            reserved_until: '',
            user_id: '',
          },
        },
        { returnDocument: 'before', runValidators: true },
      )
      .lean()
      .exec();
    return Boolean(released);
  }

  /** Main `:1040` (`reconcileInactivePurchaseStartedPermit`). */
  async recordInactiveLook(look: InactiveLook): Promise<void> {
    await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          ...startedPurchaseIdentity(look),
          $or: [
            { last_provider_inactive_at: { $exists: false } },
            { last_provider_inactive_at: null },
            { last_provider_inactive_at: { $lte: look.observationCutoff } },
          ],
        },
        {
          $inc: { provider_inactive_observations: 1 },
          $set: {
            last_provider_inactive_at: look.now,
            last_provider_status: look.providerStatus,
          },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
  }

  /** Main `:901` (`questBenefitsCompatible`). */
  async countIncompatibleQuests(now: Date): Promise<number> {
    return this.questModel
      .countDocuments({
        publication_status: { $ne: 'draft' },
        status: { $ne: 'close' },
        end_date: { $gte: now },
        $or: [
          { reward_model: { $ne: 'task_v2' } },
          { 'provisional_scoring.state': { $in: ['live', 'frozen'] } },
          {
            tasks: {
              $elemMatch: {
                enabled: { $ne: false },
                task_type: 'brand_purchase',
                $or: [{ points: { $gt: 0 } }, { extra_point: { $gt: 0 } }],
              },
            },
          },
        ],
      })
      .exec();
  }
}
