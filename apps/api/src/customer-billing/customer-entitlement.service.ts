import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomUUID } from 'node:crypto';
import mongoose, {
  isValidObjectId,
  Model,
  Types,
  type QueryFilter,
} from 'mongoose';
import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import { User } from 'src/user/schemas/user.schema';
import {
  GOGOPASS_PILOT_MEMBER_CAP,
  resolveGoGoPassPilotGuardrail,
} from './gogopass-benefits';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import type { RevenueCatEntitlementSnapshot } from './revenuecat-entitlement.mapper';
import {
  mergeRevenueCatEntitlementPeriods,
  type RevenueCatEntitlementPeriod,
} from './revenuecat-entitlement-periods';
import { revenueCatMembershipQualifiesForBenefitAt } from './revenuecat-benefit-eligibility';
import {
  GoGoPassEnrollmentPermit,
  type GoGoPassEnrollmentPermitStatus,
} from './schemas/gogopass-enrollment-permit.schema';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
  type RevenueCatEntitlementProvider,
  type RevenueCatOptions,
} from './revenuecat.types';
import { isGoGoPassPurchaseScheduleOpen } from './revenuecat.options';

type BillingUser = User & { _id?: Types.ObjectId };
type MembershipProjection = Membership & { _id?: Types.ObjectId };
type EnrollmentPermitProjection = GoGoPassEnrollmentPermit & {
  _id?: Types.ObjectId;
};

const GOGOPASS_ENROLLMENT_RESERVATION_MS = 24 * 60 * 60 * 1000;
const GOGOPASS_PURCHASE_RECONCILIATION_MIN_AGE_MS = 72 * 60 * 60 * 1000;
const GOGOPASS_PURCHASE_RECONCILIATION_INTERVAL_MS = 30 * 60 * 1000;
const GOGOPASS_PURCHASE_RECONCILIATION_PRIOR_NEGATIVES = 11;
const REVENUECAT_PERIOD_CONTINUITY_TOLERANCE_MS = 5 * 60 * 1000;

@Injectable()
export class CustomerEntitlementService {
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
    private readonly questTransactions: QuestTaskTransactionService,
    @Inject(REVENUECAT_ENTITLEMENT_PROVIDER)
    private readonly provider: RevenueCatEntitlementProvider,
    @Inject(REVENUECAT_OPTIONS)
    private readonly options: RevenueCatOptions,
    private readonly indexReadiness: GoGoPassIndexReadinessService,
  ) {}

  async getSubscriptionStatus(userId: string, now = new Date()) {
    if (!this.options.enabled) {
      const user = await this.findEligibleBillingUser(userId);
      const membership = (await this.membershipModel
        .findOne({ source: 'revenuecat', user_id: user._id })
        .lean()
        .exec()) as MembershipProjection | null;
      return {
        enabled: false,
        entitlementId: this.options.entitlementId,
        isActive: Boolean(
          membership?.status === 'active' &&
          new Date(membership.end_date).getTime() > now.getTime(),
        ),
        status: 'disabled',
        ...(membership?.provider_management_url
          ? { managementUrl: membership.provider_management_url }
          : {}),
      };
    }

    await this.indexReadiness.assertReady();

    const user = await this.ensureAppUserId(userId);
    const membership = (await this.membershipModel
      .findOne({ user_id: user._id })
      .lean()
      .exec()) as MembershipProjection | null;
    return this.toStatus(user, membership, now);
  }

  async reserveEnrollment(userId: string, attemptId: string, now = new Date()) {
    if (!this.options.enabled) {
      throw new ServiceUnavailableException(
        'GoGoPass enrollment is temporarily unavailable.',
      );
    }
    await this.indexReadiness.assertReady();
    const user = await this.ensureAppUserId(userId);
    await this.assertPurchaseReady(user, now);
    const existing = (await this.enrollmentPermitModel
      .findOne({ user_id: user._id })
      .lean()
      .exec()) as EnrollmentPermitProjection | null;
    if (existing?.status === 'activated') {
      return { permit: this.toPermitStatus(existing) };
    }
    this.assertReservationAvailableToAttempt(existing, attemptId, now);
    if (this.reservationBelongsToAttempt(existing, attemptId, now)) {
      return { permit: this.toPermitStatus(existing) };
    }

    const reservedUntil = new Date(
      now.getTime() + GOGOPASS_ENROLLMENT_RESERVATION_MS,
    );
    for (let slot = 1; slot <= GOGOPASS_PILOT_MEMBER_CAP; slot += 1) {
      try {
        const permit = (await this.enrollmentPermitModel
          .findOneAndUpdate(
            {
              slot,
              $or: [
                { status: 'available' },
                {
                  status: 'reserved',
                  reserved_until: mongoose.trusted({ $lte: now }),
                },
              ],
            },
            {
              $set: {
                app_user_id: String(user.revenuecat_app_user_id),
                reservation_attempt_id: attemptId,
                reserved_until: reservedUntil,
                status: 'reserved',
                user_id: user._id,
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
          .exec()) as EnrollmentPermitProjection | null;
        if (permit) return { permit: this.toPermitStatus(permit) };
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
        const concurrent = (await this.enrollmentPermitModel
          .findOne({ user_id: user._id })
          .lean()
          .exec()) as EnrollmentPermitProjection | null;
        if (concurrent?.status === 'activated') {
          return { permit: this.toPermitStatus(concurrent) };
        }
        this.assertReservationAvailableToAttempt(concurrent, attemptId, now);
        if (this.reservationBelongsToAttempt(concurrent, attemptId, now)) {
          return { permit: this.toPermitStatus(concurrent) };
        }
      }
    }

    throw new ConflictException({
      code: 'GOGOPASS_PILOT_FULL',
      message: 'GoGoPass pilot enrollment is full.',
      statusCode: 409,
    });
  }

  async releaseEnrollment(userId: string, attemptId: string) {
    await this.indexReadiness.assertReady();
    const user = await this.findEligibleBillingUser(userId);
    const released = await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          reservation_attempt_id: attemptId,
          status: 'reserved',
          user_id: user._id,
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
    return { released: Boolean(released) };
  }

  async startEnrollmentPurchase(
    userId: string,
    attemptId: string,
    now = new Date(),
  ) {
    if (!this.options.enabled) {
      throw new ServiceUnavailableException(
        'GoGoPass enrollment is temporarily unavailable.',
      );
    }
    await this.indexReadiness.assertReady();
    const user = await this.ensureAppUserId(userId);
    await this.assertPurchaseReady(user, now);
    const permit = (await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          app_user_id: String(user.revenuecat_app_user_id),
          reservation_attempt_id: attemptId,
          reserved_until: mongoose.trusted({ $gt: now }),
          status: 'reserved',
          user_id: user._id,
        },
        {
          $set: { purchase_started_at: now, status: 'purchase_started' },
          $unset: { reserved_until: '' },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec()) as EnrollmentPermitProjection | null;
    if (!permit) {
      throw new ConflictException({
        code: 'GOGOPASS_PERMIT_CONFLICT',
        message: 'The GoGoPass purchase permit is no longer available.',
        statusCode: 409,
      });
    }
    return { permit: this.toPermitStatus(permit) };
  }

  async sync(userId: string, now = new Date()) {
    if (!this.options.enabled) {
      return this.getSubscriptionStatus(userId, now);
    }
    await this.indexReadiness.assertReady();
    const user = await this.ensureAppUserId(userId);
    const appUserId = String(user.revenuecat_app_user_id);
    const snapshot = await this.provider.getEntitlement(appUserId);
    const membership = await this.projectSnapshot(user, snapshot, now);
    return this.toStatus(user, membership, now);
  }

  async syncByAppUserIds(appUserIds: string[], now = new Date()) {
    if (!this.options.enabled) {
      throw new ServiceUnavailableException(
        'Membership verification is temporarily unavailable.',
      );
    }
    await this.indexReadiness.assertReady();
    const users = (await this.userModel
      .find({
        anonymized_at: null,
        deletion_requested_at: null,
        disabled: mongoose.trusted({ $ne: true }),
        revenuecat_app_user_id: mongoose.trusted({ $in: appUserIds }),
      })
      .select('_id revenuecat_app_user_id')
      .lean()
      .exec()) as BillingUser[];
    const usersByAppUserId = new Map(
      users
        .filter((user) => Boolean(user.revenuecat_app_user_id))
        .map((user) => [String(user.revenuecat_app_user_id), user] as const),
    );
    const matchedUsers = appUserIds
      .map((appUserId) => usersByAppUserId.get(appUserId))
      .filter((user): user is BillingUser => Boolean(user));

    return Promise.all(
      matchedUsers.map(async (user) => {
        const snapshot = await this.provider.getEntitlement(
          String(user.revenuecat_app_user_id),
        );
        const membership = await this.projectSnapshot(user, snapshot, now);
        return this.toStatus(user, membership, now);
      }),
    );
  }

  async reconcilePurchaseStartedAppUserId(
    appUserId: string,
    now = new Date(),
  ): Promise<void> {
    if (!this.options.enabled) return;
    await this.indexReadiness.assertReady();
    const permit = (await this.enrollmentPermitModel
      .findOne({ app_user_id: appUserId, status: 'purchase_started' })
      .select('_id app_user_id user_id status')
      .lean()
      .exec()) as EnrollmentPermitProjection | null;
    if (!permit?.user_id) return;

    const snapshot = await this.provider.getEntitlement(appUserId);
    this.assertProviderProductAllowed(snapshot);
    const user = (await this.userModel
      .findById(permit.user_id)
      .select(
        '_id revenuecat_app_user_id disabled deletion_requested_at anonymized_at',
      )
      .lean()
      .exec()) as BillingUser | null;
    const exactEligibleUser = Boolean(
      user &&
      this.billingUserIsEligible(user) &&
      user.revenuecat_app_user_id === appUserId,
    );

    if (snapshot.isActive) {
      if (user && exactEligibleUser) {
        await this.projectSnapshot(user, snapshot, now);
        return;
      }
      await this.enrollmentPermitModel
        .findOneAndUpdate(
          {
            app_user_id: appUserId,
            status: 'purchase_started',
            user_id: permit.user_id,
          },
          {
            $set: { activated_at: now, status: 'activated' },
            $unset: {
              last_provider_inactive_at: '',
              last_provider_status: '',
              provider_inactive_observations: '',
              reservation_attempt_id: '',
              reserved_until: '',
            },
          },
          { returnDocument: 'after', runValidators: true },
        )
        .lean()
        .exec();
      return;
    }

    await this.reconcileInactivePurchaseStartedPermit(
      {
        _id: permit.user_id,
        revenuecat_app_user_id: appUserId,
      } as BillingUser,
      snapshot,
      now,
    );
  }

  private async ensureAppUserId(userId: string): Promise<BillingUser> {
    let user = await this.findEligibleBillingUser(userId);
    if (user.revenuecat_app_user_id) return user;

    const objectId = new Types.ObjectId(userId);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const candidate = randomUUID();
      try {
        const claimed = (await this.userModel
          .findOneAndUpdate(
            {
              _id: objectId,
              anonymized_at: null,
              deletion_requested_at: null,
              disabled: mongoose.trusted({ $ne: true }),
              $or: [
                {
                  revenuecat_app_user_id: mongoose.trusted({ $exists: false }),
                },
                { revenuecat_app_user_id: null },
                { revenuecat_app_user_id: '' },
              ],
            },
            { $set: { revenuecat_app_user_id: candidate } },
            { returnDocument: 'after', runValidators: true },
          )
          .select('_id revenuecat_app_user_id')
          .lean()
          .exec()) as BillingUser | null;
        if (claimed?.revenuecat_app_user_id) return claimed;
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
      }

      user = await this.findEligibleBillingUser(userId);
      if (user.revenuecat_app_user_id) return user;
    }
    throw new ServiceUnavailableException(
      'Membership identity could not be created.',
    );
  }

  private async findEligibleBillingUser(userId: string): Promise<BillingUser> {
    if (!isValidObjectId(userId)) {
      throw new UnauthorizedException('User not found');
    }
    const objectId = new Types.ObjectId(userId);
    const user = (await this.userModel
      .findById(objectId)
      .select(
        '_id revenuecat_app_user_id disabled deletion_requested_at anonymized_at',
      )
      .lean()
      .exec()) as BillingUser | null;
    if (!user || !this.billingUserIsEligible(user)) {
      throw new UnauthorizedException('User not found');
    }
    return user;
  }

  private billingUserIsEligible(user: BillingUser): boolean {
    return (
      user.disabled !== true &&
      !user.deletion_requested_at &&
      !user.anonymized_at
    );
  }

  private async projectSnapshot(
    user: BillingUser,
    snapshot: RevenueCatEntitlementSnapshot,
    now: Date,
  ): Promise<MembershipProjection | null> {
    const providerObservedAt = this.providerObservation(snapshot);
    const appUserId = String(user.revenuecat_app_user_id);
    const existing = (await this.membershipModel
      .findOne({ user_id: user._id })
      .lean()
      .exec()) as MembershipProjection | null;
    if (existing && existing.source !== 'revenuecat') {
      throw new ConflictException(
        'This account has a manual membership that must be reconciled before billing sync.',
      );
    }

    this.assertProviderProductAllowed(snapshot);
    if (
      existing?.provider_observed_at &&
      new Date(existing.provider_observed_at).getTime() >
        providerObservedAt.getTime()
    ) {
      await this.syncCosmeticMembershipTier(user, existing, now);
      return existing;
    }

    if (!snapshot.isActive) {
      await this.reconcileInactivePurchaseStartedPermit(user, snapshot, now);
      if (!existing) {
        await this.syncCosmeticMembershipTier(user, null, now);
        return null;
      }
      const endedAt =
        'expiresAt' in snapshot && snapshot.expiresAt instanceof Date
          ? snapshot.expiresAt
          : now;
      const membership = (await this.membershipModel
        .findOneAndUpdate(
          this.providerProjectionWriteFilter(user, providerObservedAt),
          {
            $set: {
              end_date: endedAt,
              last_verified_at: now,
              provider_entitlement_periods: this.updatedEntitlementPeriods(
                existing,
                {
                  end_date: endedAt,
                  entitlement_id:
                    existing.provider_entitlement_id ??
                    this.options.entitlementId,
                  environment:
                    existing.provider_environment ??
                    this.options.acceptedEnvironment,
                  product_id:
                    existing.provider_product_id ??
                    ('productId' in snapshot ? snapshot.productId : ''),
                  start_date: new Date(existing.start_date),
                  tier_id: new Types.ObjectId(existing.tier_id),
                },
              ),
              ...('managementUrl' in snapshot && snapshot.managementUrl
                ? { provider_management_url: snapshot.managementUrl }
                : {}),
              provider_status: snapshot.status,
              provider_observed_at: providerObservedAt,
              status: 'expired',
              will_renew: false,
            },
          },
          { returnDocument: 'after', runValidators: true },
        )
        .lean()
        .exec()) as MembershipProjection | null;
      if (!membership) return this.resolveProjectionRace(user, now);
      await this.syncCosmeticMembershipTier(user, membership, now);
      return membership;
    }

    const tierObjectId = new Types.ObjectId(this.options.tierId);
    const tier = await this.membershipTierModel
      .findById(tierObjectId)
      .lean()
      .exec();
    if (!tier || tier.is_active !== true) {
      throw new ServiceUnavailableException(
        'Membership tier is not configured for enrollment.',
      );
    }
    await this.activateEnrollmentPermit(user, now);

    const previousEnd = existing?.end_date
      ? new Date(existing.end_date)
      : undefined;
    const purchasedAt = snapshot.purchasedAt;
    const preservesAssignment = Boolean(
      existing &&
      existing.status === 'active' &&
      String(existing.tier_id) === tierObjectId.toHexString() &&
      purchasedAt instanceof Date &&
      !Number.isNaN(purchasedAt.getTime()) &&
      previousEnd instanceof Date &&
      !Number.isNaN(previousEnd.getTime()) &&
      previousEnd.getTime() >=
        purchasedAt.getTime() - REVENUECAT_PERIOD_CONTINUITY_TOLERANCE_MS,
    );
    const startsAt =
      preservesAssignment && existing?.start_date
        ? new Date(existing.start_date)
        : (purchasedAt ?? now);
    const projection = {
      source: 'revenuecat' as const,
      user_id: user._id,
      tier_id: tierObjectId,
      tier_assignment_started_at: preservesAssignment
        ? (existing?.tier_assignment_started_at ??
          existing?.start_date ??
          startsAt)
        : startsAt,
      status: 'active',
      start_date: startsAt,
      end_date: snapshot.expiresAt,
      cancelled_at: null,
      cancellation_reason: null,
      provider_app_user_id: appUserId,
      provider_entitlement_id: this.options.entitlementId,
      provider_product_id: snapshot.productId,
      provider_store: snapshot.store,
      provider_management_url: snapshot.managementUrl,
      provider_environment: snapshot.environment,
      provider_status: snapshot.status,
      provider_observed_at: providerObservedAt,
      will_renew: snapshot.willRenew,
      original_purchase_at: snapshot.originalPurchaseAt ?? startsAt,
      last_verified_at: now,
      provider_entitlement_periods: this.updatedEntitlementPeriods(existing, {
        end_date: snapshot.expiresAt,
        entitlement_id: this.options.entitlementId,
        environment: snapshot.environment,
        product_id: snapshot.productId,
        start_date: startsAt,
        tier_id: tierObjectId,
      }),
    };
    const snapshotHash = createHash('sha256')
      .update(
        JSON.stringify({
          appUserId,
          endDate: projection.end_date.toISOString(),
          environment: projection.provider_environment,
          productId: projection.provider_product_id,
          status: projection.provider_status,
          providerObservedAt: projection.provider_observed_at.toISOString(),
          willRenew: projection.will_renew ?? null,
        }),
      )
      .digest('hex');
    let membership: MembershipProjection;
    try {
      membership = (await this.membershipModel
        .findOneAndUpdate(
          this.providerProjectionWriteFilter(user, providerObservedAt),
          {
            $set: {
              ...projection,
              provider_snapshot_sha256: snapshotHash,
            },
          },
          { returnDocument: 'after', runValidators: true, upsert: true },
        )
        .lean()
        .exec()) as MembershipProjection;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        return this.resolveProjectionRace(user, now);
      }
      throw error;
    }
    if (!membership) return this.resolveProjectionRace(user, now);
    await this.syncCosmeticMembershipTier(user, membership, now);
    return membership;
  }

  private providerObservation(snapshot: RevenueCatEntitlementSnapshot): Date {
    if (
      !('providerObservedAt' in snapshot) ||
      !(snapshot.providerObservedAt instanceof Date) ||
      Number.isNaN(snapshot.providerObservedAt.getTime())
    ) {
      throw new ServiceUnavailableException(
        'Membership verification returned an invalid response.',
      );
    }
    return snapshot.providerObservedAt;
  }

  private assertProviderProductAllowed(
    snapshot: RevenueCatEntitlementSnapshot,
  ): void {
    if (
      'productId' in snapshot &&
      (snapshot.environment !== this.options.acceptedEnvironment ||
        !this.options.productIds.includes(snapshot.productId))
    ) {
      throw new ServiceUnavailableException(
        'Membership purchase is not valid for this environment.',
      );
    }
  }

  private providerProjectionWriteFilter(
    user: BillingUser,
    providerObservedAt: Date,
  ): QueryFilter<Membership> {
    return {
      benefits_terminated_at: mongoose.trusted({ $exists: false }),
      user_id: user._id,
      source: 'revenuecat',
      $or: [
        { provider_observed_at: mongoose.trusted({ $exists: false }) },
        {
          provider_observed_at: mongoose.trusted({ $lte: providerObservedAt }),
        },
      ],
    };
  }

  private async resolveProjectionRace(
    user: BillingUser,
    now: Date,
  ): Promise<MembershipProjection | null> {
    const latest = (await this.membershipModel
      .findOne({ user_id: user._id })
      .lean()
      .exec()) as MembershipProjection | null;
    if (latest && latest.source !== 'revenuecat') {
      throw new ConflictException(
        'This account has a manual membership that must be reconciled before billing sync.',
      );
    }
    await this.syncCosmeticMembershipTier(user, latest, now);
    return latest;
  }

  private async syncCosmeticMembershipTier(
    user: BillingUser,
    membership: MembershipProjection | null,
    now: Date,
  ): Promise<void> {
    const isActive = Boolean(
      membership &&
      membership.source === 'revenuecat' &&
      !membership.benefits_terminated_at &&
      membership.status === 'active' &&
      membership.provider_entitlement_id === this.options.entitlementId &&
      membership.provider_environment === this.options.acceptedEnvironment &&
      Boolean(
        membership.provider_product_id &&
        this.options.productIds.includes(membership.provider_product_id),
      ) &&
      new Date(membership.end_date).getTime() > now.getTime(),
    );
    await this.userModel
      .findOneAndUpdate(
        {
          _id: user._id,
          anonymized_at: null,
          deletion_requested_at: null,
          disabled: mongoose.trusted({ $ne: true }),
          revenuecat_app_user_id: user.revenuecat_app_user_id,
        },
        isActive
          ? { $set: { membership_tier: 'gogopass' } }
          : { $unset: { membership_tier: '' } },
      )
      .exec();
  }

  private async toStatus(
    user: BillingUser,
    membership: MembershipProjection | null,
    now: Date,
  ) {
    const [committedSeats, permit, tier, questCompatible] = await Promise.all([
      this.enrollmentPermitModel
        .countDocuments({
          $or: [
            { status: 'activated' },
            { status: 'purchase_started' },
            {
              status: 'reserved',
              reserved_until: mongoose.trusted({ $gt: now }),
            },
          ],
        })
        .exec(),
      this.enrollmentPermitModel
        .findOne({ user_id: user._id })
        .lean()
        .exec() as Promise<EnrollmentPermitProjection | null>,
      this.membershipTierModel.findById(this.options.tierId).lean().exec(),
      this.questBenefitsCompatible(now),
    ]);
    const hasManualMembership = Boolean(
      membership && membership.source !== 'revenuecat',
    );
    const purchaseScheduleOpen = isGoGoPassPurchaseScheduleOpen(
      this.options.purchaseOpensAt,
      now,
    );
    const pilotEligible = this.pilotEligible(user);
    const permitAllowsEnrollment = this.permitAllowsEnrollment(permit, now);
    const guardrail = resolveGoGoPassPilotGuardrail(committedSeats);
    const enrollmentOpen =
      pilotEligible &&
      !hasManualMembership &&
      tier?.is_active === true &&
      questCompatible &&
      purchaseScheduleOpen &&
      (permitAllowsEnrollment || guardrail.enrollmentOpen);
    const isActive = Boolean(
      membership &&
      membership.source === 'revenuecat' &&
      membership.status === 'active' &&
      membership.provider_entitlement_id === this.options.entitlementId &&
      Boolean(
        membership.provider_product_id &&
        this.options.productIds.includes(membership.provider_product_id),
      ) &&
      membership.provider_environment === this.options.acceptedEnvironment &&
      new Date(membership.end_date).getTime() > now.getTime(),
    );
    const benefitsActive = revenueCatMembershipQualifiesForBenefitAt(
      membership as unknown as Record<string, unknown>,
      this.options,
      now,
      now,
    );
    const purchaseBlockedReason =
      permit?.status === 'purchase_started'
        ? ('purchase_reconciliation_pending' as const)
        : !pilotEligible
          ? ('pilot_not_invited' as const)
          : hasManualMembership
            ? ('manual_membership_conflict' as const)
            : tier?.is_active !== true
              ? ('tier_unavailable' as const)
              : !purchaseScheduleOpen
                ? ('purchase_not_open' as const)
                : !questCompatible
                  ? ('quest_incompatible' as const)
                  : !enrollmentOpen
                    ? ('pilot_capacity_reached' as const)
                    : undefined;

    return {
      allowedProductIds: [...this.options.productIds],
      appUserId: String(user.revenuecat_app_user_id),
      enabled: true,
      entitlementId: this.options.entitlementId,
      isActive,
      status: isActive
        ? String(membership?.provider_status || 'active')
        : membership?.source === 'revenuecat'
          ? 'expired'
          : 'none',
      ...(purchaseBlockedReason ? { purchaseBlockedReason } : {}),
      ...(this.options.purchaseOpensAt
        ? { purchaseOpensAt: this.options.purchaseOpensAt.toISOString() }
        : {}),
      ...(membership?.end_date && membership.source === 'revenuecat'
        ? { currentPeriodEnd: new Date(membership.end_date).toISOString() }
        : {}),
      ...(membership?.provider_product_id
        ? { productId: membership.provider_product_id }
        : {}),
      ...(membership?.provider_store
        ? { store: membership.provider_store }
        : {}),
      ...(membership?.provider_management_url
        ? { managementUrl: membership.provider_management_url }
        : {}),
      ...(membership?.will_renew !== undefined
        ? { willRenew: membership.will_renew }
        : {}),
      ...(membership?.last_verified_at
        ? {
            lastVerifiedAt: new Date(membership.last_verified_at).toISOString(),
          }
        : {}),
      enrollment: {
        enrollmentOpen,
        maxMembers: GOGOPASS_PILOT_MEMBER_CAP,
        ...(enrollmentOpen
          ? {}
          : { reason: 'pilot_capacity_reached' as const }),
      },
      benefits: {
        active: benefitsActive,
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 2,
      },
    };
  }

  private async assertPurchaseReady(
    user: BillingUser,
    now: Date,
  ): Promise<void> {
    if (!this.pilotEligible(user)) {
      throw new ForbiddenException({
        code: 'GOGOPASS_PILOT_NOT_INVITED',
        message: 'This account is not in the GoGoPass pilot cohort.',
        statusCode: 403,
      });
    }
    const [membership, tier, questCompatible] = await Promise.all([
      this.membershipModel.findOne({ user_id: user._id }).lean().exec(),
      this.membershipTierModel.findById(this.options.tierId).lean().exec(),
      this.questBenefitsCompatible(now),
    ]);
    if (membership && membership.source !== 'revenuecat') {
      throw new ConflictException(
        'This account has a manual membership that must be reconciled before enrollment.',
      );
    }
    if (!tier || tier.is_active !== true) {
      throw new ServiceUnavailableException(
        'Membership tier is not configured for enrollment.',
      );
    }
    if (!isGoGoPassPurchaseScheduleOpen(this.options.purchaseOpensAt, now)) {
      throw new ServiceUnavailableException({
        code: 'GOGOPASS_PURCHASE_NOT_OPEN',
        message: 'GoGoPass enrollment is not open yet.',
        statusCode: 503,
        ...(this.options.purchaseOpensAt
          ? { purchaseOpensAt: this.options.purchaseOpensAt.toISOString() }
          : {}),
      });
    }
    if (!questCompatible) {
      throw new ServiceUnavailableException(
        'GoGoPass enrollment is paused until Quest ranking is compatible.',
      );
    }
  }

  private pilotEligible(user: BillingUser): boolean {
    return this.options.pilotUserIds.includes(
      String(user._id).trim().toLowerCase(),
    );
  }

  private async questBenefitsCompatible(now: Date): Promise<boolean> {
    if (!this.questTransactions.enabled) return false;
    try {
      if (!(await this.questTransactions.durableJournalRequired())) {
        return false;
      }
    } catch {
      return false;
    }
    const incompatible = await this.questModel
      .countDocuments({
        publication_status: mongoose.trusted({ $ne: 'draft' }),
        status: mongoose.trusted({ $ne: 'close' }),
        end_date: mongoose.trusted({ $gte: now }),
        $or: [
          { reward_model: mongoose.trusted({ $ne: 'task_v2' }) },
          {
            'provisional_scoring.state': mongoose.trusted({
              $in: ['live', 'frozen'],
            }),
          },
          {
            tasks: mongoose.trusted({
              $elemMatch: {
                enabled: { $ne: false },
                task_type: 'brand_purchase',
                $or: [{ points: { $gt: 0 } }, { extra_point: { $gt: 0 } }],
              },
            }),
          },
        ],
      })
      .exec();
    return incompatible === 0;
  }

  private async activateEnrollmentPermit(
    user: BillingUser,
    now: Date,
  ): Promise<void> {
    const identity = {
      app_user_id: String(user.revenuecat_app_user_id),
      user_id: user._id,
    };
    const activated = await this.enrollmentPermitModel
      .findOne({ ...identity, status: 'activated' })
      .lean()
      .exec();
    if (activated) return;

    const permit = await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          ...identity,
          status: 'purchase_started',
        },
        {
          $set: { activated_at: now, status: 'activated' },
          $unset: {
            last_provider_inactive_at: '',
            last_provider_status: '',
            provider_inactive_observations: '',
            reservation_attempt_id: '',
            reserved_until: '',
          },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
    if (!permit) {
      throw new ConflictException(
        'A valid GoGoPass pilot enrollment permit is required.',
      );
    }
  }

  private permitAllowsEnrollment(
    permit: EnrollmentPermitProjection | null,
    now: Date,
  ): boolean {
    if (!permit) return false;
    if (permit.status === 'activated') return true;
    if (permit.status === 'purchase_started') return true;
    return (
      permit.status === 'reserved' &&
      permit.reserved_until instanceof Date &&
      permit.reserved_until.getTime() > now.getTime()
    );
  }

  private async reconcileInactivePurchaseStartedPermit(
    user: BillingUser,
    snapshot: RevenueCatEntitlementSnapshot,
    now: Date,
  ): Promise<void> {
    const identity = {
      app_user_id: String(user.revenuecat_app_user_id),
      status: 'purchase_started' as const,
      user_id: user._id,
    };
    const observationCutoff = new Date(
      now.getTime() - GOGOPASS_PURCHASE_RECONCILIATION_INTERVAL_MS,
    );
    const eligibleAfter = new Date(
      now.getTime() - GOGOPASS_PURCHASE_RECONCILIATION_MIN_AGE_MS,
    );
    const released = await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          ...identity,
          last_provider_inactive_at: mongoose.trusted({
            $lte: observationCutoff,
          }),
          provider_inactive_observations: mongoose.trusted({
            $gte: GOGOPASS_PURCHASE_RECONCILIATION_PRIOR_NEGATIVES,
          }),
          purchase_started_at: mongoose.trusted({ $lte: eligibleAfter }),
        },
        {
          $push: {
            reconciliation_history: mongoose.trusted({
              $each: [
                {
                  action: 'released_after_provider_inactive',
                  at: now,
                  eligible_after: eligibleAfter,
                  inactive_observations:
                    GOGOPASS_PURCHASE_RECONCILIATION_PRIOR_NEGATIVES + 1,
                  provider_status: snapshot.status,
                },
              ],
              $slice: -20,
            }),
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
    if (released) return;

    await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          ...identity,
          $or: [
            { last_provider_inactive_at: mongoose.trusted({ $exists: false }) },
            { last_provider_inactive_at: null },
            {
              last_provider_inactive_at: mongoose.trusted({
                $lte: observationCutoff,
              }),
            },
          ],
        },
        {
          $inc: { provider_inactive_observations: 1 },
          $set: {
            last_provider_inactive_at: now,
            last_provider_status: snapshot.status,
          },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
  }

  private assertReservationAvailableToAttempt(
    permit: EnrollmentPermitProjection | null,
    attemptId: string,
    now: Date,
  ): void {
    if (
      this.permitAllowsEnrollment(permit, now) &&
      (permit?.status === 'reserved' ||
        permit?.status === 'purchase_started') &&
      permit.reservation_attempt_id !== attemptId
    ) {
      throw new ConflictException({
        code: 'GOGOPASS_PERMIT_CONFLICT',
        message:
          'Another GoGoPass purchase is already in progress for this account.',
        statusCode: 409,
      });
    }
  }

  private reservationBelongsToAttempt(
    permit: EnrollmentPermitProjection | null,
    attemptId: string,
    now: Date,
  ): permit is EnrollmentPermitProjection {
    return Boolean(
      permit &&
      permit.reservation_attempt_id === attemptId &&
      (permit.status === 'purchase_started' ||
        (permit.status === 'reserved' &&
          permit.reserved_until instanceof Date &&
          permit.reserved_until.getTime() > now.getTime())),
    );
  }

  private toPermitStatus(permit: EnrollmentPermitProjection): {
    attemptId?: string;
    expiresAt?: string;
    status: GoGoPassEnrollmentPermitStatus;
  } {
    return {
      status: permit.status,
      ...((permit.status === 'reserved' ||
        permit.status === 'purchase_started') &&
      permit.reservation_attempt_id
        ? { attemptId: permit.reservation_attempt_id }
        : {}),
      ...(permit.status === 'reserved' && permit.reserved_until
        ? { expiresAt: new Date(permit.reserved_until).toISOString() }
        : {}),
    };
  }

  private updatedEntitlementPeriods(
    existing: MembershipProjection | null,
    next: RevenueCatEntitlementPeriod,
  ): RevenueCatEntitlementPeriod[] {
    if (!next.product_id) {
      return (existing?.provider_entitlement_periods ?? []).map((period) => ({
        ...period,
        end_date: new Date(period.end_date),
        start_date: new Date(period.start_date),
        tier_id: new Types.ObjectId(period.tier_id),
      }));
    }
    const periods = (existing?.provider_entitlement_periods ?? []).map(
      (period) => ({
        ...period,
        end_date: new Date(period.end_date),
        start_date: new Date(period.start_date),
        tier_id: new Types.ObjectId(period.tier_id),
      }),
    );
    if (
      periods.length === 0 &&
      existing?.source === 'revenuecat' &&
      existing.provider_entitlement_id &&
      existing.provider_environment &&
      existing.provider_product_id
    ) {
      periods.push({
        end_date: new Date(existing.end_date),
        entitlement_id: existing.provider_entitlement_id,
        environment: existing.provider_environment,
        product_id: existing.provider_product_id,
        start_date: new Date(existing.start_date),
        tier_id: new Types.ObjectId(existing.tier_id),
      });
    }
    return mergeRevenueCatEntitlementPeriods(periods, next);
  }
}
