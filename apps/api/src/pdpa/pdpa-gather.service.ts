import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { AffiliateMintReservation } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Point } from 'src/point/schemas/point.schema';
import { SocialReward } from 'src/point/schemas/social-reward.schema';
import { GototrackUserSettings } from 'src/gototrack/schemas/gototrack-user-settings.schema';
import {
  GototrackActivationEvent,
  MANUAL_OFFER_ACTIVATION_SOURCE,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { User } from 'src/user/schemas/user.schema';
import {
  MyCashbackLinkableUser,
  resolveLinkedMyCashbackIds,
} from 'src/user/mycashback-link';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { toPdpaWithdraw } from 'src/withdraw/member-withdraw';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { TermsAcceptance } from 'src/legal-documents/schemas/terms-acceptance.schema';
import { TermsDecision } from 'src/legal-documents/schemas/terms-decision.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { SpendWallet } from 'src/spend/schemas/spend-wallet.schema';
import { SpendCategory } from 'src/spend/schemas/spend-category.schema';
import { SpendTx } from 'src/spend/schemas/spend-tx.schema';
import { CommerceOrder } from 'src/catalog/schemas/order.schema';
import { SupportInboxService } from 'src/support-inbox/support-inbox.service';
import { PlayIntegrityMemberDataService } from 'src/play-integrity/play-integrity-member-data.service';
import { SavedItemsMemberDataService } from 'src/saved/saved-items-member-data.service';
import { DailyCheckinMemberDataService } from 'src/daily-checkin/daily-checkin-member-data.service';
import { CampaignInboxMemberDataService } from 'src/notification-campaign/campaign-inbox-member-data.service';
import { TrackingTapMemberDataService } from 'src/tracking-tap/tracking-tap-member-data.service';
import { GoGoPassBillingMemberDataService } from 'src/customer-billing/gogopass-billing-member-data.service';
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import { normalizeUserLocale } from '@gogocash/contracts';

/** Explicit allowlist — never dump the full User document (lock seq, etc.). */
const PROFILE_EXPORT_FIELDS = [
  'email',
  'username',
  'mobile',
  'address',
  'birthdate',
  'gender',
  'country',
  // Retained in the export on purpose although collection was withdrawn and the
  // fields are gone from `UserSchema`. The gather reads the raw document through
  // `.lean()`, so any value stored before the withdrawal still surfaces here —
  // and a member's right of access (PDPA s.30) covers data we hold, including
  // data we have stopped using. Remove these two once
  // `purge-identity-document-fields.ts` is confirmed run in every environment.
  'id_card',
  'passport',
  'legal_address',
  'state',
  'city',
  'zip',
  'email_mcb',
  'avatar_url',
  'id_firebase',
  'id_twitter',
  'id_telegram',
  'id_line',
  'id_crossmint',
  'consent',
  'wallet_frozen',
  'wallet_frozen_at',
  'credit_score',
  'credit_tier',
  'privilege',
  'referral_code',
  'referred_by',
  'revenuecat_app_user_id',
  'provider',
  'email_verified',
  // #5724 slice 3.2: the undeliverable mark is the member's data. Its address
  // fingerprint (`email_undeliverable_fingerprint`) is a hash and stays out.
  'email_undeliverable_at',
  'email_undeliverable_reason',
  'email_undeliverable_cleared_at',
  'createdAt',
  'updatedAt',
] as const;

/** Explicit reservation allowlist: never export hashes, lease fences, or tokens. */
const AFFILIATE_MINT_RESERVATION_EXPORT_FIELDS = [
  'source',
  'offer_id',
  'merchant_id',
  'destination_url',
  'status',
  'tracked_deeplink',
  'provider_started_at',
  'provider_rejected_at',
  'provider_status_code',
  'provider_succeeded_at',
  'committed_at',
  'pre_mint_failed_at',
  'created_at',
  'updated_at',
] as const;

/** Manual activation allowlist: excludes provider-internal identity fields. */
const MANUAL_ACTIVATION_EXPORT_FIELDS = [
  'offer_id',
  'merchant_id',
  'source',
  'deeplink',
  'expires_at',
  'createdAt',
  'updatedAt',
] as const;

export type PdpaDataBundle = {
  profile: Record<string, unknown>;
  myCashbacks: Record<string, unknown>[];
  withdrawMethods: Record<string, unknown>[];
  withdrawals: Record<string, unknown>[];
  favoriteOffers: Record<string, unknown>[];
  missionOrders: Record<string, unknown>[];
  points: Record<string, unknown>[];
  socialRewards: Record<string, unknown>[];
  deeplinks: Record<string, unknown>[];
  affiliateMintReservations: Record<string, unknown>[];
  manualOfferActivations: Record<string, unknown>[];
  gototrackSettings: Record<string, unknown> | null;
  goGoPassEnrollment: Record<string, unknown> | null;
  goGoPassMembership: Record<string, unknown> | null;
  termsAcceptances: Record<string, unknown>[];
  termsDecisions: Record<string, unknown>[];
  spendWallets: Record<string, unknown>[];
  spendCategories: Record<string, unknown>[];
  spendTxs: Record<string, unknown>[];
  supportThreads: Record<string, unknown>[];
  supportMessages: Record<string, unknown>[];
  commerceOrders: Record<string, unknown>[];
  /** Nonces minted for money actions (never the nonce or its hash). */
  playIntegrityChallenges: Record<string, unknown>[];
  /** Device-check outcomes on money actions: labels and reasons only. */
  playIntegrityVerdicts: Record<string, unknown>[];
  /** Saved shops and saved products: kind, ref and when saved. */
  savedItems: Record<string, unknown>[];
  /** Daily Rewards check-ins: day, streak and points granted. */
  dailyCheckins: Record<string, unknown>[];
  /** In-app "GoGoCash updates" received: campaign id, category, title, when. */
  campaignUpdates: Record<string, unknown>[];
  /** How far the member read that feed, or null when never opened. */
  campaignUpdatesReadState: Record<string, unknown> | null;
  /** Shop Now taps (#2873): when, which shop and partner, and why one failed. */
  trackingTaps: Record<string, unknown>[];
  /** GoGoPass billing events (#4069): what was charged or refunded, when. */
  goGoPassBilling: Record<string, unknown>[];
  /** Sign-ins (#3478): when, how, the IP, the User-Agent, any app build. */
  signIns: Record<string, unknown>[];
};

@Injectable()
export class PdpaGatherService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(FavoriteOffer.name)
    private readonly favoriteOfferModel: Model<FavoriteOffer>,
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel: Model<MissionOrder>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(SocialReward.name)
    private readonly socialRewardModel: Model<SocialReward>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(AffiliateMintReservation.name)
    private readonly affiliateMintReservationModel: Model<AffiliateMintReservation>,
    @InjectModel(GototrackActivationEvent.name)
    private readonly gototrackActivationEventModel: Model<GototrackActivationEvent>,
    @InjectModel(GototrackUserSettings.name)
    private readonly gototrackSettingsModel: Model<GototrackUserSettings>,
    @InjectModel(TermsAcceptance.name)
    private readonly termsAcceptanceModel: Model<TermsAcceptance>,
    @InjectModel(TermsDecision.name)
    private readonly termsDecisionModel: Model<TermsDecision>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassEnrollmentPermit.name)
    private readonly enrollmentPermitModel: Model<GoGoPassEnrollmentPermit>,
    @InjectModel(SpendWallet.name)
    private readonly spendWalletModel: Model<SpendWallet>,
    @InjectModel(SpendCategory.name)
    private readonly spendCategoryModel: Model<SpendCategory>,
    @InjectModel(SpendTx.name)
    private readonly spendTxModel: Model<SpendTx>,
    @InjectModel(CommerceOrder.name)
    private readonly commerceOrderModel: Model<CommerceOrder>,
    @Optional() private readonly supportInbox?: SupportInboxService,
    @Optional()
    private readonly playIntegrityData?: PlayIntegrityMemberDataService,
    @Optional()
    private readonly savedItemsData?: SavedItemsMemberDataService,
    @Optional()
    private readonly campaignInboxData?: CampaignInboxMemberDataService,
    @Optional()
    private readonly dailyCheckinData?: DailyCheckinMemberDataService,
    @Optional()
    private readonly trackingTapData?: TrackingTapMemberDataService,
    @Optional()
    private readonly goGoPassBillingData?: GoGoPassBillingMemberDataService,
    @Optional()
    private readonly memberSignIns?: MemberSignInService,
  ) {}

  async gatherForUser(userId: string): Promise<PdpaDataBundle> {
    // Read the WHOLE user document on purpose. `pickProfile` narrows what is
    // exported, but `findMyCashbacks` authorises the MyCashback section from
    // `mycashback_linked_ids` (#832), so that field must be present here. Do not
    // add a projection: an omitted `mycashback_linked_ids` resolves to zero
    // linked accounts and would silently strip a linked user's own MyCashback
    // rows out of their PDPA export. If a projection ever becomes necessary,
    // `mycashback_linked_ids` has to be listed in it explicitly.
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(userId) })
      .lean();
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const oid = new Types.ObjectId(userId);
    const profile = this.pickProfile(
      user as unknown as Record<string, unknown>,
    );

    const [
      myCashbacks,
      withdrawMethods,
      withdrawals,
      favoriteOffers,
      missionOrders,
      points,
      socialRewards,
      deeplinks,
      affiliateMintReservations,
      manualOfferActivations,
      gototrackSettings,
      termsAcceptances,
      termsDecisions,
      goGoPassMembership,
      goGoPassEnrollment,
      spendWallets,
      spendCategories,
      spendTxs,
      commerceOrders,
      supportBundle,
      playIntegrityBundle,
      savedItemsBundle,
      campaignInboxBundle,
      dailyCheckinBundle,
      trackingTapBundle,
      goGoPassBillingBundle,
      signInsBundle,
    ] = await Promise.all([
      this.findMyCashbacks(user as unknown as MyCashbackLinkableUser),
      this.withdrawMethodModel.find({ user_id: oid }).lean(),
      this.withdrawModel.find({ user_id: oid }).lean(),
      this.favoriteOfferModel.find({ user_id: oid }).lean(),
      this.missionOrderModel.find({ user_id: oid }).lean(),
      this.pointModel.find({ user_id: oid }).lean(),
      this.socialRewardModel.find({ user_id: oid }).lean(),
      this.deeplinkModel.find({ user_id: oid }).lean(),
      this.affiliateMintReservationModel.find({ user_id: oid }).lean(),
      this.gototrackActivationEventModel
        .find({
          user_id: userId,
          source: MANUAL_OFFER_ACTIVATION_SOURCE,
        })
        .lean(),
      this.gototrackSettingsModel.findOne({ user_id: userId }).lean(),
      this.termsAcceptanceModel.find({ user_id: oid }).lean(),
      this.termsDecisionModel.find({ user_id: oid }).lean(),
      this.membershipModel.findOne({ user_id: oid }).lean(),
      this.enrollmentPermitModel.findOne({ user_id: oid }).lean(),
      this.spendWalletModel.find({ user_id: oid }).lean(),
      this.spendCategoryModel.find({ user_id: oid }).lean(),
      this.spendTxModel.find({ user_id: oid }).lean(),
      // `CommerceOrder.user_id` is a plain string, not an ObjectId — querying it
      // with `oid` matches nothing and yields an empty section that reads as
      // "this member has no orders".
      this.commerceOrderModel.find({ user_id: userId }).lean(),
      this.supportInbox?.gatherForUser(userId) ??
        Promise.resolve({ supportThreads: [], supportMessages: [] }),
      this.playIntegrityData?.gatherForUser(userId) ??
        Promise.resolve({
          playIntegrityChallenges: [],
          playIntegrityVerdicts: [],
        }),
      this.savedItemsData?.gatherForUser(userId) ??
        Promise.resolve({ savedItems: [] }),
      // Titles in the member's own locale, like the feed they read.
      this.campaignInboxData?.gatherForUser(
        userId,
        normalizeUserLocale(
          typeof (user as { locale?: unknown }).locale === 'string'
            ? (user as { locale: string }).locale
            : undefined,
        ),
      ) ??
        Promise.resolve({
          campaignUpdates: [],
          campaignUpdatesReadState: null,
        }),
      this.dailyCheckinData?.gatherForUser(userId) ??
        Promise.resolve({ dailyCheckins: [] }),
      this.trackingTapData?.gatherForUser(userId) ??
        Promise.resolve({ trackingTaps: [] }),
      this.goGoPassBillingData?.gatherForUser(userId) ??
        Promise.resolve({ goGoPassBilling: [] }),
      this.memberSignIns?.gatherForUser(userId) ??
        Promise.resolve({ signIns: [] }),
    ]);

    return {
      profile,
      myCashbacks: myCashbacks.map((row) => this.stripMyCashbackSecrets(row)),
      withdrawMethods: withdrawMethods as unknown as Record<string, unknown>[],
      // The PDPA export's superset (founder decision 2026-10-25, revised the same
      // day): the member's own payout facts and former bank details. Staff ids,
      // staff notes, the operator's rejection and return reasons, fraud flags and
      // signing internals never reach it, like commerce `admin_note` below.
      withdrawals: withdrawals.map(
        (row) => toPdpaWithdraw(row) as Record<string, unknown>,
      ),
      favoriteOffers: favoriteOffers as unknown as Record<string, unknown>[],
      missionOrders: missionOrders.map((row) =>
        this.pickMissionOrder(row as unknown as Record<string, unknown>),
      ),
      points: points as unknown as Record<string, unknown>[],
      socialRewards: socialRewards as unknown as Record<string, unknown>[],
      deeplinks: deeplinks as unknown as Record<string, unknown>[],
      affiliateMintReservations: affiliateMintReservations.map((row) =>
        this.pickAffiliateMintReservation(
          row as unknown as Record<string, unknown>,
        ),
      ),
      manualOfferActivations: manualOfferActivations.map((row) =>
        this.pickManualOfferActivation(
          row as unknown as Record<string, unknown>,
        ),
      ),
      gototrackSettings:
        (gototrackSettings as unknown as Record<string, unknown>) ?? null,
      goGoPassEnrollment: goGoPassEnrollment
        ? this.pickGoGoPassEnrollment(
            goGoPassEnrollment as unknown as Record<string, unknown>,
          )
        : null,
      goGoPassMembership: goGoPassMembership
        ? this.pickGoGoPassMembership(
            goGoPassMembership as unknown as Record<string, unknown>,
          )
        : null,
      termsAcceptances: termsAcceptances.map((row) =>
        this.pickTermsAcceptance(row as unknown as Record<string, unknown>),
      ),
      spendWallets: spendWallets as unknown as Record<string, unknown>[],
      spendCategories: spendCategories as unknown as Record<string, unknown>[],
      spendTxs: spendTxs as unknown as Record<string, unknown>[],
      termsDecisions: termsDecisions.map((row) =>
        this.pickTermsDecision(row as unknown as Record<string, unknown>),
      ),
      supportThreads: supportBundle.supportThreads,
      supportMessages: supportBundle.supportMessages,
      commerceOrders: commerceOrders.map((row) =>
        this.pickCommerceOrder(row as unknown as Record<string, unknown>),
      ),
      // Already allowlisted by the owning module.
      playIntegrityChallenges: playIntegrityBundle.playIntegrityChallenges,
      playIntegrityVerdicts: playIntegrityBundle.playIntegrityVerdicts,
      // Already allowlisted by the owning module: kind, ref and savedAt.
      savedItems: savedItemsBundle.savedItems,
      // Already allowlisted by the owning module: no ledger key or cycle id.
      dailyCheckins: dailyCheckinBundle.dailyCheckins,
      campaignUpdates: campaignInboxBundle.campaignUpdates,
      campaignUpdatesReadState: campaignInboxBundle.campaignUpdatesReadState,
      // Already allowlisted by the owning module: no row id or member id.
      trackingTaps: trackingTapBundle.trackingTaps,
      // Allowlisted by the owning module, which also applies the member read
      // rules: nothing for an erased account, no row linked to another member.
      goGoPassBilling: goGoPassBillingBundle.goGoPassBilling,
      // Allowlisted by the owning module: no row id, member id or expiry.
      signIns: signInsBundle.signIns,
    };
  }

  /**
   * Catalog purchase. Allowlisted like every other section, so a column added to
   * `commerce_orders` later cannot leak into a member's export by default.
   *
   * Excluded on purpose: `checkout_session_id` is a payment-provider handle that
   * identifies our integration rather than the member, and `admin_note` is staff
   * commentary *about* the customer — disclosable on request through a rights
   * process where it can be reviewed, not shipped automatically in a self-serve
   * bundle.
   *
   * `shipping_address` is included and deliberately passed through as-is: the
   * schema types it as a free-form `Record<string, unknown>`, so there are no
   * known keys to allowlist, and it is the member's own delivery address.
   */
  private pickCommerceOrder(
    order: Record<string, unknown>,
  ): Record<string, unknown> {
    const items = Array.isArray(order.items) ? order.items : [];
    return definedRecord({
      orderNumber: order.order_number,
      status: order.status,
      paymentStatus: order.payment_status,
      paymentProvider: order.payment_provider,
      currency: order.currency,
      subtotalAmount: order.subtotal_amount,
      totalAmount: order.total_amount,
      shippingAddress: order.shipping_address,
      paidAt: order.paid_at,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      items: items
        .filter(
          (item): item is Record<string, unknown> =>
            item !== null && typeof item === 'object' && !Array.isArray(item),
        )
        .map((item) =>
          definedRecord({
            title: item.title,
            variantSku: item.variant_sku,
            quantity: item.quantity,
            unitAmount: item.unit_amount,
            currency: item.currency,
            imageUrl: item.image_url,
          }),
        ),
    });
  }

  private pickGoGoPassEnrollment(
    permit: Record<string, unknown>,
  ): Record<string, unknown> {
    return definedRecord({
      activatedAt: permit.activated_at,
      purchaseStartedAt: permit.purchase_started_at,
      reservedUntil: permit.reserved_until,
      status: permit.status,
    });
  }

  private pickGoGoPassMembership(
    membership: Record<string, unknown>,
  ): Record<string, unknown> {
    const provider = definedRecord({
      appUserId: membership.provider_app_user_id,
      entitlementId: membership.provider_entitlement_id,
      environment: membership.provider_environment,
      managementUrl: membership.provider_management_url,
      productId: membership.provider_product_id,
      status: membership.provider_status,
      store: membership.provider_store,
    });
    const periods = Array.isArray(membership.provider_entitlement_periods)
      ? membership.provider_entitlement_periods.map((value) => {
          const period = value as Record<string, unknown>;
          return definedRecord({
            endDate: period.end_date,
            entitlementId: period.entitlement_id,
            environment: period.environment,
            productId: period.product_id,
            startDate: period.start_date,
          });
        })
      : [];

    return definedRecord({
      endDate: membership.end_date,
      entitlementPeriods: periods,
      lastVerifiedAt: membership.last_verified_at,
      originalPurchaseAt: membership.original_purchase_at,
      ...(Object.keys(provider).length > 0 ? { provider } : {}),
      source: membership.source,
      startDate: membership.start_date,
      status: membership.status,
      willRenew: membership.will_renew,
    });
  }

  private pickTermsAcceptance(
    acceptance: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      version: acceptance.version,
      contentSha256: acceptance.content_sha256,
      acceptedAt: acceptance.accepted_at,
      source: acceptance.source,
    };
  }

  private pickTermsDecision(
    decision: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      version: decision.version,
      contentSha256: decision.content_sha256,
      decision: decision.decision,
      decidedAt: decision.decided_at,
      source: decision.source,
    };
  }

  private pickProfile(user: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of PROFILE_EXPORT_FIELDS) {
      if (user[key] !== undefined) {
        out[key] = user[key];
      }
    }
    return out;
  }

  private pickAffiliateMintReservation(
    reservation: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of AFFILIATE_MINT_RESERVATION_EXPORT_FIELDS) {
      if (reservation[key] !== undefined) out[key] = reservation[key];
    }
    return out;
  }

  private pickManualOfferActivation(
    activation: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {
      id: String(activation._id ?? ''),
    };
    for (const key of MANUAL_ACTIVATION_EXPORT_FIELDS) {
      if (activation[key] !== undefined) out[key] = activation[key];
    }
    return out;
  }

  private pickMissionOrder(
    order: Record<string, any>,
  ): Record<string, unknown> {
    const offer = order.offer_snapshot ?? {};
    const notes = Array.isArray(order.notes) ? order.notes : [];
    const asIso = (value: unknown): string | null => {
      if (!value) return null;
      const date = value instanceof Date ? value : new Date(String(value));
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    };

    return {
      id: String(order._id ?? ''),
      offerId: String(order.offer_id ?? ''),
      merchantName: String(offer.name ?? ''),
      offerSource: String(offer.source ?? ''),
      providerOfferId: Number.isFinite(Number(offer.provider_offer_id))
        ? Number(offer.provider_offer_id)
        : null,
      orderId: String(order.order_id ?? order.orderId ?? ''),
      orderAmount: Number(order.order_amount ?? order.amount ?? 0),
      currency: String(order.currency ?? 'THB'),
      purchaseDate: asIso(order.purchase_date ?? order.purchaseDate),
      remarks: String(order.remarks ?? order.note ?? ''),
      evidenceRefs: Array.isArray(order.evidence_refs ?? order.attachments)
        ? (order.evidence_refs ?? order.attachments).map(String)
        : [],
      status: order.status === 'investigating' ? 'under_review' : order.status,
      submittedDate: asIso(order.createdAt ?? order.created_at),
      resolvedAt: asIso(order.resolved_at),
      resolutionNote: order.resolution_note
        ? String(order.resolution_note)
        : null,
      rejectionReason: order.rejection_reason
        ? String(order.rejection_reason)
        : null,
      notes: notes.map((note: Record<string, unknown>) => ({
        adminName: String(note.admin_name ?? ''),
        note: String(note.text ?? ''),
        timestamp: asIso(note.created_at ?? note.createdAt),
      })),
      schemaVersion: Number(order.schema_version ?? 1),
    };
  }

  /**
   * The MyCashback accounts whose rows belong in THIS user's export (#832).
   *
   * Resolved exclusively from the explicit persisted link
   * (`User.mycashback_linked_ids`), never from a contact-detail match. The
   * previous implementation `$or`-ed the user's `email`, their `email_mcb` and
   * both Thai formats of their `mobile` against `usermycashbacks`. `email_mcb`
   * is a SELF-EDITABLE profile field, so any customer could `PUT /user/profile`
   * with a stranger's address and have their next PDPA export return that
   * stranger's MyCashback rows — a disclosure surface spanning all 1,410,613
   * production MyCashback accounts, requiring nothing but one profile write.
   * `mobile` was no safer as a join key: Thai numbers are recycled, which is the
   * whole reason money stopped settling against matches in #810 (see
   * `src/user/mycashback-link.ts` for the production numbers).
   *
   * Fails CLOSED, exactly like the balance and withdraw paths: a user with no
   * link exports ZERO MyCashback rows rather than somebody else's. That is the
   * correct PDPA answer too — an unlinked user has no MyCashback personal data
   * of their own in this system, so there is none to disclose to them.
   *
   * Do not reintroduce a matcher here.
   */
  private async findMyCashbacks(
    user: MyCashbackLinkableUser,
  ): Promise<Record<string, unknown>[]> {
    const linkedIds = resolveLinkedMyCashbackIds(user);
    if (linkedIds.length === 0) {
      return [];
    }
    return (await this.myCashbackModel
      .find({ _id: mongoose.trusted({ $in: linkedIds }) })
      .lean()) as unknown as Record<string, unknown>[];
  }

  private stripMyCashbackSecrets(
    row: Record<string, unknown>,
  ): Record<string, unknown> {
    const { buyerToken: _t, withdrawalPassword: _p, ...rest } = row;
    return rest;
  }
}

function definedRecord(
  input: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
}
