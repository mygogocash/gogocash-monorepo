import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: mockClient,
}));

import {
  getCreditScoreAudit,
  getCreditScoreDetail,
  getMembershipStats,
  getMembershipTiers,
  getMembershipUsers,
  getMissingOrders,
  getAffiliateCatalogCoverage,
  getStuckReservations,
  getWalletAdjustments,
  getWalletDetail,
  getSubscriptionDetail,
  getSubscriptionPlans,
  getSubscriptionStats,
  getSubscriptions,
  getTrackingLinks,
  postSubscriptionPlan,
  putSubscriptionPlan,
  postMissingOrderNote,
  authProviderAvailabilityQueryKey,
  getAuthProviderAvailability,
  patchAuthProviderAvailability,
  postAffiliateSyncOffers,
  postStuckReservationsClear,
  postWalletAdjust,
  putMissingOrderSubmit,
  getReferralClaims,
  getReferralInsights,
  getReferralPayouts,
  getReferralReceipt,
  getReferrals,
  getUserReferralSummary,
  decideReferralClaim,
  getTransactionDetail,
  getTransactionExport,
  putTransactionFlag,
} from "./adminModulesApi";
import { readFlagState } from "@/redesign/transactions/transactionsModel";

describe("adminModulesApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("getMembershipTiers__given_missing_response_data__then_returns_empty_array", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await expect(getMembershipTiers()).resolves.toEqual([]);
  });

  it("normalizes the real membership stats response without inventing unavailable money metrics", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        active_memberships: 7,
        new_this_month: 2,
      },
    });

    await expect(getMembershipStats()).resolves.toEqual({
      totalActiveMembers: 7,
      newThisMonth: 2,
      revenueMtd: null,
      churnRate: null,
    });
  });

  it("normalizes the real membership tier API ids and active state", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: [
        {
          _id: "6942b79d7b9f8214ada6eed5",
          name: "GoGoPass Plus",
          price: 199,
          currency: "THB",
          benefits: ["Bonus cashback"],
          cashback_bonus_percent: 5,
          is_active: false,
        },
      ],
    });

    await expect(getMembershipTiers()).resolves.toEqual([
      expect.objectContaining({
        id: "6942b79d7b9f8214ada6eed5",
        name: "GoGoPass Plus",
        monthlyPrice: 199,
        isActive: false,
        cashbackRate: 5,
        benefits: [{ icon: "check", label: "Bonus cashback" }],
      }),
    ]);
  });

  it("getMembershipTiers > given a mock row with the API's fields written next to its own (#5547) > then the API's fields win", async () => {
    // The admin mock keeps its camelCase fixture and merges a tier write's
    // snake_case fields next to it, as the redesign's read expects.
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: "tier_basic",
            name: "Basic",
            monthlyPrice: 0,
            cashbackRate: 5,
            isActive: true,
            price: 59.5,
            cashback_bonus_percent: 7.25,
            is_active: false,
            benefits: ["Base cashback"],
            memberCount: 420,
          },
        ],
      },
    });

    await expect(getMembershipTiers()).resolves.toEqual([
      expect.objectContaining({
        id: "tier_basic",
        monthlyPrice: 59.5,
        cashbackRate: 7.25,
        isActive: false,
        benefits: [{ icon: "check", label: "Base cashback" }],
      }),
    ]);
  });

  it("getMembershipTiers > keeps the stored price and percent for the tier pop-up: the number as stored, or null when there is none (#5547)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: [
        {
          _id: "6942b79d7b9f8214ada6eed1",
          name: "Basic",
          price: 49.5,
          cashback_bonus_percent: 7,
          is_active: true,
        },
        {
          _id: "6942b79d7b9f8214ada6eed2",
          name: "Gold",
          price: null,
          cashback_bonus_percent: "7.5",
          is_active: true,
        },
      ],
    });

    const [basic, gold] = await getMembershipTiers();
    expect(basic).toMatchObject({
      monthlyPrice: 49.5,
      storedPrice: 49.5,
      cashbackRate: 7,
      storedCashbackRate: 7,
    });
    // The other screens keep 0; the pop-up asks for a value instead.
    expect(gold).toMatchObject({
      monthlyPrice: 0,
      storedPrice: null,
      cashbackRate: 0,
      storedCashbackRate: null,
    });
  });

  it("getSubscriptionPlans__given_missing_response_data__then_returns_empty_array", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await expect(getSubscriptionPlans()).resolves.toEqual([]);
  });

  it("maps the API's plan read (snake_case, _id, is_active, subscriber_count) to what the pages read (#5286)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: [
        {
          _id: "6720f0c2a1b2c3d4e5f60718",
          name: "Pro",
          description: "Every month",
          price: 79,
          currency: "USD",
          billing_cycle: "monthly",
          features: ["cashback", 7, "quests"],
          trial_days: 7,
          is_active: true,
          subscriber_count: 612,
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-02T00:00:00.000Z",
          __v: 0,
        },
        {
          _id: "6720f0c2a1b2c3d4e5f60719",
          name: "Plus",
          description: "Every year",
          price: 790,
          billing_cycle: "yearly",
          features: [],
          trial_days: 0,
          is_active: false,
          subscriber_count: 0,
        },
        // A plan read by an API that sends no count, cycle or price: each
        // stays unknown (null), never 0 or a guessed cycle.
        {
          _id: "6720f0c2a1b2c3d4e5f6071a",
          name: "Odd",
          billing_cycle: "weekly",
        },
        "not a plan",
      ],
    });

    await expect(getSubscriptionPlans()).resolves.toEqual([
      {
        id: "6720f0c2a1b2c3d4e5f60718",
        name: "Pro",
        description: "Every month",
        price: 79,
        currency: "USD",
        billingCycle: "monthly",
        features: ["cashback", "quests"],
        trialDays: 7,
        status: "active",
        subscriberCount: 612,
      },
      {
        id: "6720f0c2a1b2c3d4e5f60719",
        name: "Plus",
        description: "Every year",
        price: 790,
        // The server's default currency.
        currency: "THB",
        billingCycle: "annual",
        features: [],
        trialDays: 0,
        status: "inactive",
        subscriberCount: 0,
      },
      {
        id: "6720f0c2a1b2c3d4e5f6071a",
        name: "Odd",
        description: "",
        price: null,
        currency: "THB",
        billingCycle: null,
        features: [],
        trialDays: 0,
        // is_active defaults to true on the server.
        status: "active",
        subscriberCount: null,
      },
    ]);
  });

  it("reads a currency code in any case or spacing, and anything else as THB (#5286)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: [
        { _id: "6720f0c2a1b2c3d4e5f60718", name: "A", currency: " usd " },
        { _id: "6720f0c2a1b2c3d4e5f60719", name: "B", currency: "Vnd" },
        { _id: "6720f0c2a1b2c3d4e5f6071a", name: "C", currency: "dollars" },
        { _id: "6720f0c2a1b2c3d4e5f6071b", name: "D", currency: 840 },
      ],
    });

    const plans = await getSubscriptionPlans();

    expect(plans.map((plan) => plan.currency)).toEqual([
      "USD",
      "VND",
      "THB",
      "THB",
    ]);
  });

  it("maps a list row's populated user_id and plan_id, period dates, paused_at and cancelled_at (#5286)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          {
            _id: "6720f0c2a1b2c3d4e5f60799",
            user_id: {
              _id: "64a8d27f1b9c03e5d6a7f812",
              email: "somchai@example.com",
              username: "somchai.j",
            },
            plan_id: {
              _id: "6720f0c2a1b2c3d4e5f60719",
              name: "Plus",
              price: 790,
              currency: "THB",
              billing_cycle: "yearly",
            },
            status: "paused",
            current_period_start: "2026-10-01T00:00:00.000Z",
            current_period_end: "2027-10-01T00:00:00.000Z",
            paused_at: "2026-10-15T03:00:00.000Z",
            cancelled_at: null,
            createdAt: "2026-10-01T00:00:00.000Z",
          },
          {
            // A member with no username, a plan that was deleted (populate
            // gives null), and a status the admin does not know.
            _id: "6720f0c2a1b2c3d4e5f6079a",
            user_id: {
              _id: "64b13e7a9f2c05d8e1b6a4c9",
              email: "anan@example.com",
            },
            plan_id: null,
            status: "on_hold",
            current_period_start: "2026-09-01T00:00:00.000Z",
            current_period_end: "2026-10-01T00:00:00.000Z",
            paused_at: null,
            cancelled_at: "2026-09-20T00:00:00.000Z",
          },
        ],
        meta: { total: 12, page: 2, limit: 10, totalPages: 2 },
      },
    });

    const page = await getSubscriptions({ page: 2, limit: 10 });

    expect(page).toEqual({
      data: [
        {
          id: "6720f0c2a1b2c3d4e5f60799",
          userId: "64a8d27f1b9c03e5d6a7f812",
          userName: "somchai.j",
          planId: "6720f0c2a1b2c3d4e5f60719",
          planName: "Plus",
          billingCycle: "annual",
          amount: 790,
          currency: "THB",
          startDate: "2026-10-01T00:00:00.000Z",
          nextBillingDate: "2027-10-01T00:00:00.000Z",
          pausedAt: "2026-10-15T03:00:00.000Z",
          cancelledAt: null,
          status: "paused",
        },
        {
          id: "6720f0c2a1b2c3d4e5f6079a",
          userId: "64b13e7a9f2c05d8e1b6a4c9",
          userName: "",
          planId: "",
          planName: "",
          billingCycle: null,
          amount: null,
          currency: "THB",
          startDate: "2026-09-01T00:00:00.000Z",
          nextBillingDate: "2026-10-01T00:00:00.000Z",
          pausedAt: null,
          cancelledAt: "2026-09-20T00:00:00.000Z",
          status: null,
        },
      ],
      page: 2,
      limit: 10,
      total: 12,
      totalPages: 2,
    });
    // D3: the member is never named by the email, so the read keeps none.
    expect(JSON.stringify(page)).not.toContain("@example.com");
  });

  it("maps one subscription as the list maps its rows (#5286)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        _id: "6720f0c2a1b2c3d4e5f60799",
        user_id: {
          _id: "64a8d27f1b9c03e5d6a7f812",
          email: "somchai@example.com",
          username: "somchai.j",
          market: "TH",
        },
        plan_id: {
          _id: "6720f0c2a1b2c3d4e5f60718",
          name: "Pro",
          description: "Every month",
          price: 79,
          currency: "THB",
          billing_cycle: "monthly",
          features: [],
        },
        status: "active",
        current_period_start: "2026-10-01T00:00:00.000Z",
        current_period_end: "2026-11-01T00:00:00.000Z",
        paused_at: null,
        cancelled_at: null,
      },
    });

    await expect(
      getSubscriptionDetail("6720f0c2a1b2c3d4e5f60799"),
    ).resolves.toEqual({
      id: "6720f0c2a1b2c3d4e5f60799",
      userId: "64a8d27f1b9c03e5d6a7f812",
      userName: "somchai.j",
      planId: "6720f0c2a1b2c3d4e5f60718",
      planName: "Pro",
      billingCycle: "monthly",
      amount: 79,
      currency: "THB",
      startDate: "2026-10-01T00:00:00.000Z",
      nextBillingDate: "2026-11-01T00:00:00.000Z",
      pausedAt: null,
      cancelledAt: null,
      status: "active",
    });
    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/subscription/subscriptions/6720f0c2a1b2c3d4e5f60799",
    );
  });

  it("a plan add and edit read the saved plan back in the pages' shape (#5286)", async () => {
    const saved = {
      _id: "6720f0c2a1b2c3d4e5f60718",
      name: "Pro",
      description: "Every month",
      price: 79,
      currency: "THB",
      billing_cycle: "monthly",
      features: [],
      trial_days: 7,
      is_active: true,
    };
    mockClient.post.mockResolvedValueOnce({ data: saved });
    mockClient.put.mockResolvedValueOnce({ data: saved });
    const plan = {
      id: "6720f0c2a1b2c3d4e5f60718",
      name: "Pro",
      description: "Every month",
      price: 79,
      currency: "THB",
      billingCycle: "monthly",
      features: [],
      trialDays: 7,
      status: "active",
      // The save's answer is the stored plan, which carries no count.
      subscriberCount: null,
    };

    await expect(
      postSubscriptionPlan({
        name: "Pro",
        description: "Every month",
        price: 79,
        billingCycle: "monthly",
      }),
    ).resolves.toEqual(plan);
    await expect(
      putSubscriptionPlan("6720f0c2a1b2c3d4e5f60718", { price: 79 }),
    ).resolves.toEqual(plan);
    expect(mockClient.post.mock.calls[0][1]).toEqual({
      name: "Pro",
      description: "Every month",
      price: 79,
      billing_cycle: "monthly",
    });
    expect(mockClient.put.mock.calls[0][1]).toEqual({ price: 79 });
  });

  it("normalizes the real subscription stats contract into operational counts", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        by_status: { active: 3, paused: 1, cancelled: 2, expired: 4 },
        total_revenue: 597,
      },
    });

    await expect(getSubscriptionStats()).resolves.toEqual({
      totalSubscriptions: 10,
      activeSubscriptions: 3,
      cancelledSubscriptions: 2,
      activePlanValue: 597,
    });
  });

  it("getMembershipUsers__given_missing_response_data__then_returns_empty_page", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await expect(
      getMembershipUsers({ page: 2, limit: 20, search: "unknown" }),
    ).resolves.toEqual({
      data: [],
      page: 2,
      limit: 20,
      total: 0,
      totalPages: 0,
    });
  });

  it("getMembershipUsers__given_the_real_membership_documents__then_maps_them_to_table_rows", async () => {
    // What GET /admin/membership/users actually returns: lean Mongo documents
    // with user_id and tier_id populated (#2887).
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          {
            _id: "m1",
            user_id: { _id: "u1", email: "a@example.com", username: "anna" },
            tier_id: { _id: "t1", name: "GoGoPass Plus" },
            status: "active",
            start_date: "2026-09-01T00:00:00.000Z",
            end_date: "2026-10-01T00:00:00.000Z",
            will_renew: true,
          },
          {
            _id: "m2",
            user_id: "u2",
            tier_id: "t1",
            status: "expired",
            start_date: "2026-01-01T00:00:00.000Z",
            end_date: "2026-02-01T00:00:00.000Z",
          },
        ],
        meta: { total: 2, page: 1, limit: 10, totalPages: 1 },
      },
    });

    const page = await getMembershipUsers({ page: 1, limit: 10 });

    expect(page.data).toEqual([
      {
        userId: "u1",
        userName: "anna",
        email: "a@example.com",
        tierId: "t1",
        tierName: "GoGoPass Plus",
        startDate: "2026-09-01T00:00:00.000Z",
        expiryDate: "2026-10-01T00:00:00.000Z",
        autoRenew: true,
        status: "active",
      },
      {
        userId: "u2",
        userName: "",
        email: "",
        tierId: "t1",
        tierName: "",
        startDate: "2026-01-01T00:00:00.000Z",
        expiryDate: "2026-02-01T00:00:00.000Z",
        autoRenew: false,
        status: "expired",
      },
    ]);
  });

  it("getMembershipUsers__given_a_source__then_keeps_who_manages_the_row", async () => {
    // The API changes or cancels only an admin row (#4212 review): the
    // redesign panel reads `source` to offer a RevenueCat row no change.
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          { _id: "m1", user_id: "u1", status: "active", source: "revenuecat" },
          { _id: "m2", user_id: "u2", status: "active", source: "admin" },
          { _id: "m3", user_id: "u3", status: "active", source: null },
        ],
        meta: { total: 3, page: 1, limit: 10, totalPages: 1 },
      },
    });

    const page = await getMembershipUsers({ page: 1, limit: 10 });

    expect(page.data.map((row) => row.source)).toEqual([
      "revenuecat",
      "admin",
      undefined,
    ]);
    expect("source" in page.data[2]).toBe(false);
  });

  it("getTrackingLinks__given_the_real_list_contract__then_maps_rows_and_forwards_filters", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          {
            _id: "d1",
            user_id: "68bf99fed9667685c1637607",
            email: "member@example.com",
            source: "involve_xtra_click",
            offer_id: 5116,
            offer_name: "Makro PRO TH - CPS",
            deeplink: "https://invol.co/abc",
            clicks: 2,
            last_click_at: "2026-09-28T02:42:10.000Z",
            createdAt: "2026-09-28T02:41:00.000Z",
            updatedAt: "2026-09-28T02:42:00.000Z",
          },
        ],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
    });

    const page = await getTrackingLinks({
      page: 1,
      limit: 20,
      search: "member",
      userId: "68bf99fed9667685c1637607",
    });

    const [url, config] = mockClient.get.mock.calls[0];
    expect(url).toBe("/admin/tracking-links");
    expect(Object.fromEntries(config.params)).toEqual({
      page: "1",
      limit: "20",
      search: "member",
      userId: "68bf99fed9667685c1637607",
    });
    expect(page).toMatchObject({ total: 1, page: 1, totalPages: 1 });
    expect(page.data).toEqual([
      {
        id: "d1",
        userId: "68bf99fed9667685c1637607",
        email: "member@example.com",
        source: "involve_xtra_click",
        offerId: 5116,
        offerName: "Makro PRO TH - CPS",
        deeplink: "https://invol.co/abc",
        clicks: 2,
        lastClickAt: "2026-09-28T02:42:10.000Z",
        createDate: "2026-09-28T02:41:00.000Z",
        updateDate: "2026-09-28T02:42:00.000Z",
      },
    ]);
  });

  it("getSubscriptions__given_missing_response_data__then_returns_empty_page", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await expect(
      getSubscriptions({ page: 3, limit: 10, search: "unknown" }),
    ).resolves.toEqual({
      data: [],
      page: 3,
      limit: 10,
      total: 0,
      totalPages: 0,
    });
  });

  it("getCreditScoreDetail__given_not_found__then_returns_null", async () => {
    mockClient.get.mockRejectedValueOnce({ status: 404 });

    await expect(getCreditScoreDetail("missing-user")).resolves.toBeNull();
  });

  it("getCreditScoreDetail__given_an_answer_without_a_user__then_returns_null (#4070)", async () => {
    mockClient.get.mockResolvedValueOnce({ data: { currentScore: 700 } });

    await expect(getCreditScoreDetail("u1")).resolves.toBeNull();
  });

  it("getCreditScoreAudit__given_missing_response_data__then_returns_empty_array", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await expect(getCreditScoreAudit("missing-user")).resolves.toEqual([]);
  });

  it("getCreditScoreAudit__given_the_api's_stored_rows__then_reads_their_own_field_names (#4070)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: [
        {
          _id: "a1",
          user_id: "u1",
          previous_score: 690,
          new_score: 700,
          previous_tier: "silver",
          new_tier: "silver",
          change_type: "manual_override",
          reason: "Goodwill",
          admin_id: "admin-7",
          createdAt: "2026-08-02T07:10:00.000Z",
        },
      ],
    });

    await expect(getCreditScoreAudit("u1")).resolves.toEqual([
      {
        adminId: "admin-7",
        adminLabel: "",
        adminRole: "",
        fromScore: 690,
        toScore: 700,
        reason: "Goodwill",
        timestamp: "2026-08-02T07:10:00.000Z",
      },
    ]);
  });

  it("getCreditScoreAudit__given_the_sample_data's_rows__then_keeps_them", async () => {
    const row = {
      adminId: "admin",
      fromScore: 668,
      toScore: 665,
      reason: "Fraud review",
      timestamp: "2026-06-11T02:32:00.000Z",
    };
    mockClient.get.mockResolvedValueOnce({ data: { data: [row] } });

    await expect(getCreditScoreAudit("u1")).resolves.toEqual([
      { ...row, adminLabel: "", adminRole: "" },
    ]);
  });

  it("getCreditScoreAudit__given_a_row_with_the_admin's_name_and_role__then_reads_them (#4070)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: [
        {
          _id: "a2",
          user_id: "u1",
          previous_score: 700,
          new_score: 720,
          change_type: "manual_override",
          reason: "goodwill",
          admin_id: "admin-7",
          admin_label: "nok.s",
          admin_role: "approver",
          createdAt: "2026-10-27T03:00:00.000Z",
        },
      ],
    });

    await expect(getCreditScoreAudit("u1")).resolves.toEqual([
      {
        adminId: "admin-7",
        adminLabel: "nok.s",
        adminRole: "approver",
        fromScore: 700,
        toScore: 720,
        reason: "goodwill",
        timestamp: "2026-10-27T03:00:00.000Z",
      },
    ]);
  });

  it("getMissingOrders__given_canonical_meta_page__then_returns_the_flat Admin page contract", async () => {
    const claim = {
      id: "claim-1",
      userId: "user-1",
      userName: "Claim Seeker",
      email: "seeker@example.com",
      phone: "+66812345678",
      merchantId: "offer-1",
      merchantName: "Example Store",
      offerSource: "involve",
      providerOfferId: 5031,
      orderId: "ORDER-9",
      orderAmount: 100,
      currency: "THB",
      purchaseDate: "2026-07-01T00:00:00.000Z",
      expectedCashback: null,
      overrideCashback: null,
      submittedDate: "2026-07-02T00:00:00.000Z",
      remarks: "Missing conversion",
      status: "pending",
      assignedTo: null,
      evidence: [],
      notes: [],
      resolutionNote: null,
      rejectionReason: null,
      resolvedAt: null,
      schemaVersion: 2,
    };
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [claim],
        meta: { total: 1, page: 2, limit: 10, totalPages: 1 },
      },
    });

    await expect(getMissingOrders({ page: 2, limit: 10 })).resolves.toEqual({
      data: [claim],
      total: 1,
      page: 2,
      limit: 10,
      totalPages: 1,
    });
  });

  it("getMissingOrders__given_a_member_and_a_status_list__then_forwards_both (#3481)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [],
        meta: { total: 0, page: 1, limit: 50, totalPages: 0 },
      },
    });

    await getMissingOrders({
      page: 1,
      limit: 50,
      userId: "507f1f77bcf86cd799439011",
      status: "pending,under_review",
    });

    const [, options] = mockClient.get.mock.calls[0] as [
      string,
      { params: URLSearchParams },
    ];
    expect(options.params.get("userId")).toBe("507f1f77bcf86cd799439011");
    expect(options.params.get("status")).toBe("pending,under_review");
  });

  it("getMissingOrders__given_a_partner_and_a_stage__then_forwards_both (#3502)", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      },
    });

    await getMissingOrders({
      page: 1,
      limit: 20,
      partner: "involve",
      stage: "paid",
    });

    const [, options] = mockClient.get.mock.calls[0] as [
      string,
      { params: URLSearchParams },
    ];
    expect(options.params.get("partner")).toBe("involve");
    expect(options.params.get("stage")).toBe("paid");
  });

  it("getMissingOrders__given_offerId__then_forwards_it_as_a_query_param", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [],
        meta: { total: 0, page: 1, limit: 10, totalPages: 0 },
      },
    });

    await getMissingOrders({
      page: 1,
      limit: 10,
      offerId: "507f1f77bcf86cd799439012",
    });

    const [, options] = mockClient.get.mock.calls[0] as [
      string,
      { params: URLSearchParams },
    ];
    expect(options.params.get("offerId")).toBe("507f1f77bcf86cd799439012");
  });

  it("missing-order mutations send the exact DTO fields accepted by Nest", async () => {
    mockClient.put.mockResolvedValueOnce({ data: { status: "under_review" } });
    mockClient.post.mockResolvedValueOnce({ data: { notes: [] } });

    await putMissingOrderSubmit("claim-1");
    await postMissingOrderNote("claim-1", "Requested provider confirmation");

    expect(mockClient.put).toHaveBeenCalledWith(
      "/admin/missing-orders/claim-1/submit",
      {},
    );
    // #3115: admin never approves or rejects a claim; the partner record does.
    // #3503: a submit is one-way and nobody is assigned a claim.
    expect(JSON.stringify(mockClient.put.mock.calls)).not.toMatch(
      /\/(approve|reject|unsubmit|assign)\b/,
    );
    expect(mockClient.post).toHaveBeenCalledWith(
      "/admin/missing-orders/claim-1/notes",
      { text: "Requested provider confirmation" },
    );
  });

  it("#3503 > has no call to undo a submit or assign a claim", async () => {
    const api = await import("./adminModulesApi");

    expect(api).not.toHaveProperty("putMissingOrderUnsubmit");
    expect(api).not.toHaveProperty("putMissingOrderAssign");
  });

  it("uses the real wallet detail and adjustment response contracts", async () => {
    const wallet = { userId: "user-1", status: "active" };
    const adjustment = { walletId: "user-1", amount: 25 };
    mockClient.get.mockResolvedValueOnce({
      data: { wallet, recentTransactions: [] },
    });
    mockClient.get.mockResolvedValueOnce({ data: { data: [adjustment] } });

    await expect(getWalletDetail("user-1")).resolves.toEqual({
      wallet,
      recentTransactions: [],
    });
    await expect(getWalletAdjustments("user-1")).resolves.toEqual([adjustment]);
  });

  it("sends a durable wallet command key and only whitelisted adjustment fields", async () => {
    mockClient.post.mockResolvedValueOnce({ data: { _id: "adjustment-1" } });

    await postWalletAdjust(
      "user-1",
      {
        type: "credit",
        amount: 25,
        currency: "THB",
        reason: "Reward",
      },
      "idem-adjust-1",
    );

    expect(mockClient.post).toHaveBeenCalledWith(
      "/admin/wallets/user-1/adjust",
      {
        type: "credit",
        amount: 25,
        currency: "THB",
        reason: "Reward",
      },
      { headers: { "Idempotency-Key": "idem-adjust-1" } },
    );
  });

  it("getMissingOrders__given_a_specific_API_failure__then_preserves_status_and_details", async () => {
    const failure = {
      status: 503,
      data: { message: "MissionOrder index unavailable" },
    };
    mockClient.get.mockRejectedValueOnce(failure);

    await expect(getMissingOrders({ page: 1, limit: 10 })).rejects.toBe(
      failure,
    );
  });

  it("getAffiliateCatalogCoverage__returns_the_sources_array", async () => {
    const sources = [
      {
        source: "involve",
        enabled: true,
        total: 191,
        approved: 191,
        pending_review: 0,
        rejected: 0,
        last_synced_at: "2026-09-01T12:00:44.000Z",
      },
    ];
    mockClient.get.mockResolvedValueOnce({ data: { sources } });

    await expect(getAffiliateCatalogCoverage()).resolves.toEqual(sources);
    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/affiliate/catalog-coverage",
    );
  });

  it("postAffiliateSyncOffers__posts_with_no_body__then_returns_the_receipt", async () => {
    const receipt = {
      providers: [
        { source: "involve", status: "upserted" as const, upserted: 268 },
        {
          source: "accesstrade",
          status: "skipped" as const,
          reason: "disabled",
        },
      ],
      pendingReviewAlerted: 77,
      coverage: [],
    };
    mockClient.post.mockResolvedValueOnce({ data: receipt });

    await expect(postAffiliateSyncOffers()).resolves.toEqual(receipt);
    expect(mockClient.post).toHaveBeenCalledWith(
      "/admin/affiliate/sync-offers",
    );
  });

  it("getStuckReservations__given_the_real_list_contract__then_returns_the_rows_array", async () => {
    const row = {
      reservation_id: "res-1",
      user_id: "user-1",
      offer_id: 5005,
      merchant_id: 103851,
      lease_expires_at: "2026-08-04T12:19:00.000Z",
      stuck_for_hours: 42.5,
      provider_status_code: null,
      has_deeplink: false,
      deeplink_evidence: "missing",
      clearable: true,
    };
    mockClient.get.mockResolvedValueOnce({ data: { rows: [row] } });

    await expect(getStuckReservations()).resolves.toEqual([row]);
    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/affiliate/stuck-reservations",
    );
  });

  it("postStuckReservationsClear__sends_the_exact_DTO__then_returns_cleared_and_refused", async () => {
    mockClient.post.mockResolvedValueOnce({
      data: {
        cleared: 1,
        refused: [{ reservation_id: "res-2", reason: "deeplink_exists" }],
      },
    });

    await expect(
      postStuckReservationsClear(["res-1", "res-2"]),
    ).resolves.toEqual({
      cleared: 1,
      refused: [{ reservation_id: "res-2", reason: "deeplink_exists" }],
    });
    expect(mockClient.post).toHaveBeenCalledWith(
      "/admin/affiliate/stuck-reservations/clear",
      { reservation_ids: ["res-1", "res-2"] },
    );
  });

  /**
   * The wire shape is the API's UpdateAuthProviderAvailabilityDto: a
   * platform-keyed matrix validated with forbidNonWhitelisted. The first
   * shipped client sent `{ changes: [...] }` and EVERY save died with 400
   * "property changes should not exist" — including legal ones. Verified
   * against production 2026-08-14; the API was crash-looping when this client
   * was written, so no integration run ever exercised the body.
   */
  it("patchAuthProviderAvailability__given_cell_changes__then_sends_the_platform_keyed_matrix", async () => {
    mockClient.patch.mockResolvedValueOnce({ data: { ios: { apple: true } } });

    await expect(
      patchAuthProviderAvailability([
        { platform: "ios", provider: "apple", enabled: true },
        { platform: "ios", provider: "google", enabled: true },
        { platform: "web", provider: "line", enabled: false },
      ]),
    ).resolves.toEqual({ ios: { apple: true } });

    expect(mockClient.patch).toHaveBeenCalledWith(
      "/admin/auth-provider-availability",
      {
        ios: { apple: true, google: true },
        web: { line: false },
      },
    );
  });

  it("getAuthProviderAvailability__given_market_VN__then_sends_market_query", async () => {
    mockClient.get.mockResolvedValueOnce({ data: { ios: { apple: true } } });

    await expect(getAuthProviderAvailability("VN")).resolves.toEqual({
      ios: { apple: true },
    });
    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/auth-provider-availability?market=VN",
    );
  });

  it("getAuthProviderAvailability__given_no_market__then_omits_query", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await expect(getAuthProviderAvailability()).resolves.toEqual({});
    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/auth-provider-availability",
    );
  });

  it("patchAuthProviderAvailability__given_market_VN__then_sends_market_query", async () => {
    mockClient.patch.mockResolvedValueOnce({ data: { ios: { apple: true } } });

    await expect(
      patchAuthProviderAvailability(
        [{ platform: "ios", provider: "apple", enabled: true }],
        "VN",
      ),
    ).resolves.toEqual({ ios: { apple: true } });

    expect(mockClient.patch).toHaveBeenCalledWith(
      "/admin/auth-provider-availability?market=VN",
      { ios: { apple: true } },
    );
  });

  it("authProviderAvailabilityQueryKey__keeps_base_distinct_from_a_country", () => {
    expect(authProviderAvailabilityQueryKey()).toEqual([
      "admin",
      "auth-provider-availability",
      "base",
    ]);
    expect(authProviderAvailabilityQueryKey("VN")).toEqual([
      "admin",
      "auth-provider-availability",
      "VN",
    ]);
    expect(authProviderAvailabilityQueryKey()).not.toEqual(
      authProviderAvailabilityQueryKey("VN"),
    );
  });

  /* #3672 — the masked detail and the evidence reach the claim queue. */
  it("getReferralClaims__given_a_held_report__then_maps_its_masked_detail_and_evidence", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: "c1",
            evidence: "route",
            masked: "friend•••",
            status: "unmatched",
          },
        ],
        total: 1,
      },
    });

    const result = await getReferralClaims({ status: "pending" });

    expect(result.items[0]).toMatchObject({
      claimantId: "",
      evidence: "route",
      masked: "friend•••",
      status: "unmatched",
    });
  });

  /* #3484 S2b — the money still waiting for the partner reaches the list beside earned. */
  it("getReferrals__given_a_bonus_waiting_for_the_partner__then_maps_pending_beside_earned", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [{ _id: "u-2", username: "Nok", earned: 96, pending: 25.5 }],
        meta: { total: 1 },
      },
    });

    const result = await getReferrals({});

    expect(result.data[0]).toMatchObject({ earned: 96, pending: 25.5 });
  });

  it("getUserReferralSummary__given_a_bonus_waiting_for_the_partner__then_maps_pending_in_the_totals", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        totals: { friends: 2, conversions: 2, earned: 32, pending: 64 },
        data: [],
        meta: {},
      },
    });

    const result = await getUserReferralSummary("u-1");

    expect(result.totals).toMatchObject({ earned: 32, pending: 64 });
  });

  /* A payout's state is read as sent, and a state the screen does not know is never paid. */
  it("getReferralPayouts__given_a_bonus_still_waiting__then_maps_its_state_and_never_reads_it_as_paid", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          { _id: "p1", state: "pending", bonus: 25.5 },
          { _id: "p2", state: "mystery", bonus: 1 },
        ],
        meta: { total: 2 },
      },
    });

    const result = await getReferralPayouts({});

    expect(result.data.map((row) => row.state)).toEqual(["pending", "pending"]);
  });

  /* #4195 BE-30b: the frame's state filter goes to the API as `state`, beside the other keys. */
  it("getReferralPayouts__given_a_state__then_sends_it_with_the_other_keys", async () => {
    mockClient.get.mockResolvedValueOnce({ data: { data: [], meta: {} } });

    await getReferralPayouts({ state: "not_paid", page: 2, search: "4419023" });

    const [path, config] = mockClient.get.mock.calls[0] as [
      string,
      { params: URLSearchParams },
    ];
    expect(path).toBe("/admin/referral-payouts");
    expect(config.params.toString()).toBe(
      "state=not_paid&page=2&search=4419023",
    );
  });

  /* #4361: each row keeps the currency the API read; an unknown one stays unknown, never THB. */
  it("getReferralPayouts__given_bonus_currencies__then_keeps_each_and_never_reads_an_unknown_one_as_THB", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          { _id: "p1", state: "paid", bonus: 1.5, bonus_currency: "USD" },
          { _id: "p2", state: "paid", bonus: 30.5, bonus_currency: null },
          { _id: "p3", state: "paid", bonus: 32, bonus_currency: "THB" },
          { _id: "p4", state: "paid", bonus: 4 },
        ],
        meta: { total: 4 },
      },
    });

    const result = await getReferralPayouts({});

    expect(result.data.map((row) => row.bonusCurrency)).toEqual([
      "USD",
      null,
      "THB",
      null,
    ]);
  });

  /* #4361: Bonus paid stays THB; other currencies and the unknown count are kept apart, never added. */
  it("getReferralInsights__given_bonuses_in_other_currencies__then_keeps_them_apart_from_bonusPaid", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        range: "all",
        currency: "THB",
        bonus_paid: 36.05,
        bonus_paid_other_currencies: [
          { currency: "EUR", count: 1, amount: 1.5 },
          { currency: "USD", count: 2, amount: 19.34 },
          // A line with no code keeps a blank code, never THB.
          { count: 1, amount: 2 },
        ],
        bonus_paid_currency_unknown: 1,
      },
    });

    const result = await getReferralInsights({ range: "all" });

    expect(result).toMatchObject({
      bonusPaid: 36.05,
      bonusPaidOtherCurrencies: [
        { currency: "EUR", count: 1, amount: 1.5 },
        { currency: "USD", count: 2, amount: 19.34 },
        { currency: "", count: 1, amount: 2 },
      ],
      bonusPaidCurrencyUnknown: 1,
    });
  });

  it("getReferralInsights__given_an_all_THB_answer__then_lists_nothing_apart", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: { range: "30d", currency: "THB", bonus_paid: 56.89 },
    });

    const result = await getReferralInsights({ range: "30d" });

    expect(result.bonusPaid).toBe(56.89);
    expect(result.bonusPaidOtherCurrencies).toEqual([]);
    expect(result.bonusPaidCurrencyUnknown).toBe(0);
  });

  /*
   * 18B (#4812, R119): a paid bonus the clawback took back stays paid; the API
   * says so in `taken_back`. Only "open" and "final" are read, and anything
   * else leaves the field absent, so a word the screen does not know never says
   * taken back.
   */
  const TAKEN_BACK_SENT: unknown[] = [
    "open",
    "final",
    "OPEN",
    " final",
    "closed",
    "",
    null,
    1,
    true,
    undefined,
  ];
  const TAKEN_BACK_READ = [
    "open",
    "final",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ];

  it("getReferralPayouts__given_taken_back__then_reads_only_open_or_final_and_leaves_anything_else_absent__R119", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: TAKEN_BACK_SENT.map((takenBack, index) => ({
          _id: `p${index}`,
          state: "paid",
          bonus: 32,
          bonus_currency: "THB",
          ...(takenBack === undefined ? {} : { taken_back: takenBack }),
        })),
        meta: { total: TAKEN_BACK_SENT.length },
      },
    });

    const result = await getReferralPayouts({});

    expect(result.data.map((row) => row.takenBack)).toEqual(TAKEN_BACK_READ);
    expect(result.data.map((row) => "takenBack" in row)).toEqual(
      TAKEN_BACK_READ.map((read) => read !== undefined),
    );
    // R119, display only: the row stays paid and its bonus stays whole.
    expect(result.data.map((row) => [row.state, row.bonus])).toEqual(
      TAKEN_BACK_SENT.map(() => ["paid", 32]),
    );
  });

  it("getReferralReceipt__given_taken_back_on_a_line__then_reads_only_open_or_final_and_keeps_the_totals_as_sent__R119", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        lines: TAKEN_BACK_SENT.map((takenBack, index) => ({
          conversion_id: String(4419000 + index),
          state: "paid",
          paid_at: "2026-10-30T02:00:00.000Z",
          friend_received: 214,
          percent: 15,
          bonus: 32,
          ...(takenBack === undefined ? {} : { taken_back: takenBack }),
        })),
        totals: {
          slots: 9,
          conversions: 10,
          friend_received: 2140,
          earned: 320,
        },
      },
    });

    const result = await getReferralReceipt("u-2");

    expect(mockClient.get).toHaveBeenCalledWith("/admin/referrals/u-2/receipt");
    expect(result.lines.map((line) => line.takenBack)).toEqual(TAKEN_BACK_READ);
    expect(result.lines.map((line) => "takenBack" in line)).toEqual(
      TAKEN_BACK_READ.map((read) => read !== undefined),
    );
    expect(result.lines.every((line) => line.state === "paid")).toBe(true);
    expect(result.totals).toEqual({
      slots: 9,
      conversions: 10,
      friendReceived: 2140,
      earned: 320,
    });
  });

  it("getReferralInsights__given_THB_bonuses_taken_back__then_reads_the_THB_count_and_keeps_bonusPaid_gross__R119", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        range: "30d",
        currency: "THB",
        bonus_paid: 340.5,
        bonus_paid_taken_back: 2,
      },
    });

    const result = await getReferralInsights({ range: "30d" });

    expect(result.bonusPaidTakenBack).toBe(2);
    expect(result.bonusPaid).toBe(340.5);
  });

  it("getReferralInsights__given_no_whole_THB_count_above_zero__then_leaves_bonusPaidTakenBack_absent__R119", async () => {
    for (const sent of [undefined, 0, -1, 1.5, "2", null, Number.NaN]) {
      mockClient.get.mockResolvedValueOnce({
        data: {
          range: "30d",
          currency: "THB",
          bonus_paid: 56.89,
          ...(sent === undefined ? {} : { bonus_paid_taken_back: sent }),
        },
      });

      const result = await getReferralInsights({ range: "30d" });

      expect("bonusPaidTakenBack" in result, String(sent)).toBe(false);
      expect(result.bonusPaid).toBe(56.89);
    }
  });

  /*
   * 18B (#4812, R119): each other currency's line says how many of its bonuses
   * were taken back in `taken_back_count`. Only a whole number, never below 0,
   * is read; anything else leaves it absent. The line's count and money stay
   * gross, and the THB count is its own.
   */
  it("getReferralInsights__given_taken_back_count_on_other_currencies__then_reads_only_whole_counts_and_keeps_each_line_gross__R119", async () => {
    const sent: unknown[] = [1, 0, 3, -1, 1.5, "2", null, undefined];
    mockClient.get.mockResolvedValueOnce({
      data: {
        range: "30d",
        currency: "THB",
        bonus_paid: 340.5,
        bonus_paid_other_currencies: sent.map((count, index) => ({
          currency: `C${index}`,
          count: 2,
          amount: 3.5,
          ...(count === undefined ? {} : { taken_back_count: count }),
        })),
      },
    });

    const result = await getReferralInsights({ range: "30d" });

    expect(
      result.bonusPaidOtherCurrencies.map((line) => line.takenBackCount),
    ).toEqual([1, 0, 3, undefined, undefined, undefined, undefined, undefined]);
    expect(
      result.bonusPaidOtherCurrencies.map((line) => "takenBackCount" in line),
    ).toEqual([true, true, true, false, false, false, false, false]);
    expect(
      result.bonusPaidOtherCurrencies.every(
        (line) => line.count === 2 && line.amount === 3.5,
      ),
    ).toBe(true);
    expect(result.bonusPaid).toBe(340.5);
    expect("bonusPaidTakenBack" in result).toBe(false);
  });

  it("decideReferralClaim__given_a_friend_found_by_hand__then_posts_friend_id", async () => {
    mockClient.post.mockResolvedValueOnce({
      data: { settled: true, status: "approved" },
    });

    await expect(
      decideReferralClaim("c1", {
        approve: true,
        friend_id: "507f1f77bcf86cd799439022",
      }),
    ).resolves.toEqual({ settled: true, status: "approved" });
    expect(mockClient.post).toHaveBeenCalledWith(
      "/admin/referral-claims/c1/decide",
      { approve: true, friend_id: "507f1f77bcf86cd799439022" },
    );
  });
});

/**
 * #5304: the classic Transactions page's two calls, sent and read as the API
 * does (the redesign's `transactionsApi.ts` already does both).
 */
describe("classic Transactions calls (#5304)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("putTransactionFlag__sends_the_type_the_flag_and_the_note_as_the_API_DTO_reads_them", async () => {
    mockClient.put.mockResolvedValueOnce({ data: { _id: "x" } });

    await expect(
      putTransactionFlag({
        id: "665f0c0ffee0000000000c01",
        type: "conversion",
        flagged: true,
        reason: "Member says it was cancelled",
      }),
    ).resolves.toEqual({ _id: "x" });
    expect(mockClient.put).toHaveBeenCalledWith(
      "/admin/transactions/665f0c0ffee0000000000c01/flag",
      {
        type: "conversion",
        flagged: true,
        reason: "Member says it was cancelled",
      },
    );
  });

  it("putTransactionFlag__given_a_withdrawal_and_an_id_that_is_not_plain__then_sends_its_type_with_the_id_encoded", async () => {
    mockClient.put.mockResolvedValueOnce({ data: {} });

    await putTransactionFlag({
      id: "a/b",
      type: "withdrawal",
      flagged: false,
      reason: "Checked with the bank",
    });
    expect(mockClient.put).toHaveBeenCalledWith(
      "/admin/transactions/a%2Fb/flag",
      { type: "withdrawal", flagged: false, reason: "Checked with the bank" },
    );
  });

  it("getTransactionExport__given_the_API_text_csv__then_that_text_without_a_byte_order_mark", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: "\uFEFF_id,type\n1,conversion",
    });

    await expect(getTransactionExport()).resolves.toBe(
      "_id,type\n1,conversion",
    );
    expect(mockClient.get).toHaveBeenCalledWith("/admin/transactions/export");
  });

  it("getTransactionExport__given_the_admin_mock_csv_object__then_its_text", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: { csv: "id,userId\ntx_1,u1" },
    });

    await expect(getTransactionExport()).resolves.toBe("id,userId\ntx_1,u1");
  });

  it("getTransactionExport__given_a_csv_object_that_starts_with_a_byte_order_mark__then_its_text_without_it_so_the_page_adds_only_one", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: { csv: "\uFEFFid,userId\ntx_1,u1" },
    });

    await expect(getTransactionExport()).resolves.toBe("id,userId\ntx_1,u1");
  });

  /**
   * `GET /admin/transactions/:id` as the API's `findOne` answers it: the
   * mapped row (`mapConversion` / `mapWithdrawal`) with the stored record as
   * `raw`. The window draws the flag from this answer through
   * `readFlagState`, so the adapter must keep every field it reads.
   */
  const CONVERSION_ID = "665f0c0ffee0000000000c01";
  const WITHDRAWAL_ID = "665f0c0ffee0000000000d01";

  it("getTransactionDetail__given_the_API_findOne_answer_for_a_held_conversion__then_keeps_what_the_flag_is_read_from", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        _id: CONVERSION_ID,
        type: "conversion",
        user_id: "665f0c0ffee0000000000001",
        amount: 120.5,
        currency: "THB",
        status: "quarantined",
        date: "2026-10-14T13:41:00.000Z",
        offer_name: "Shopee TH",
        flagged: true,
        admin_flag_reason: "Partner says this order was cancelled",
        raw: {
          _id: CONVERSION_ID,
          flagged: true,
          flag_reason: "amount_out_of_range",
          conversion_status: "quarantined",
        },
      },
    });

    const answer = await getTransactionDetail(CONVERSION_ID);

    expect(mockClient.get).toHaveBeenCalledWith(
      `/admin/transactions/${CONVERSION_ID}`,
    );
    expect(answer).toMatchObject({
      _id: CONVERSION_ID,
      id: CONVERSION_ID,
      type: "conversion",
      currency: "THB",
      amount: 120.5,
      flagged: true,
      isFlagged: true,
      merchantName: "Shopee TH",
      raw: { flag_reason: "amount_out_of_range" },
    });
    expect(readFlagState(answer, CONVERSION_ID)).toEqual({
      flagged: true,
      note: "Partner says this order was cancelled",
      systemHold: "quarantined",
      systemReason: "amount_out_of_range",
    });
  });

  it("getTransactionDetail__given_the_API_findOne_answer_for_a_token_withdrawal_an_admin_flagged__then_reads_its_flag_and_money", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        _id: WITHDRAWAL_ID,
        type: "withdrawal",
        user_id: "665f0c0ffee0000000000001",
        amount: 10.555555,
        currency: "USDT",
        status: "pending",
        date: "2026-10-14T13:41:00.000Z",
        flagged: true,
        admin_flag_reason: "Member says the bank never paid it",
        rejection_code: null,
        raw: { _id: WITHDRAWAL_ID, flagged: true, amount_total: 10.555555 },
      },
    });

    const answer = await getTransactionDetail(WITHDRAWAL_ID);

    expect(answer).toMatchObject({
      type: "withdrawal",
      currency: "USDT",
      amount: 10.555555,
    });
    expect(readFlagState(answer, WITHDRAWAL_ID)).toEqual({
      flagged: true,
      note: "Member says the bank never paid it",
      systemHold: "none",
      systemReason: null,
    });
  });

  it("getTransactionDetail__given_an_id_that_is_not_plain__then_asks_for_it_encoded", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await getTransactionDetail("a/b");

    expect(mockClient.get).toHaveBeenCalledWith("/admin/transactions/a%2Fb");
  });

  it("getTransactionExport__given_no_file_in_the_answer__then_fails_never_an_empty_file", async () => {
    mockClient.get.mockResolvedValueOnce({ data: { ok: true } });

    await expect(getTransactionExport()).rejects.toThrow(
      "The server sent no file.",
    );
  });
});
