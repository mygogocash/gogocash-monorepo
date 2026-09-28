import {
  ConflictException,
  ForbiddenException,
  type HttpException,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type {
  GoGoPassAdmissionReason,
  GoGoPassSubscriptionStatusResponse,
} from '@gogocash/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { isValidObjectId, Model, Types, type QueryFilter } from 'mongoose';
import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import { User } from 'src/user/schemas/user.schema';
import { toMarket } from 'src/utils/market';
import {
  createGoGoPassAdmissionOptions,
  GOGOPASS_ADMISSION_OPTIONS,
  GOGOPASS_SALES_MARKET,
  resolveGoGoPassAdmission,
  type GoGoPassAdmissionOptions,
} from './gogopass-admission';
import {
  GOGOPASS_PILOT_MEMBER_CAP,
  resolveGoGoPassBenefitAnchor,
  resolveGoGoPassPeriodBenefits,
  resolveGoGoPassPilotGuardrail,
} from './gogopass-benefits';
import { revenueCatAppUserIdLookup } from './gogopass-index.contract';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import {
  goGoPassStatusEnvironment,
  revenueCatEnvironmentRecordable,
} from './gogopass-review-sandbox';
import {
  projectGoGoPassAdmission,
  projectGoGoPassMembershipStatus,
} from './gogopass-status.projection';
import {
  loadGoGoPassTrialBenefitContext,
  resolveGoGoPassTrialFeeWaiverAllowance,
} from './gogopass-trial-benefit.policy';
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

/**
 * A store `PRODUCT_CHANGE` reported by the HMAC-verified webhook: the product
 * the subscription changes from (optional) and the one it changes to. It is
 * only a hint; the change is recorded as pending only while the signed pull
 * still shows the old product in effect.
 */
export type GoGoPassProductChangeHint = {
  fromProductId?: string;
  toProductId: string;
};

export type GoGoPassSyncHint = { productChange?: GoGoPassProductChangeHint };

/**
 * Public-admission purchase attempt lock (no seat): one document per account,
 * keyed by the user's `_id`, so the always-present `_id` index makes a second
 * live attempt from another device impossible without an index migration.
 * Removed when a purchase is recorded; a started attempt stops blocking after
 * the same 72 hours the pilot waits before releasing a purchase-started seat.
 */
const GOGOPASS_PURCHASE_ATTEMPTS_COLLECTION = 'gogopass_purchase_attempts';

type PurchaseAttemptDocument = {
  _id: Types.ObjectId;
  app_user_id: string;
  purchase_started_at?: Date;
  reservation_attempt_id: string;
  reserved_until?: Date;
  status: 'purchase_started' | 'reserved';
  updated_at: Date;
};

const PENDING_PLAN_CHANGE_FIELDS = {
  provider_pending_change_at: '',
  provider_pending_product_id: '',
} as const;

const GOGOPASS_ENROLLMENT_RESERVATION_MS = 24 * 60 * 60 * 1000;
const GOGOPASS_PURCHASE_RECONCILIATION_MIN_AGE_MS = 72 * 60 * 60 * 1000;
const GOGOPASS_PURCHASE_RECONCILIATION_INTERVAL_MS = 30 * 60 * 1000;
const GOGOPASS_PURCHASE_RECONCILIATION_PRIOR_NEGATIVES = 11;
const REVENUECAT_PERIOD_CONTINUITY_TOLERANCE_MS = 5 * 60 * 1000;
/**
 * `enrollment.maxMembers` under public admission: 0 means "no member cap".
 * The field stays because shipped guards require a non-negative integer.
 */
const GOGOPASS_PUBLIC_ADMISSION_MAX_MEMBERS = 0;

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
    // Read once at boot. Without a registered provider the flags come from
    // the environment, and both default to the fail-closed pilot mode.
    @Optional()
    @Inject(GOGOPASS_ADMISSION_OPTIONS)
    private readonly admission: GoGoPassAdmissionOptions = createGoGoPassAdmissionOptions(),
  ) {}

  async getSubscriptionStatus(
    userId: string,
    now = new Date(),
  ): Promise<GoGoPassSubscriptionStatusResponse> {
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
    const { entitled } = await this.assertPurchaseReady(user, now);
    const publicAdmission = this.admission.publicAdmissionEnabled;
    if (publicAdmission && entitled) {
      // The answer a pilot member with an activated seat gets: the client
      // syncs and lands on "already active" instead of opening a store sheet.
      return { permit: { status: 'activated' as const } };
    }
    const existing = (await this.enrollmentPermitModel
      .findOne({ user_id: user._id })
      .lean()
      .exec()) as EnrollmentPermitProjection | null;
    if (existing?.status === 'activated' && !publicAdmission) {
      return { permit: this.toPermitStatus(existing) };
    }
    this.assertReservationAvailableToAttempt(existing, attemptId, now);
    if (this.reservationBelongsToAttempt(existing, attemptId, now)) {
      return { permit: this.toPermitStatus(existing) };
    }

    const reservedUntil = new Date(
      now.getTime() + GOGOPASS_ENROLLMENT_RESERVATION_MS,
    );
    if (publicAdmission) {
      // No seats under public admission, but still one live attempt per
      // account, so two devices cannot both reach a store sheet. A lapsed
      // pilot member lands here too, so the start fence still runs for them.
      return this.reservePublicPurchaseAttempt(
        user,
        attemptId,
        reservedUntil,
        now,
      );
    }
    for (let slot = 1; slot <= GOGOPASS_PILOT_MEMBER_CAP; slot += 1) {
      try {
        const permit = (await this.enrollmentPermitModel
          .findOneAndUpdate(
            {
              slot,
              $or: [
                { status: 'available' },
                { status: 'reserved', reserved_until: { $lte: now } },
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
    const { entitled } = await this.assertPurchaseReady(user, now);
    if (this.admission.publicAdmissionEnabled) {
      if (entitled) {
        // Last check before the store sheet: an entitlement recorded since
        // the reservation (another device, another store, the web) means a
        // second purchase would double-bill. Plan changes never use permits.
        throw new ConflictException({
          admissionReason: 'already_active_other_store',
          code: 'GOGOPASS_ALREADY_ACTIVE',
          message: 'This account already has an active GoGoPass membership.',
          statusCode: 409,
        });
      }
      const existing = (await this.enrollmentPermitModel
        .findOne({ user_id: user._id })
        .lean()
        .exec()) as EnrollmentPermitProjection | null;
      const ownsPilotReservation =
        existing?.status === 'reserved' &&
        this.reservationBelongsToAttempt(existing, attemptId, now);
      if (!ownsPilotReservation) {
        // Another device's live pilot-era attempt is still refused; the
        // account's public attempt lock is the fence (no seat to take).
        this.assertReservationAvailableToAttempt(existing, attemptId, now);
        return this.startPublicPurchaseAttempt(user, attemptId, now);
      }
      // A pilot-era reservation owned by this attempt is fenced as before.
    }
    const permit = (await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          app_user_id: String(user.revenuecat_app_user_id),
          reservation_attempt_id: attemptId,
          reserved_until: { $gt: now },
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

  async syncByAppUserIds(
    appUserIds: string[],
    now = new Date(),
    hint?: GoGoPassSyncHint,
  ) {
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
        disabled: { $ne: true },
        revenuecat_app_user_id: revenueCatAppUserIdLookup(appUserIds),
      })
      .select('_id revenuecat_app_user_id market')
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

    const outcomes = await Promise.allSettled(
      matchedUsers.map(async (user) => {
        const snapshot = await this.provider.getEntitlement(
          String(user.revenuecat_app_user_id),
        );
        const membership = await this.projectSnapshot(
          user,
          snapshot,
          now,
          hint,
        );
        return this.toStatus(user, membership, now);
      }),
    );
    // Every identity (a transfer names two) is reconciled before a failure is
    // reported, so one bad pull never strands the other account. The first
    // failure still fails the call: the webhook inbox records it and
    // RevenueCat retries, and projection is idempotent.
    const statuses: GoGoPassSubscriptionStatusResponse[] = [];
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw outcome.reason;
      statuses.push(outcome.value);
    }
    return statuses;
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
    this.assertProviderProductAllowed(snapshot, permit.user_id);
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
          .select('_id revenuecat_app_user_id market')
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
        '_id revenuecat_app_user_id market disabled deletion_requested_at anonymized_at',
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
    hint?: GoGoPassSyncHint,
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

    this.assertProviderProductAllowed(snapshot, user._id, existing);
    if (
      existing?.provider_observed_at &&
      new Date(existing.provider_observed_at).getTime() >
        providerObservedAt.getTime()
    ) {
      // A newer pull is already recorded. A PRODUCT_CHANGE hint is still
      // judged against it, or the deferred downgrade would be lost whenever
      // the app's own sync lands before the webhook's slower pull.
      const latest = await this.applyProductChangeHint(existing, hint, now);
      await this.syncCosmeticMembershipTier(user, latest, now);
      return latest;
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
            // An expired membership has no deferred change left to show.
            ...(this.hasPendingPlanChange(existing)
              ? { $unset: PENDING_PLAN_CHANGE_FIELDS }
              : {}),
          },
          { returnDocument: 'after', runValidators: true },
        )
        .lean()
        .exec()) as MembershipProjection | null;
      if (!membership) return this.resolveProjectionRace(user, now, hint);
      await this.syncCosmeticMembershipTier(user, membership, now);
      return membership;
    }

    const tierObjectId = new Types.ObjectId(this.options.tierId);
    const publicAdmission = this.admission.publicAdmissionEnabled;
    if (!publicAdmission) {
      const tier = await this.membershipTierModel
        .findById(tierObjectId)
        .lean()
        .exec();
      if (!tier || tier.is_active !== true) {
        throw new ServiceUnavailableException(
          'Membership tier is not configured for enrollment.',
        );
      }
    }
    // Admission is not recording. Under public admission every verified,
    // allowlisted purchase is recorded whatever the permit, tier or sales
    // switch say (they gate new sales only). Pilot mode still needs a permit
    // for a first recording, but never for an already-recorded membership:
    // switching public admission off must not strand a paying member.
    await this.activateEnrollmentPermit(
      user,
      now,
      !publicAdmission && !existing,
    );
    if (
      publicAdmission &&
      !(
        existing?.status === 'active' &&
        new Date(existing.end_date).getTime() > now.getTime()
      )
    ) {
      // A purchase is now on record: the account's attempt lock has done its
      // job, and a leftover lock must never read as a pending purchase.
      await this.purchaseAttempts().deleteOne({ _id: user._id });
    }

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
    // A plan switch inside a continuing membership (monthly to annual, a
    // renewal-time downgrade, legacy to v2) closes the old product's period at
    // the switch instead of rewriting the whole span as the new product.
    const productSwitchedAt =
      preservesAssignment &&
      existing?.provider_product_id &&
      existing.provider_product_id !== snapshot.productId
        ? purchasedAt
        : undefined;
    const periodType = snapshot.periodType;
    const pendingChange = this.resolvePendingPlanChange(
      existing,
      snapshot,
      hint,
      now,
    );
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
      // Benefit months stay anchored through a plan switch, so waiver slots
      // never reset mid-month (a Play product change can report a new
      // original purchase date).
      original_purchase_at: resolveGoGoPassBenefitAnchor({
        continuesMembership: preservesAssignment,
        existingAnchor: existing?.original_purchase_at
          ? new Date(existing.original_purchase_at)
          : null,
        providerOriginalPurchaseAt: snapshot.originalPurchaseAt,
        spanStartsAt: startsAt,
      }),
      last_verified_at: now,
      provider_entitlement_periods: this.updatedEntitlementPeriods(
        existing,
        {
          end_date: snapshot.expiresAt,
          entitlement_id: this.options.entitlementId,
          environment: snapshot.environment,
          product_id: snapshot.productId,
          start_date: startsAt,
          tier_id: tierObjectId,
        },
        productSwitchedAt,
      ),
      // trial | intro | normal; absent means the provider did not say, and a
      // stored value is then unset below rather than kept stale.
      ...(periodType ? { provider_period_type: periodType } : {}),
      ...(pendingChange.set
        ? {
            provider_pending_change_at: pendingChange.set.effectiveAt,
            provider_pending_product_id: pendingChange.set.productId,
          }
        : {}),
    };
    const unset = {
      ...(!periodType && existing?.provider_period_type !== undefined
        ? { provider_period_type: '' as const }
        : {}),
      ...(pendingChange.clear ? PENDING_PLAN_CHANGE_FIELDS : {}),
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
          periodType: periodType ?? null,
          pendingProductId: pendingChange.set?.productId ?? null,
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
            ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
          },
          { returnDocument: 'after', runValidators: true, upsert: true },
        )
        .lean()
        .exec()) as MembershipProjection;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        return this.resolveProjectionRace(user, now, hint);
      }
      throw error;
    }
    if (!membership) return this.resolveProjectionRace(user, now, hint);
    await this.syncCosmeticMembershipTier(user, membership, now);
    return membership;
  }

  private hasPendingPlanChange(
    membership: MembershipProjection | null,
  ): boolean {
    return Boolean(
      membership &&
      (membership.provider_pending_product_id !== undefined ||
        membership.provider_pending_change_at !== undefined),
    );
  }

  /**
   * The deferred plan change (brief section 6: a downgrade takes effect at
   * renewal) to store on the membership. A `PRODUCT_CHANGE` hint is recorded
   * only while the signed pull still shows the old product in effect, for an
   * allowlisted new product, at the current period end. A stored change is
   * cleared once the new product is in effect, the product changed some other
   * way, or auto-renew is off (a cancelled plan never switches).
   */
  private resolvePendingPlanChange(
    existing: MembershipProjection | null,
    snapshot: { expiresAt: Date; productId: string; willRenew?: boolean },
    hint: GoGoPassSyncHint | undefined,
    now: Date,
  ): { clear: boolean; set?: { effectiveAt: Date; productId: string } } {
    const change = hint?.productChange;
    const willRenew = snapshot.willRenew !== false;
    if (
      change &&
      change.toProductId !== snapshot.productId &&
      this.options.productIds.includes(change.toProductId) &&
      (!change.fromProductId || change.fromProductId === snapshot.productId) &&
      willRenew &&
      snapshot.expiresAt.getTime() > now.getTime()
    ) {
      return {
        clear: false,
        set: {
          effectiveAt: snapshot.expiresAt,
          productId: change.toProductId,
        },
      };
    }
    if (!this.hasPendingPlanChange(existing)) return { clear: false };
    const productChanged = Boolean(
      existing?.provider_product_id &&
      existing.provider_product_id !== snapshot.productId,
    );
    return {
      clear:
        change?.toProductId === snapshot.productId ||
        existing?.provider_pending_product_id === snapshot.productId ||
        productChanged ||
        !willRenew,
    };
  }

  private purchaseAttempts() {
    return this.membershipModel.db.collection<PurchaseAttemptDocument>(
      GOGOPASS_PURCHASE_ATTEMPTS_COLLECTION,
    );
  }

  /**
   * The account's attempt lock in the permit shape, so the pilot fence
   * helpers apply unchanged; `null` when absent or no longer live.
   */
  private async livePurchaseAttempt(
    user: BillingUser,
    now: Date,
  ): Promise<EnrollmentPermitProjection | null> {
    return this.asLivePurchaseAttempt(
      await this.purchaseAttempts().findOne({ _id: user._id }),
      now,
    );
  }

  private asLivePurchaseAttempt(
    attempt: PurchaseAttemptDocument | null,
    now: Date,
  ): EnrollmentPermitProjection | null {
    if (!attempt) return null;
    const live =
      attempt.status === 'reserved'
        ? attempt.reserved_until instanceof Date &&
          attempt.reserved_until.getTime() > now.getTime()
        : attempt.status === 'purchase_started' &&
          attempt.purchase_started_at instanceof Date &&
          attempt.purchase_started_at.getTime() >
            now.getTime() - GOGOPASS_PURCHASE_RECONCILIATION_MIN_AGE_MS;
    if (!live) return null;
    return {
      app_user_id: attempt.app_user_id,
      purchase_started_at: attempt.purchase_started_at,
      reservation_attempt_id: attempt.reservation_attempt_id,
      reserved_until: attempt.reserved_until,
      status: attempt.status,
      user_id: attempt._id,
    } as EnrollmentPermitProjection;
  }

  /** Attempt locks another attempt may take over: expired ones, or its own reservation. */
  private replaceablePurchaseAttempts(now: Date, attemptId: string) {
    return [
      { reserved_until: { $lte: now }, status: 'reserved' as const },
      {
        purchase_started_at: {
          $lte: new Date(
            now.getTime() - GOGOPASS_PURCHASE_RECONCILIATION_MIN_AGE_MS,
          ),
        },
        status: 'purchase_started' as const,
      },
      { reservation_attempt_id: attemptId, status: 'reserved' as const },
    ];
  }

  private permitConflict(): ConflictException {
    return new ConflictException({
      code: 'GOGOPASS_PERMIT_CONFLICT',
      message:
        'Another GoGoPass purchase is already in progress for this account.',
      statusCode: 409,
    });
  }

  /**
   * Public admission: reserve the account's single attempt lock. Another
   * device's live attempt is refused (409 GOGOPASS_PERMIT_CONFLICT); a lost
   * insert race lands on the `_id` index and is refused the same way.
   */
  private async reservePublicPurchaseAttempt(
    user: BillingUser,
    attemptId: string,
    reservedUntil: Date,
    now: Date,
  ) {
    const current = await this.livePurchaseAttempt(user, now);
    this.assertReservationAvailableToAttempt(current, attemptId, now);
    if (this.reservationBelongsToAttempt(current, attemptId, now)) {
      return { permit: this.toPermitStatus(current) };
    }
    let written: PurchaseAttemptDocument | null = null;
    try {
      written = await this.purchaseAttempts().findOneAndUpdate(
        {
          _id: user._id,
          $or: this.replaceablePurchaseAttempts(now, attemptId),
        },
        {
          $set: {
            app_user_id: String(user.revenuecat_app_user_id),
            reservation_attempt_id: attemptId,
            reserved_until: reservedUntil,
            status: 'reserved',
            updated_at: now,
          },
          $unset: { purchase_started_at: '' },
        },
        { returnDocument: 'after', upsert: true },
      );
    } catch (error) {
      // Another device's live lock kept the filter from matching, so the
      // upsert hit the `_id` index: re-read and refuse below.
      if ((error as { code?: number })?.code !== 11000) throw error;
    }
    const settled = written
      ? this.asLivePurchaseAttempt(written, now)
      : await this.livePurchaseAttempt(user, now);
    this.assertReservationAvailableToAttempt(settled, attemptId, now);
    if (this.reservationBelongsToAttempt(settled, attemptId, now)) {
      return { permit: this.toPermitStatus(settled) };
    }
    throw this.permitConflict();
  }

  /**
   * Public admission: move the account's attempt lock to `purchase_started`
   * just before the store sheet. It then blocks every other attempt and
   * shows as `purchase_reconciliation_pending` until the purchase is
   * recorded (or 72 hours pass), which is the cross-device double-charge
   * fence. Idempotent for the attempt that already started.
   */
  private async startPublicPurchaseAttempt(
    user: BillingUser,
    attemptId: string,
    now: Date,
  ) {
    const started = {
      permit: { attemptId, status: 'purchase_started' as const },
    };
    const current = await this.livePurchaseAttempt(user, now);
    this.assertReservationAvailableToAttempt(current, attemptId, now);
    if (
      current?.status === 'purchase_started' &&
      current.reservation_attempt_id === attemptId
    ) {
      return started;
    }
    let written: PurchaseAttemptDocument | null = null;
    try {
      written = await this.purchaseAttempts().findOneAndUpdate(
        {
          _id: user._id,
          $or: this.replaceablePurchaseAttempts(now, attemptId),
        },
        {
          $set: {
            app_user_id: String(user.revenuecat_app_user_id),
            purchase_started_at: now,
            reservation_attempt_id: attemptId,
            status: 'purchase_started',
            updated_at: now,
          },
          $unset: { reserved_until: '' },
        },
        { returnDocument: 'after', upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
    }
    const settled = written
      ? this.asLivePurchaseAttempt(written, now)
      : await this.livePurchaseAttempt(user, now);
    this.assertReservationAvailableToAttempt(settled, attemptId, now);
    if (
      settled?.status === 'purchase_started' &&
      settled.reservation_attempt_id === attemptId
    ) {
      return started;
    }
    throw this.permitConflict();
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

  /**
   * Only allowlisted products in a recordable environment are projected: the
   * accepted environment, or sandbox for an App Review account (see
   * gogopass-review-sandbox.ts). Sandbox truth never replaces a row recorded
   * in the accepted environment, even for a review account.
   */
  private assertProviderProductAllowed(
    snapshot: RevenueCatEntitlementSnapshot,
    userId: unknown,
    existing?: MembershipProjection | null,
  ): void {
    if (!('productId' in snapshot)) return;
    const acceptedEnvironment = this.options.acceptedEnvironment;
    if (
      !revenueCatEnvironmentRecordable(
        this.options,
        userId,
        snapshot.environment,
      ) ||
      !this.options.productIds.includes(snapshot.productId) ||
      (snapshot.environment !== acceptedEnvironment &&
        existing?.provider_environment === acceptedEnvironment)
    ) {
      throw new ServiceUnavailableException(
        'Membership purchase is not valid for this environment.',
      );
    }
  }

  /**
   * Options for the DISPLAY projection only (status `isActive` and the
   * double-purchase guard), so an App Review account's sandbox row reads as
   * active. Benefit checks keep `this.options`: its money benefits stay off.
   */
  private statusOptions(
    user: BillingUser,
    membership: MembershipProjection | null,
  ): RevenueCatOptions {
    const acceptedEnvironment = goGoPassStatusEnvironment(
      this.options,
      user._id,
      membership,
    );
    return acceptedEnvironment === this.options.acceptedEnvironment
      ? this.options
      : { ...this.options, acceptedEnvironment };
  }

  private providerProjectionWriteFilter(
    user: BillingUser,
    providerObservedAt: Date,
  ): QueryFilter<Membership> {
    return {
      benefits_terminated_at: { $exists: false },
      user_id: user._id,
      source: 'revenuecat',
      $or: [
        { provider_observed_at: { $exists: false } },
        { provider_observed_at: { $lte: providerObservedAt } },
      ],
    };
  }

  private async resolveProjectionRace(
    user: BillingUser,
    now: Date,
    hint?: GoGoPassSyncHint,
  ): Promise<MembershipProjection | null> {
    const found = (await this.membershipModel
      .findOne({ user_id: user._id })
      .lean()
      .exec()) as MembershipProjection | null;
    if (found && found.source !== 'revenuecat') {
      throw new ConflictException(
        'This account has a manual membership that must be reconciled before billing sync.',
      );
    }
    const latest = await this.applyProductChangeHint(found, hint, now);
    await this.syncCosmeticMembershipTier(user, latest, now);
    return latest;
  }

  /**
   * Records a PRODUCT_CHANGE hint on a membership a newer pull already wrote
   * (the hint's own pull lost the fence or the write race). The same rule as
   * {@link resolvePendingPlanChange} applies, judged against that newer row:
   * the old product still in effect with auto-renew on. The write is fenced on
   * the row as read, so a projection that moves it again decides instead.
   */
  private async applyProductChangeHint(
    latest: MembershipProjection | null,
    hint: GoGoPassSyncHint | undefined,
    now: Date,
  ): Promise<MembershipProjection | null> {
    if (
      !hint?.productChange ||
      !latest?._id ||
      latest.source !== 'revenuecat' ||
      latest.status !== 'active' ||
      latest.benefits_terminated_at ||
      !latest.provider_product_id
    ) {
      return latest;
    }
    const expiresAt = new Date(latest.end_date);
    const { set } = this.resolvePendingPlanChange(
      latest,
      {
        expiresAt,
        productId: latest.provider_product_id,
        willRenew: latest.will_renew,
      },
      hint,
      now,
    );
    if (
      !set ||
      (latest.provider_pending_product_id === set.productId &&
        new Date(latest.provider_pending_change_at ?? 0).getTime() ===
          set.effectiveAt.getTime())
    ) {
      return latest;
    }
    const updated = (await this.membershipModel
      .findOneAndUpdate(
        {
          _id: latest._id,
          benefits_terminated_at: { $exists: false },
          end_date: expiresAt,
          provider_observed_at: latest.provider_observed_at,
          provider_product_id: latest.provider_product_id,
          source: 'revenuecat',
          status: 'active',
        },
        {
          $set: {
            provider_pending_change_at: set.effectiveAt,
            provider_pending_product_id: set.productId,
          },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec()) as MembershipProjection | null;
    return updated ?? latest;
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
          disabled: { $ne: true },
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
  ): Promise<GoGoPassSubscriptionStatusResponse> {
    const publicAdmission = this.admission.publicAdmissionEnabled;
    const [committedSeats, permit, tier, questCompatible, attempt] =
      await Promise.all([
        // Seats and the Quest scan are pilot-only gates; public admission
        // skips both queries.
        publicAdmission
          ? 0
          : this.enrollmentPermitModel
              .countDocuments({
                $or: [
                  { status: 'activated' },
                  { status: 'purchase_started' },
                  { status: 'reserved', reserved_until: { $gt: now } },
                ],
              })
              .exec(),
        this.enrollmentPermitModel
          .findOne({ user_id: user._id })
          .lean()
          .exec() as Promise<EnrollmentPermitProjection | null>,
        this.membershipTierModel.findById(this.options.tierId).lean().exec(),
        publicAdmission ? true : this.questBenefitsCompatible(now),
        // The public-admission attempt lock (pilot mode never writes one).
        publicAdmission ? this.livePurchaseAttempt(user, now) : null,
      ]);
    const benefitsActive = revenueCatMembershipQualifiesForBenefitAt(
      membership as unknown as Record<string, unknown>,
      this.options,
      now,
      now,
    );
    const membershipStatus = projectGoGoPassMembershipStatus(
      membership,
      this.statusOptions(user, membership),
      now,
    );
    // The server's trial-benefit decision, from the same resolver the
    // withdraw path and the boosts use, loaded once. Benefits that are off
    // (stale verification, App Review sandbox) grant nothing. A trial the
    // policy grants nothing (2+ net refunds, ledger off, or `limited` without
    // the fingerprint key) has no boosts either, so `benefits.active` is off
    // for it and the app never says its benefits are ready.
    const trial = membershipStatus.periodType === 'trial';
    const trialContext =
      trial && benefitsActive
        ? await loadGoGoPassTrialBenefitContext(this.membershipModel.db, {
            userId: new Types.ObjectId(String(user._id)),
          })
        : undefined;
    const trialFeeWaiverAllowance = !trial
      ? undefined
      : benefitsActive
        ? resolveGoGoPassTrialFeeWaiverAllowance(trialContext)
        : 0;
    const periodBenefitsActive =
      benefitsActive &&
      (!trial ||
        resolveGoGoPassPeriodBenefits({
          periodType: 'trial',
          trial: trialContext,
        }).boostsActive);
    // The real reason a purchase cannot start, from the same chain the
    // pre-charge checks use. Legacy wire fields are derived from it in
    // projectGoGoPassAdmission, never computed separately. Being active is
    // not itself a reason here (no `already_active_other_store`): `isActive`
    // already says it, and which store manages the plan is resolved on the
    // client. The permit start endpoint refuses a second purchase instead.
    const { admissionReason, enrollmentOpen } = resolveGoGoPassAdmission(
      this.admission,
      {
        hasManualMembership: Boolean(
          membership && membership.source !== 'revenuecat',
        ),
        inSalesMarket: this.inSalesMarket(user),
        pilotEligible: this.pilotEligible(user),
        pilotSeatAvailable:
          this.permitAllowsEnrollment(permit, now) ||
          resolveGoGoPassPilotGuardrail(committedSeats).enrollmentOpen,
        purchasePending:
          permit?.status === 'purchase_started' ||
          (!membershipStatus.isActive &&
            attempt?.status === 'purchase_started'),
        purchaseScheduleOpen: isGoGoPassPurchaseScheduleOpen(
          this.options.purchaseOpensAt,
          now,
        ),
        questCompatible,
        tierActive: tier?.is_active === true,
      },
    );

    return {
      allowedProductIds: [...this.options.productIds],
      appUserId: String(user.revenuecat_app_user_id),
      enabled: true,
      entitlementId: this.options.entitlementId,
      ...membershipStatus,
      ...(trialFeeWaiverAllowance !== undefined
        ? { trialFeeWaiverAllowance }
        : {}),
      ...(this.options.purchaseOpensAt
        ? { purchaseOpensAt: this.options.purchaseOpensAt.toISOString() }
        : {}),
      ...projectGoGoPassAdmission(
        admissionReason,
        enrollmentOpen,
        publicAdmission
          ? GOGOPASS_PUBLIC_ADMISSION_MAX_MEMBERS
          : GOGOPASS_PILOT_MEMBER_CAP,
      ),
      benefits: {
        active: periodBenefitsActive,
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 2,
      },
    };
  }

  /**
   * Pre-charge admission on the same chain as the status, so a client that
   * saw "admitted" is admitted here too. Seat capacity and a pending charge
   * are not judged here: the permit fence owns them. Returns whether the
   * account already holds an active entitlement, which public admission
   * turns into "activated" (reserve) or a refusal (start).
   */
  private async assertPurchaseReady(
    user: BillingUser,
    now: Date,
  ): Promise<{ entitled: boolean }> {
    const [membership, tier, questCompatible] = await Promise.all([
      this.membershipModel
        .findOne({ user_id: user._id })
        .lean()
        .exec() as Promise<MembershipProjection | null>,
      this.membershipTierModel.findById(this.options.tierId).lean().exec(),
      this.admission.publicAdmissionEnabled
        ? true
        : this.questBenefitsCompatible(now),
    ]);
    const { admissionReason } = resolveGoGoPassAdmission(this.admission, {
      hasManualMembership: Boolean(
        membership && membership.source !== 'revenuecat',
      ),
      inSalesMarket: this.inSalesMarket(user),
      pilotEligible: this.pilotEligible(user),
      pilotSeatAvailable: true,
      purchasePending: false,
      purchaseScheduleOpen: isGoGoPassPurchaseScheduleOpen(
        this.options.purchaseOpensAt,
        now,
      ),
      questCompatible,
      tierActive: tier?.is_active === true,
    });
    if (admissionReason) throw this.admissionRefusal(admissionReason);
    return {
      entitled: projectGoGoPassMembershipStatus(
        membership,
        this.statusOptions(user, membership),
        now,
      ).isActive,
    };
  }

  /** The HTTP error for a pre-charge blocker; pilot bodies are unchanged. */
  private admissionRefusal(reason: GoGoPassAdmissionReason): HttpException {
    switch (reason) {
      case 'pilot_not_invited':
        return new ForbiddenException({
          code: 'GOGOPASS_PILOT_NOT_INVITED',
          message: 'This account is not in the GoGoPass pilot cohort.',
          statusCode: 403,
        });
      case 'manual_membership_conflict':
        return new ConflictException(
          'This account has a manual membership that must be reconciled before enrollment.',
        );
      case 'tier_unavailable':
        return new ServiceUnavailableException(
          'Membership tier is not configured for enrollment.',
        );
      case 'purchase_not_open':
        return new ServiceUnavailableException({
          code: 'GOGOPASS_PURCHASE_NOT_OPEN',
          message: 'GoGoPass enrollment is not open yet.',
          statusCode: 503,
          ...(this.options.purchaseOpensAt
            ? { purchaseOpensAt: this.options.purchaseOpensAt.toISOString() }
            : {}),
        });
      case 'quest_incompatible':
        return new ServiceUnavailableException(
          'GoGoPass enrollment is paused until Quest ranking is compatible.',
        );
      case 'not_in_region':
        return new ForbiddenException({
          admissionReason: reason,
          code: 'GOGOPASS_NOT_IN_REGION',
          message: 'GoGoPass is available only for accounts in Thailand.',
          statusCode: 403,
        });
      case 'sales_closed':
        return new ServiceUnavailableException({
          admissionReason: reason,
          code: 'GOGOPASS_SALES_CLOSED',
          message: 'GoGoPass sales are paused.',
          statusCode: 503,
        });
      default:
        return new ServiceUnavailableException(
          'GoGoPass enrollment is temporarily unavailable.',
        );
    }
  }

  private pilotEligible(user: BillingUser): boolean {
    return this.options.pilotUserIds.includes(
      String(user._id).trim().toLowerCase(),
    );
  }

  /**
   * Public admission sells to Thai-market accounts. `market` is the
   * server-derived currency lane; a row that predates the field is a TH row
   * by the storage contract in utils/market.
   */
  private inSalesMarket(user: BillingUser): boolean {
    return toMarket(user.market) === GOGOPASS_SALES_MARKET;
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
    return incompatible === 0;
  }

  /**
   * Moves this account's `purchase_started` permit to `activated` when one
   * exists. `required` makes a missing permit fatal (pilot first recording);
   * otherwise the permit is optional bookkeeping.
   */
  private async activateEnrollmentPermit(
    user: BillingUser,
    now: Date,
    required: boolean,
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
    if (!permit && required) {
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
          last_provider_inactive_at: { $lte: observationCutoff },
          provider_inactive_observations: {
            $gte: GOGOPASS_PURCHASE_RECONCILIATION_PRIOR_NEGATIVES,
          },
          purchase_started_at: { $lte: eligibleAfter },
        },
        {
          $push: {
            reconciliation_history: {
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
    if (released) return;

    await this.enrollmentPermitModel
      .findOneAndUpdate(
        {
          ...identity,
          $or: [
            { last_provider_inactive_at: { $exists: false } },
            { last_provider_inactive_at: null },
            { last_provider_inactive_at: { $lte: observationCutoff } },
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
    productSwitchedAt?: Date,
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
    return mergeRevenueCatEntitlementPeriods(periods, next, productSwitchedAt);
  }
}
