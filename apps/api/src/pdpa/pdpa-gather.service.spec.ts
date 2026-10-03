import { Types } from 'mongoose';
import { NotFoundException } from '@nestjs/common';
import { PdpaGatherService } from './pdpa-gather.service';

const USER_ID = '507f1f77bcf86cd799439011';
/** The MyCashback account this user is explicitly linked to (#832). */
const LINKED_MCB_ID = '507f1f77bcf86cd7994390aa';
const SECOND_LINKED_MCB_ID = '507f1f77bcf86cd7994390bb';

type LeanFn = jest.Mock;

function makeFindLean(result: unknown): {
  find: jest.Mock;
  findOne: jest.Mock;
  lean: LeanFn;
} {
  const lean = jest.fn().mockResolvedValue(result);
  const chain = { lean };
  return {
    find: jest.fn().mockReturnValue(chain),
    findOne: jest.fn().mockReturnValue(chain),
    lean,
  };
}

function makeService(options?: {
  userOverrides?: Record<string, unknown>;
  myCashbackRows?: Record<string, unknown>[];
  playIntegrity?: { gatherForUser: jest.Mock };
  dailyCheckin?: { gatherForUser: jest.Mock };
  campaignInbox?: { gatherForUser: jest.Mock };
  withdrawRows?: Record<string, unknown>[];
}) {
  const user = {
    _id: new Types.ObjectId(USER_ID),
    email: 'seeker@example.com',
    username: 'seeker',
    mobile: '+66812345678',
    email_mcb: 'mcb@example.com',
    address: '1 Road',
    birthdate: '1990-01-01',
    gender: 'F',
    country: 'TH',
    id_card: '1234',
    passport: '',
    legal_address: '',
    state: 'Bangkok',
    city: 'Bangkok',
    zip: '10110',
    avatar_url: 'https://cdn.example/a.png',
    id_firebase: 'fb-1',
    id_twitter: '',
    id_telegram: '',
    id_line: '',
    id_crossmint: '',
    consent: { marketing_communications: true },
    wallet_frozen: false,
    credit_score: 10,
    credit_tier: 'none',
    privilege: 'standard',
    referral_code: 'REF',
    revenuecat_app_user_id: '57f417c0-61a5-4d02-b699-8d17512c1c45',
    // The explicit MyCashback link — the ONLY thing that may pull rows into the
    // export (#832). Not in PROFILE_EXPORT_FIELDS, so it never leaves the API.
    mycashback_linked_ids: [new Types.ObjectId(LINKED_MCB_ID)],
    // Must never appear in export:
    withdraw_lock_seq: 99,
    ...(options?.userOverrides ?? {}),
  };

  const userModel = makeFindLean(user);
  const myCashbackModel = makeFindLean(
    options?.myCashbackRows ?? [
      {
        _id: new Types.ObjectId(LINKED_MCB_ID),
        buyerId: 'b1',
        buyerToken: 'SECRET_TOKEN',
        withdrawalPassword: 'SECRET_PW',
        email: 'seeker@example.com',
        phoneNumber: '+66812345678',
        balance: [{ amount: 10, currency: 'THB' }],
      },
    ],
  );
  const withdrawMethodModel = makeFindLean([
    { account_no: '001', user_id: USER_ID },
  ]);
  const withdrawModel = makeFindLean(
    options?.withdrawRows ?? [{ amount: 5, user_id: USER_ID }],
  );
  const favoriteOfferModel = makeFindLean([
    { offer_id: 'o1', user_id: USER_ID },
  ]);
  const missionOrderModel = makeFindLean([
    {
      _id: 'claim-internal-id',
      user_id: USER_ID,
      offer_id: '507f1f77bcf86cd799439012',
      customer_snapshot: {
        name: 'Claim Seeker',
        email: 'seeker@example.com',
        phone: '+66812345678',
      },
      offer_snapshot: {
        source: 'involve',
        provider_offer_id: 5031,
        name: 'Example Store',
      },
      order_id: 'ord-1',
      order_amount: 100,
      currency: 'THB',
      purchase_date: new Date('2026-07-01T00:00:00.000Z'),
      remarks: 'Missing conversion',
      evidence_refs: ['private://missing-orders/receipt.jpg'],
      status: 'under_review',
      assigned_to: 'private-admin-id',
      legacy_collection: 'missingorders',
      legacy_id: 'legacy-1',
      migration_checksum: 'private-checksum',
      schema_version: 2,
      createdAt: new Date('2026-07-01T01:00:00.000Z'),
    },
  ]);
  const pointModel = makeFindLean([{ point: 1, user_id: USER_ID }]);
  const socialRewardModel = makeFindLean([
    { quest_id: 'q1', user_id: USER_ID },
  ]);
  const deeplinkModel = makeFindLean([
    { deeplink: 'https://x', user_id: USER_ID },
  ]);
  const affiliateMintReservationModel = makeFindLean([
    {
      _id: 'internal-deterministic-id',
      source: 'involve',
      user_id: new Types.ObjectId(USER_ID),
      offer_id: 5031,
      merchant_id: 103877,
      destination_hash: 'secret-internal-hash',
      destination_url: 'https://merchant.example/?coupon=SAVE',
      status: 'committed',
      owner_token: 'secret-owner-fence',
      attempt_token: 'secret-attempt-fence',
      failure_code: 'upstream_auth_failed',
      provider_rejected_at: new Date('2026-07-17T00:00:10Z'),
      provider_status_code: 422,
      lease_expires_at: new Date('2026-07-17T01:00:00Z'),
      tracked_deeplink: 'https://track.example/safe',
      committed_at: new Date('2026-07-17T00:00:00Z'),
      expires_at: new Date('2026-10-15T00:00:00Z'),
      created_at: new Date('2026-07-17T00:00:00Z'),
      updated_at: new Date('2026-07-17T00:00:00Z'),
    },
  ]);
  const gototrackActivationEventModel = makeFindLean([
    {
      _id: new Types.ObjectId('507f1f77bcf86cd799439014'),
      user_id: USER_ID,
      offer_id: 116955730846111,
      merchant_id: '116955730846111',
      provider_offer_id: 4648,
      provider_merchant_id: 103494,
      source: 'shop_detail_manual',
      deeplink: `https://invl.me/manual?aff_sub=user_id%3A${USER_ID}`,
      expires_at: new Date('2026-08-16T00:00:00Z'),
      createdAt: new Date('2026-07-17T00:00:00Z'),
      updatedAt: new Date('2026-07-17T00:00:00Z'),
    },
  ]);
  const gototrackSettingsModel = makeFindLean({
    user_id: USER_ID,
    enabled: true,
  });
  const termsAcceptanceModel = makeFindLean([
    {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(USER_ID),
      version: '2.2',
      content_sha256: 'a'.repeat(64),
      accepted_at: new Date('2026-08-02T00:00:00.000Z'),
      source: 'registration',
    },
  ]);
  const termsDecisionModel = makeFindLean([
    {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(USER_ID),
      version: '2.2',
      content_sha256: 'a'.repeat(64),
      decision: 'not_now',
      decided_at: new Date('2026-08-03T00:00:00.000Z'),
      source: 'reauthentication_notice',
    },
  ]);
  const membershipModel = makeFindLean({
    _id: new Types.ObjectId(),
    user_id: new Types.ObjectId(USER_ID),
    tier_id: new Types.ObjectId('507f1f77bcf86cd799439099'),
    source: 'revenuecat',
    status: 'active',
    start_date: new Date('2026-08-01T00:00:00.000Z'),
    end_date: new Date('2026-09-01T00:00:00.000Z'),
    original_purchase_at: new Date('2026-08-01T00:00:00.000Z'),
    last_verified_at: new Date('2026-08-10T00:00:00.000Z'),
    provider_app_user_id: '57f417c0-61a5-4d02-b699-8d17512c1c45',
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_monthly_thb',
    provider_store: 'play_store',
    provider_environment: 'production',
    provider_status: 'active',
    provider_management_url:
      'https://play.google.com/store/account/subscriptions',
    provider_snapshot_sha256: 'must-not-export',
    will_renew: true,
    provider_entitlement_periods: [
      {
        tier_id: new Types.ObjectId('507f1f77bcf86cd799439099'),
        entitlement_id: 'gogopass',
        product_id: 'gogopass_monthly_thb',
        environment: 'production',
        start_date: new Date('2026-08-01T00:00:00.000Z'),
        end_date: new Date('2026-09-01T00:00:00.000Z'),
      },
    ],
  });
  const enrollmentPermitModel = makeFindLean({
    _id: new Types.ObjectId(),
    app_user_id: '57f417c0-61a5-4d02-b699-8d17512c1c45',
    activated_at: new Date('2026-08-01T00:05:00.000Z'),
    reservation_attempt_id: 'must-not-export',
    purchase_started_at: new Date('2026-08-01T00:04:00.000Z'),
    slot: 7,
    status: 'activated',
    user_id: new Types.ObjectId(USER_ID),
  });
  const spendWalletModel = makeFindLean([{ name: 'Cash', user_id: USER_ID }]);
  const spendCategoryModel = makeFindLean([
    { name: 'อาหาร', type: 'expense', user_id: USER_ID },
  ]);
  const spendTxModel = makeFindLean([
    { amount_minor: 29000, occurred_on: '2025-12-01', user_id: USER_ID },
  ]);
  const commerceOrderModel = makeFindLean([
    {
      _id: new Types.ObjectId(),
      order_number: 'GGC-1001',
      user_id: USER_ID,
      items: [
        {
          product_id: new Types.ObjectId(),
          variant_sku: 'SKU-1',
          quantity: 2,
          unit_amount: 250,
          currency: 'THB',
          title: 'Example product',
          image_url: 'https://cdn.example/p.png',
        },
      ],
      currency: 'THB',
      subtotal_amount: 500,
      total_amount: 500,
      status: 'fulfilled',
      payment_status: 'paid',
      payment_provider: 'stripe',
      shipping_address: {
        name: 'Order Recipient',
        line1: '99 Delivery Road',
        city: 'Bangkok',
        postal_code: '10110',
        country: 'TH',
      },
      paid_at: new Date('2026-08-01T00:00:00.000Z'),
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      // Must never reach the member:
      checkout_session_id: 'cs_test_private',
      admin_note: 'internal note about this customer',
    },
  ]);

  const service = new PdpaGatherService(
    userModel as never,
    myCashbackModel as never,
    withdrawMethodModel as never,
    withdrawModel as never,
    favoriteOfferModel as never,
    missionOrderModel as never,
    pointModel as never,
    socialRewardModel as never,
    deeplinkModel as never,
    affiliateMintReservationModel as never,
    gototrackActivationEventModel as never,
    gototrackSettingsModel as never,
    termsAcceptanceModel as never,
    termsDecisionModel as never,
    membershipModel as never,
    enrollmentPermitModel as never,
    spendWalletModel as never,
    spendCategoryModel as never,
    spendTxModel as never,
    commerceOrderModel as never,
    undefined,
    options?.playIntegrity as never,
    options?.dailyCheckin as never,
    options?.campaignInbox as never,
  );

  return {
    service,
    userModel,
    myCashbackModel,
    withdrawMethodModel,
    withdrawModel,
    favoriteOfferModel,
    missionOrderModel,
    pointModel,
    socialRewardModel,
    deeplinkModel,
    affiliateMintReservationModel,
    gototrackActivationEventModel,
    gototrackSettingsModel,
    termsAcceptanceModel,
    termsDecisionModel,
    membershipModel,
    enrollmentPermitModel,
    spendWalletModel,
    spendCategoryModel,
    spendTxModel,
    commerceOrderModel,
  };
}

describe('PdpaGatherService', () => {
  it('gatherForUser > given a known user > queries each collection by the correct key', async () => {
    const {
      service,
      userModel,
      myCashbackModel,
      withdrawMethodModel,
      withdrawModel,
      favoriteOfferModel,
      missionOrderModel,
      pointModel,
      socialRewardModel,
      deeplinkModel,
      affiliateMintReservationModel,
      gototrackActivationEventModel,
      gototrackSettingsModel,
      termsAcceptanceModel,
      termsDecisionModel,
      membershipModel,
      enrollmentPermitModel,
      spendWalletModel,
      spendCategoryModel,
      spendTxModel,
    } = makeService();

    const bundle = await service.gatherForUser(USER_ID);

    expect(userModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(USER_ID),
    });
    // #832 — MyCashback rows come from the explicit link, never a match on
    // email / email_mcb / mobile.
    expect(myCashbackModel.find).toHaveBeenCalledWith({
      _id: { $in: [new Types.ObjectId(LINKED_MCB_ID)] },
    });
    const mcbQuery = JSON.stringify(myCashbackModel.find.mock.calls[0][0]);
    expect(mcbQuery).not.toMatch(/seeker@example/);
    expect(mcbQuery).not.toMatch(/mcb@example/);
    expect(mcbQuery).not.toContain('66812345678');
    expect(mcbQuery).not.toContain('phoneNumber');

    const oid = new Types.ObjectId(USER_ID);
    expect(withdrawMethodModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(withdrawModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(favoriteOfferModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(missionOrderModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(pointModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(socialRewardModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(deeplinkModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(affiliateMintReservationModel.find).toHaveBeenCalledWith({
      user_id: oid,
    });
    expect(gototrackActivationEventModel.find).toHaveBeenCalledWith({
      user_id: USER_ID,
      source: 'shop_detail_manual',
    });
    expect(gototrackSettingsModel.findOne).toHaveBeenCalledWith({
      user_id: USER_ID,
    });
    expect(termsAcceptanceModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(termsDecisionModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(membershipModel.findOne).toHaveBeenCalledWith({ user_id: oid });
    expect(spendWalletModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(spendCategoryModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(spendTxModel.find).toHaveBeenCalledWith({ user_id: oid });
    expect(enrollmentPermitModel.findOne).toHaveBeenCalledWith({
      user_id: oid,
    });

    expect(bundle.profile.email).toBe('seeker@example.com');
    expect(bundle.profile.revenuecat_app_user_id).toBe(
      '57f417c0-61a5-4d02-b699-8d17512c1c45',
    );
    expect(bundle.profile).not.toHaveProperty('withdraw_lock_seq');
    expect(bundle.myCashbacks[0]).not.toHaveProperty('buyerToken');
    expect(bundle.myCashbacks[0]).not.toHaveProperty('withdrawalPassword');
    expect(bundle.withdrawMethods).toHaveLength(1);
    expect(bundle.withdrawals).toHaveLength(1);
    expect(bundle.favoriteOffers).toHaveLength(1);
    expect(bundle.missionOrders).toHaveLength(1);
    expect(bundle.missionOrders).toEqual([
      {
        id: 'claim-internal-id',
        offerId: '507f1f77bcf86cd799439012',
        merchantName: 'Example Store',
        offerSource: 'involve',
        providerOfferId: 5031,
        orderId: 'ord-1',
        orderAmount: 100,
        currency: 'THB',
        purchaseDate: '2026-07-01T00:00:00.000Z',
        remarks: 'Missing conversion',
        evidenceRefs: ['private://missing-orders/receipt.jpg'],
        status: 'under_review',
        submittedDate: '2026-07-01T01:00:00.000Z',
        resolvedAt: null,
        resolutionNote: null,
        rejectionReason: null,
        notes: [],
        schemaVersion: 2,
      },
    ]);
    expect(bundle.missionOrders[0]).not.toHaveProperty('assigned_to');
    expect(bundle.missionOrders[0]).not.toHaveProperty('legacy_collection');
    expect(bundle.missionOrders[0]).not.toHaveProperty('migration_checksum');
    expect(bundle.points).toHaveLength(1);
    expect(bundle.socialRewards).toHaveLength(1);
    expect(bundle.deeplinks).toHaveLength(1);
    expect(bundle.affiliateMintReservations).toEqual([
      expect.objectContaining({
        source: 'involve',
        offer_id: 5031,
        merchant_id: 103877,
        destination_url: 'https://merchant.example/?coupon=SAVE',
        status: 'committed',
        tracked_deeplink: 'https://track.example/safe',
        provider_rejected_at: new Date('2026-07-17T00:00:10Z'),
        provider_status_code: 422,
      }),
    ]);
    expect(bundle.affiliateMintReservations[0]).not.toHaveProperty('_id');
    expect(bundle.affiliateMintReservations[0]).not.toHaveProperty(
      'destination_hash',
    );
    expect(bundle.affiliateMintReservations[0]).not.toHaveProperty(
      'owner_token',
    );
    expect(bundle.affiliateMintReservations[0]).not.toHaveProperty(
      'attempt_token',
    );
    expect(bundle.affiliateMintReservations[0]).not.toHaveProperty(
      'lease_expires_at',
    );
    expect(bundle.affiliateMintReservations[0]).not.toHaveProperty(
      'expires_at',
    );
    expect(bundle.affiliateMintReservations[0]).not.toHaveProperty(
      'failure_code',
    );
    expect(bundle.manualOfferActivations).toEqual([
      {
        id: '507f1f77bcf86cd799439014',
        offer_id: 116955730846111,
        merchant_id: '116955730846111',
        source: 'shop_detail_manual',
        deeplink: `https://invl.me/manual?aff_sub=user_id%3A${USER_ID}`,
        expires_at: new Date('2026-08-16T00:00:00Z'),
        createdAt: new Date('2026-07-17T00:00:00Z'),
        updatedAt: new Date('2026-07-17T00:00:00Z'),
      },
    ]);
    expect(bundle.manualOfferActivations[0]).not.toHaveProperty(
      'provider_offer_id',
    );
    expect(bundle.manualOfferActivations[0]).not.toHaveProperty(
      'provider_merchant_id',
    );
    expect(bundle.gototrackSettings?.enabled).toBe(true);
    expect(bundle.termsAcceptances).toEqual([
      {
        version: '2.2',
        contentSha256: 'a'.repeat(64),
        acceptedAt: new Date('2026-08-02T00:00:00.000Z'),
        source: 'registration',
      },
    ]);
    expect(bundle.termsDecisions).toEqual([
      {
        version: '2.2',
        contentSha256: 'a'.repeat(64),
        decision: 'not_now',
        decidedAt: new Date('2026-08-03T00:00:00.000Z'),
        source: 'reauthentication_notice',
      },
    ]);
    expect(bundle.termsAcceptances[0]).not.toHaveProperty('user_id');
    expect(bundle.termsDecisions[0]).not.toHaveProperty('user_id');
    expect(bundle.goGoPassMembership).toEqual({
      endDate: new Date('2026-09-01T00:00:00.000Z'),
      entitlementPeriods: [
        {
          endDate: new Date('2026-09-01T00:00:00.000Z'),
          entitlementId: 'gogopass',
          environment: 'production',
          productId: 'gogopass_monthly_thb',
          startDate: new Date('2026-08-01T00:00:00.000Z'),
        },
      ],
      lastVerifiedAt: new Date('2026-08-10T00:00:00.000Z'),
      originalPurchaseAt: new Date('2026-08-01T00:00:00.000Z'),
      provider: {
        appUserId: '57f417c0-61a5-4d02-b699-8d17512c1c45',
        entitlementId: 'gogopass',
        environment: 'production',
        managementUrl: 'https://play.google.com/store/account/subscriptions',
        productId: 'gogopass_monthly_thb',
        status: 'active',
        store: 'play_store',
      },
      source: 'revenuecat',
      startDate: new Date('2026-08-01T00:00:00.000Z'),
      status: 'active',
      willRenew: true,
    });
    expect(bundle.goGoPassMembership).not.toHaveProperty(
      'provider_snapshot_sha256',
    );
    expect(bundle.goGoPassEnrollment).toEqual({
      activatedAt: new Date('2026-08-01T00:05:00.000Z'),
      purchaseStartedAt: new Date('2026-08-01T00:04:00.000Z'),
      status: 'activated',
    });
    expect(bundle.goGoPassEnrollment).not.toHaveProperty('slot');
    expect(bundle.goGoPassEnrollment).not.toHaveProperty(
      'reservation_attempt_id',
    );
    // Quests have no user key — never gathered.
    expect(bundle).not.toHaveProperty('quests');
  });

  it('gatherForUser > given a status-only RevenueCat identity with no membership > still exports the opaque customer id', async () => {
    const { membershipModel, service } = makeService();
    membershipModel.lean.mockResolvedValueOnce(null);

    const bundle = await service.gatherForUser(USER_ID);

    expect(bundle.goGoPassMembership).toBeNull();
    expect(bundle.profile.revenuecat_app_user_id).toBe(
      '57f417c0-61a5-4d02-b699-8d17512c1c45',
    );
  });

  it('gatherForUser > given unknown user > throws NotFoundException', async () => {
    const { service, userModel } = makeService();
    userModel.lean.mockResolvedValueOnce(null);

    await expect(service.gatherForUser(USER_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  // #832 — `email_mcb` used to be self-editable AND the MyCashback join key for
  // this export, so a customer could PUT a stranger's address onto their own
  // profile and have the export return that stranger's MyCashback rows. The
  // MyCashback model here is primed with a row that the OLD email/phone match
  // would have returned, so a regression to matching shows up as a non-empty
  // export rather than passing silently on an empty collection.
  it('gatherForUser > given an unlinked user whose email_mcb would match > exports zero MyCashback rows', async () => {
    const strangersRow = {
      _id: new Types.ObjectId('507f1f77bcf86cd7994390cc'),
      buyerId: 'stranger-buyer',
      email: 'mcb@example.com',
      phoneNumber: '+66812345678',
      balance: [{ amount: 999_999, currency: 'THB' }],
    };
    const { service, myCashbackModel } = makeService({
      userOverrides: { mycashback_linked_ids: [] },
      myCashbackRows: [strangersRow],
    });

    const bundle = await service.gatherForUser(USER_ID);

    expect(bundle.myCashbacks).toEqual([]);
    // Nothing to authorise means nothing to query at all.
    expect(myCashbackModel.find).not.toHaveBeenCalled();
    // The self-editable value is still exported as the user's own profile field
    // — it just no longer selects anyone else's data.
    expect(bundle.profile.email_mcb).toBe('mcb@example.com');
  });

  it('gatherForUser > given a user with no mycashback_linked_ids field at all > exports zero MyCashback rows', async () => {
    const { service, myCashbackModel } = makeService({
      userOverrides: { mycashback_linked_ids: undefined },
      myCashbackRows: [
        {
          _id: new Types.ObjectId('507f1f77bcf86cd7994390dd'),
          email: 'seeker@example.com',
          balance: [{ amount: 500, currency: 'THB' }],
        },
      ],
    });

    const bundle = await service.gatherForUser(USER_ID);

    expect(bundle.myCashbacks).toEqual([]);
    expect(myCashbackModel.find).not.toHaveBeenCalled();
  });

  it('gatherForUser > given a linked user > exports exactly their linked accounts by id', async () => {
    const linkedRows = [
      {
        _id: new Types.ObjectId(LINKED_MCB_ID),
        buyerId: 'b1',
        buyerToken: 'SECRET_TOKEN',
        withdrawalPassword: 'SECRET_PW',
        balance: [{ amount: 10, currency: 'THB' }],
      },
      {
        _id: new Types.ObjectId(SECOND_LINKED_MCB_ID),
        buyerId: 'b2',
        buyerToken: 'SECRET_TOKEN_2',
        balance: [{ amount: 20, currency: 'THB' }],
      },
    ];
    const { service, myCashbackModel } = makeService({
      userOverrides: {
        mycashback_linked_ids: [
          new Types.ObjectId(LINKED_MCB_ID),
          new Types.ObjectId(SECOND_LINKED_MCB_ID),
        ],
      },
      myCashbackRows: linkedRows,
    });

    const bundle = await service.gatherForUser(USER_ID);

    expect(myCashbackModel.find).toHaveBeenCalledWith({
      _id: {
        $in: [
          new Types.ObjectId(LINKED_MCB_ID),
          new Types.ObjectId(SECOND_LINKED_MCB_ID),
        ],
      },
    });
    expect(bundle.myCashbacks.map((row) => row.buyerId)).toEqual(['b1', 'b2']);
    for (const row of bundle.myCashbacks) {
      expect(row).not.toHaveProperty('buyerToken');
      expect(row).not.toHaveProperty('withdrawalPassword');
    }
  });

  /**
   * `commerce_orders` was absent from the bundle entirely. The gather covers
   * `MissionOrder` — a missing-conversion *claim* — which reads like order data
   * and is not: a catalog purchase is a separate collection holding a delivery
   * address the member typed in.
   *
   * So a member exercising access (PDPA s.30) or portability (s.31) received no
   * record of anything they bought or where it was shipped.
   */
  describe('commerce orders', () => {
    it('gatherForUser > given catalog orders > then the bundle includes them with the shipping address', async () => {
      const { service } = makeService();

      const bundle = await service.gatherForUser(USER_ID);

      expect(bundle.commerceOrders).toHaveLength(1);
      const order = bundle.commerceOrders[0];
      expect(order).toMatchObject({
        orderNumber: 'GGC-1001',
        currency: 'THB',
        totalAmount: 500,
        status: 'fulfilled',
        paymentStatus: 'paid',
        shippingAddress: {
          name: 'Order Recipient',
          line1: '99 Delivery Road',
          city: 'Bangkok',
          postal_code: '10110',
          country: 'TH',
        },
      });
      expect(order.items).toEqual([
        expect.objectContaining({
          title: 'Example product',
          variantSku: 'SKU-1',
          quantity: 2,
          unitAmount: 250,
        }),
      ]);
    });

    it('gatherForUser > given catalog orders > then internal fields never reach the member', async () => {
      // `checkout_session_id` is a payment-provider handle and `admin_note` is
      // staff commentary about the customer. Neither is the member's own data,
      // and the gather is allowlist-based precisely so a new column cannot leak
      // by default.
      const { service } = makeService();

      const bundle = await service.gatherForUser(USER_ID);
      const order = bundle.commerceOrders[0];

      expect(order).not.toHaveProperty('checkout_session_id');
      expect(order).not.toHaveProperty('checkoutSessionId');
      expect(order).not.toHaveProperty('admin_note');
      expect(order).not.toHaveProperty('adminNote');
    });

    it('gatherForUser > given catalog orders > then the query scopes to this member only', async () => {
      const { service, commerceOrderModel } = makeService();

      await service.gatherForUser(USER_ID);

      // `CommerceOrder.user_id` is a plain string, not an ObjectId, unlike most
      // sibling collections — querying it with an ObjectId would silently match
      // nothing and return an empty section that looks like "no orders".
      expect(commerceOrderModel.find).toHaveBeenCalledWith({
        user_id: USER_ID,
      });
    });
  });
});

/**
 * #2988 — a Solana USDC withdrawal carries the member's own consent evidence,
 * and also operational internals: the sender lease, hold and review reasons
 * (contract v0 §7.1: "No hold or review reason is returned to the member"),
 * staff release evidence and each attempt's fully signed wire bytes. The
 * export keeps the former and drops the latter; other lanes' rows are
 * unchanged.
 */
describe('PdpaGatherService > Solana USDC withdrawals', () => {
  const SIGNATURE =
    '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';
  const bankRow = { amount: 5, user_id: USER_ID, method: 'bank_transfer' };
  const solanaRow = {
    _id: new Types.ObjectId(),
    user_id: USER_ID,
    method: 'solana_usdc',
    withdraw_mode: 'solana_claim',
    status: 'pending',
    solana_recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
    solana_amount_atomic: '2673002',
    solana_claim_state: 'needs_review',
    solana_consent_message: Buffer.from('consent bytes'),
    solana_consent_signature: SIGNATURE,
    solana_hold_reason: 'rpc_error',
    solana_review_reason: 'attempts_exhausted',
    solana_lease_owner: 'sender-instance-1',
    solana_lease_until: new Date('2026-10-02T06:21:10.000Z'),
    solana_attempts: [
      {
        n: 1,
        signature: SIGNATURE,
        wire_base64: 'AQID-signed-transaction',
        outcome: 'broadcast',
      },
    ],
  };

  it('gatherForUser > given a Solana row > then the consent evidence stays and the internals are dropped', async () => {
    const { service } = makeService({ withdrawRows: [bankRow, solanaRow] });

    const bundle = await service.gatherForUser(USER_ID);

    expect(bundle.withdrawals).toHaveLength(2);
    expect(bundle.withdrawals[0]).toBe(bankRow);
    const exported = bundle.withdrawals[1];
    expect(exported).toMatchObject({
      method: 'solana_usdc',
      solana_recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
      solana_amount_atomic: '2673002',
      solana_claim_state: 'needs_review',
      solana_consent_signature: SIGNATURE,
      solana_attempts: [{ n: 1, signature: SIGNATURE, outcome: 'broadcast' }],
    });
    expect(exported.solana_consent_message).toEqual(
      Buffer.from('consent bytes'),
    );
    for (const field of [
      'solana_hold_reason',
      'solana_review_reason',
      'solana_lease_owner',
      'solana_lease_until',
    ]) {
      expect(exported).not.toHaveProperty(field);
    }
    expect(JSON.stringify(exported)).not.toContain('AQID-signed-transaction');
  });
});

/**
 * Play Integrity v1 — the verdict and challenge rows are keyed to the member,
 * so an access (PDPA s.30) or portability (s.31) request must include them.
 * Nothing sensitive is stored there (no token, nonce, digest or device id), and
 * the rows are allowlisted by the owning module before they reach this bundle.
 */
describe('PdpaGatherService > Play Integrity records', () => {
  it('gatherForUser > given Play Integrity rows > then the bundle carries both sections', async () => {
    const playIntegrity = {
      gatherForUser: jest.fn().mockResolvedValue({
        playIntegrityChallenges: [{ action: 'withdraw.create' }],
        playIntegrityVerdicts: [
          { action: 'withdraw.create', outcome: 'pass' },
          { action: 'withdraw.create', outcome: 'missing' },
        ],
      }),
    };
    const { service } = makeService({ playIntegrity });

    const bundle = await service.gatherForUser(USER_ID);

    expect(playIntegrity.gatherForUser).toHaveBeenCalledWith(USER_ID);
    expect(bundle.playIntegrityChallenges).toEqual([
      { action: 'withdraw.create' },
    ]);
    expect(bundle.playIntegrityVerdicts).toEqual([
      { action: 'withdraw.create', outcome: 'pass' },
      { action: 'withdraw.create', outcome: 'missing' },
    ]);
  });

  it('gatherForUser > given the module is not wired > then empty sections, never a failed export', async () => {
    const { service } = makeService();

    const bundle = await service.gatherForUser(USER_ID);

    expect(bundle.playIntegrityChallenges).toEqual([]);
    expect(bundle.playIntegrityVerdicts).toEqual([]);
  });
});

/**
 * Daily Rewards — check-in rows and the coupons Daily Rewards assigned to the
 * member are keyed to them, so an access (PDPA s.30) or portability (s.31)
 * request must include both. The owning module allowlists the rows (no coupon
 * code, ledger key or source key) before they reach this bundle.
 */
describe('PdpaGatherService > Daily Rewards records', () => {
  it('gatherForUser > given Daily Rewards rows > then the bundle carries both sections', async () => {
    const dailyCheckin = {
      gatherForUser: jest.fn().mockResolvedValue({
        dailyCheckins: [
          { dayKey: '2026-09-01', cycleDay: 1, streakLength: 1, points: 5 },
        ],
        dailyCheckinCoupons: [
          { discountMode: 'waive', currency: 'THB', used: false },
        ],
      }),
    };
    const { service } = makeService({ dailyCheckin });

    const bundle = await service.gatherForUser(USER_ID);

    expect(dailyCheckin.gatherForUser).toHaveBeenCalledWith(USER_ID);
    expect(bundle.dailyCheckins).toEqual([
      { dayKey: '2026-09-01', cycleDay: 1, streakLength: 1, points: 5 },
    ]);
    expect(bundle.dailyCheckinCoupons).toEqual([
      { discountMode: 'waive', currency: 'THB', used: false },
    ]);
  });

  it('gatherForUser > given the module is not wired > then empty sections, never a failed export', async () => {
    const { service } = makeService();

    const bundle = await service.gatherForUser(USER_ID);

    expect(bundle.dailyCheckins).toEqual([]);
    expect(bundle.dailyCheckinCoupons).toEqual([]);
  });
});

/**
 * "GoGoCash updates" — which in-app updates the member received and how far
 * they read the feed are keyed to them (`campaign_inbox_items`,
 * `campaign_inbox_cursors`), so an access (PDPA s.30) or portability (s.31)
 * request must include them. The owning module allowlists the fields.
 */
describe('PdpaGatherService > GoGoCash updates', () => {
  it('gatherForUser > given updates rows > then the bundle carries them in the member locale', async () => {
    const campaignInbox = {
      gatherForUser: jest.fn().mockResolvedValue({
        campaignUpdates: [
          {
            campaignId: '65f000000000000000000001',
            category: 'service',
            title: 'ร้านใหม่',
            deliveredAt: new Date('2026-09-20T03:00:00Z'),
          },
        ],
        campaignUpdatesReadState: {
          readThroughAt: new Date('2026-09-21T00:00:00Z'),
        },
      }),
    };
    const { service } = makeService({
      userOverrides: { locale: 'th' },
      campaignInbox,
    });

    const bundle = await service.gatherForUser(USER_ID);

    expect(campaignInbox.gatherForUser).toHaveBeenCalledWith(USER_ID, 'th');
    expect(bundle.campaignUpdates).toEqual([
      {
        campaignId: '65f000000000000000000001',
        category: 'service',
        title: 'ร้านใหม่',
        deliveredAt: new Date('2026-09-20T03:00:00Z'),
      },
    ]);
    expect(bundle.campaignUpdatesReadState).toEqual({
      readThroughAt: new Date('2026-09-21T00:00:00Z'),
    });
  });

  it('gatherForUser > given the module is not wired > then empty sections, never a failed export', async () => {
    const { service } = makeService();

    const bundle = await service.gatherForUser(USER_ID);

    expect(bundle.campaignUpdates).toEqual([]);
    expect(bundle.campaignUpdatesReadState).toBeNull();
  });
});
