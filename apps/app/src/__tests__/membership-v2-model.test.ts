import { describe, expect, it } from "vitest";

import type { GoGoPassValuePreview } from "@gogocash/contracts";

import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import { translateCopy } from "@mobile/i18n/messages";
import type {
  MembershipStoreOffering,
  MembershipStorePlan,
} from "@mobile/screens/v2/membership/membershipOffering";
import {
  formatLikeStorePrice,
  resolveAnnualSavingsMicros,
  resolveMembershipActiveCopy,
  resolveMembershipBenefitLines,
  resolveMembershipChromeGate,
  resolveMembershipErrorNotice,
  resolveMembershipPlanPresentation,
  resolveMembershipPlatform,
  resolveMembershipStateCopy,
  resolveMembershipValueCard,
  resolveMembershipView,
  type MembershipViewInput,
} from "@mobile/screens/v2/membership/membershipPaywallModel";

/** Same passthrough as the render harness: English, placeholders filled. */
const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? english.replace(/\{([a-zA-Z0-9_]+)\}/g, (token, key: string) =>
        values[key] === undefined ? token : String(values[key]),
      )
    : english;

const NOW = new Date("2026-09-27T05:00:00.000Z");

function plan(overrides: Partial<MembershipStorePlan> = {}): MembershipStorePlan {
  return {
    currencyCode: "THB",
    period: "monthly",
    priceMicros: 49_000_000,
    priceString: "฿49.00",
    productId: "gogopass_monthly_thb_v2",
    trial: null,
    ...overrides,
  };
}

const MONTHLY = plan();
const ANNUAL = plan({
  period: "annual",
  priceMicros: 490_000_000,
  priceString: "฿490.00",
  productId: "gogopass_annual_thb_v2",
});
const OFFERING: MembershipStoreOffering = { annual: ANNUAL, monthly: MONTHLY };
const TRIAL = { period: { iso: "P1M", unit: "M" as const, value: 1 } };

function status(overrides: Partial<GoGoPassSubscriptionStatus> = {}): GoGoPassSubscriptionStatus {
  return {
    allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
    appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    enabled: true,
    entitlementId: "gogopass",
    isActive: false,
    status: "none",
    ...overrides,
  };
}

function input(overrides: Partial<MembershipViewInput> = {}): MembershipViewInput {
  return {
    canPurchase: true,
    chromeGate: "live",
    inLineMiniApp: false,
    now: NOW.getTime(),
    offering: { kind: "ready", offering: OFFERING },
    phase: "ready",
    platform: "ios",
    status: status(),
    supportsManageSubscription: true,
    unavailableReason: null,
    ...overrides,
  };
}

describe("membership v2 > platform", () => {
  it("maps Platform.OS onto the contract's client platforms", () => {
    expect(resolveMembershipPlatform("ios")).toBe("ios");
    expect(resolveMembershipPlatform("android")).toBe("android");
    expect(resolveMembershipPlatform("web")).toBe("web");
    expect(resolveMembershipPlatform("windows")).toBe("web");
  });
});

describe("membership v2 > which state the paywall shows", () => {
  it("shows a skeleton while the status loads", () => {
    expect(resolveMembershipView(input({ phase: "loading", status: null })).kind).toBe(
      "loading",
    );
  });

  it("shows a retryable error when the status could not be read", () => {
    expect(
      resolveMembershipView(
        input({ canPurchase: false, phase: "error", status: null, unavailableReason: "status_error" }),
      ).kind,
    ).toBe("status_error");
  });

  it("offers checkout with store prices once the member is admitted", () => {
    expect(resolveMembershipView(input())).toEqual({ kind: "purchasable", offering: OFFERING });
  });

  it("keeps the plan card up while the store sheet is open", () => {
    expect(
      resolveMembershipView(
        input({ canPurchase: false, phase: "purchasing", unavailableReason: "operation_in_progress" }),
      ).kind,
    ).toBe("purchasable");
  });

  it("waits for the store offering before pricing anything", () => {
    expect(resolveMembershipView(input({ offering: { kind: "loading" } })).kind).toBe(
      "offering_loading",
    );
    expect(resolveMembershipView(input({ offering: { kind: "idle" } })).kind).toBe(
      "offering_loading",
    );
  });

  it("says the store is unavailable when the offering fails or has no allowlisted plan", () => {
    expect(resolveMembershipView(input({ offering: { kind: "error" } })).kind).toBe(
      "store_unavailable",
    );
    expect(
      resolveMembershipView(
        input({ offering: { kind: "ready", offering: { annual: null, monthly: null } } }),
      ).kind,
    ).toBe("store_unavailable");
  });

  it("after a failed store operation, leaves the explanation to the error notice", () => {
    const view = resolveMembershipView(
      input({ canPurchase: false, phase: "error", unavailableReason: "status_error" }),
    );
    expect(view).toEqual({ kind: "operation_error" });
    expect(resolveMembershipStateCopy({ locale: "en", tc, view })).toBeNull();
  });

  it("fails closed without a store SDK key", () => {
    expect(
      resolveMembershipView(input({ canPurchase: false, unavailableReason: "sdk_unconfigured" }))
        .kind,
    ).toBe("checkout_unavailable");
  });

  it("never offers checkout inside the LINE MINI App", () => {
    expect(resolveMembershipView(input({ inLineMiniApp: true })).kind).toBe(
      "not_available_here",
    );
  });

  it("app-chrome gate > closes checkout for a non-member while feature.gogopass is not live", () => {
    // Brief section 9 / rollout: the app-chrome gate is the runtime hide, the
    // country gate and the 10% cohort gate, so a deep link cannot bypass it.
    expect(resolveMembershipView(input({ chromeGate: "hidden" }))).toEqual({
      kind: "blocked",
      opensAt: null,
      reason: "unavailable",
    });
    expect(
      resolveMembershipView(input({ chromeGate: "hidden", phase: "purchasing" })).kind,
    ).toBe("blocked");
  });

  it("app-chrome gate > waits for the market's answer before pricing checkout", () => {
    expect(resolveMembershipView(input({ chromeGate: "pending" })).kind).toBe("offering_loading");
    // A closed state the server already decided does not wait on chrome.
    expect(
      resolveMembershipView(
        input({
          canPurchase: false,
          chromeGate: "pending",
          status: status({ admissionReason: "not_in_region", purchaseBlockedReason: "tier_unavailable" }),
          unavailableReason: "billing_unavailable",
        }),
      ).kind,
    ).toBe("not_in_region");
  });

  it("app-chrome gate > reads hidden at once (last-good) and live only once settled", () => {
    expect(resolveMembershipChromeGate({ gogopass: "hidden", settled: false })).toBe("hidden");
    expect(resolveMembershipChromeGate({ gogopass: "hidden", settled: true })).toBe("hidden");
    expect(resolveMembershipChromeGate({ gogopass: "live", settled: false })).toBe("pending");
    expect(resolveMembershipChromeGate({ gogopass: "live", settled: true })).toBe("live");
  });

  it("app-chrome gate > a settled market with no answer (failed fetch, no last good) is closed", () => {
    // The compiled default is "live"; it must never open checkout on its own.
    expect(resolveMembershipChromeGate({ gogopass: null, settled: true })).toBe("hidden");
    expect(resolveMembershipChromeGate({ gogopass: null, settled: false })).toBe("pending");
  });

  it.each([
    ["not_in_region", { kind: "not_in_region" }],
    ["terms_required", { kind: "terms_required" }],
    ["sales_closed", { kind: "blocked", opensAt: null, reason: "sales_closed" }],
    ["pilot_capacity_reached", { kind: "blocked", opensAt: null, reason: "pilot_full" }],
    [
      "purchase_reconciliation_pending",
      { kind: "blocked", opensAt: null, reason: "reconciling" },
    ],
    ["pilot_not_invited", { kind: "blocked", opensAt: null, reason: "unavailable" }],
    ["quest_incompatible", { kind: "blocked", opensAt: null, reason: "unavailable" }],
    ["unavailable", { kind: "blocked", opensAt: null, reason: "unavailable" }],
  ] as const)("admission reason %s decides the closed state", (reason, expected) => {
    expect(
      resolveMembershipView(
        input({
          canPurchase: false,
          status: status({ admissionReason: reason, purchaseBlockedReason: "tier_unavailable" }),
          unavailableReason: "billing_unavailable",
        }),
      ),
    ).toEqual(expected);
  });

  it("points a member subscribed on another store to that store", () => {
    expect(
      resolveMembershipView(
        input({
          canPurchase: false,
          status: status({ admissionReason: "already_active_other_store", store: "PLAY_STORE" }),
          unavailableReason: "billing_unavailable",
        }),
      ),
    ).toEqual({ kind: "active_elsewhere", store: "play_store" });
  });

  it("shows the opening date when sign-ups are scheduled", () => {
    expect(
      resolveMembershipView(
        input({
          canPurchase: false,
          status: status({
            admissionReason: "purchase_not_open",
            purchaseOpensAt: "2026-10-01T00:00:00+07:00",
          }),
          unavailableReason: "launch_scheduled",
        }),
      ),
    ).toEqual({ kind: "blocked", opensAt: "2026-10-01T00:00:00+07:00", reason: "not_open" });
  });

  it("reads the legacy blocked reason from a server that predates admissionReason", () => {
    expect(
      resolveMembershipView(
        input({
          canPurchase: false,
          status: status({ purchaseBlockedReason: "pilot_capacity_reached" }),
          unavailableReason: "pilot_closed",
        }),
      ),
    ).toEqual({ kind: "blocked", opensAt: null, reason: "pilot_full" });
  });
});

describe("membership v2 > the manage view for an active member", () => {
  const active = (overrides: Partial<GoGoPassSubscriptionStatus> = {}) =>
    status({
      benefits: {
        active: true,
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 2,
      },
      currentPeriodEnd: "2026-10-27T05:00:00.000Z",
      isActive: true,
      managementUrl: "https://apps.apple.com/account/subscriptions",
      periodType: "normal",
      status: "active",
      store: "app_store",
      willRenew: true,
      ...overrides,
    });

  it("opens the Customer Center when the subscription belongs to this store", () => {
    const view = resolveMembershipView(
      input({ canPurchase: false, status: active(), unavailableReason: "already_active" }),
    );
    expect(view).toMatchObject({
      benefitsReady: true,
      billingIssue: false,
      endsAt: null,
      kind: "active",
      manage: "customer_center",
      renewsAt: "2026-10-27T05:00:00.000Z",
      store: "app_store",
      trialEndsAt: null,
    });
  });

  it("sends a web subscriber to the Web Billing manage page", () => {
    const view = resolveMembershipView(
      input({
        canPurchase: false,
        platform: "web",
        status: active({ managementUrl: "https://pay.rev.cat/manage/abc", store: "rc_billing" }),
        supportsManageSubscription: false,
        unavailableReason: "already_active",
      }),
    );
    expect(view).toMatchObject({
      kind: "active",
      manage: "management_url",
      managementUrl: "https://pay.rev.cat/manage/abc",
    });
  });

  it("does not offer an in-app manage button for another platform's store", () => {
    const view = resolveMembershipView(
      input({
        canPurchase: false,
        platform: "android",
        status: active(),
        unavailableReason: "already_active",
      }),
    );
    expect(view).toMatchObject({ kind: "active", manage: "other_store", store: "app_store" });
  });

  it("reports trial end, auto-renew off, billing issues and paused benefits from the server", () => {
    const trial = resolveMembershipView(
      input({ canPurchase: false, status: active({ periodType: "trial" }) }),
    );
    expect(trial).toMatchObject({ renewsAt: null, trialEndsAt: "2026-10-27T05:00:00.000Z" });

    const cancelled = resolveMembershipView(
      input({ canPurchase: false, status: active({ willRenew: false }) }),
    );
    expect(cancelled).toMatchObject({ endsAt: "2026-10-27T05:00:00.000Z", renewsAt: null });

    const billingIssue = resolveMembershipView(
      input({ canPurchase: false, status: active({ billingIssue: true }) }),
    );
    expect(billingIssue).toMatchObject({ billingIssue: true });

    const paused = resolveMembershipView(
      input({
        canPurchase: false,
        status: active({
          benefits: {
            active: false,
            questBoostPercent: 20,
            ratingBoostPercent: 20,
            withdrawFeeWaiverCapThb: 20,
            withdrawFeeWaiversPerMonth: 2,
          },
        }),
      }),
    );
    expect(paused).toMatchObject({ benefitsReady: false });
  });

  describe("benefits off while active: verification pause or not applied", () => {
    const benefitsOff = {
      active: false,
      questBoostPercent: 20,
      ratingBoostPercent: 20,
      withdrawFeeWaiverCapThb: 20,
      withdrawFeeWaiversPerMonth: 2,
    };
    const view = (overrides: Partial<GoGoPassSubscriptionStatus>) => {
      const resolved = resolveMembershipView(
        input({ canPurchase: false, status: active(overrides), unavailableReason: "already_active" }),
      );
      if (resolved.kind !== "active") throw new Error("expected the active view");
      return resolved;
    };
    const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
    const PAUSED =
      "Benefits are paused while we verify your membership. No new benefit will be spent until verification succeeds.";
    const NOT_APPLIED =
      "Your GoGoPass subscription is active. Its benefits don't apply to this account (for example, a store test account).";

    it("benefits on: no pause", () => {
      expect(view({ lastVerifiedAt: minutesAgo(1) })).toMatchObject({
        benefitsPause: null,
        benefitsReady: true,
      });
    });

    it("verified just now yet benefits off (App Review sandbox): not applied, never 'verifying'", () => {
      const reviewer = view({ benefits: benefitsOff, lastVerifiedAt: minutesAgo(1) });
      expect(reviewer).toMatchObject({ benefitsPause: "not_applied", benefitsReady: false });
      const copy = resolveMembershipActiveCopy({ justActivated: true, locale: "en", tc, view: reviewer });
      expect(copy.lines).toContain(NOT_APPLIED);
      expect(copy.lines).not.toContain(PAUSED);
      // The welcome promises no waiver the account will not get.
      expect(copy.welcome).toBe("Welcome to GoGoPass! Your subscription is active.");
      expect(copy.chip).toEqual({ label: "Active", tone: "success" });
    });

    it("verification older than the server's 24h freshness, or missing: the verification pause", () => {
      for (const lastVerifiedAt of [minutesAgo(25 * 60), undefined]) {
        const stale = view({ benefits: benefitsOff, lastVerifiedAt });
        expect(stale).toMatchObject({ benefitsPause: "verification", benefitsReady: false });
        const copy = resolveMembershipActiveCopy({ justActivated: false, locale: "en", tc, view: stale });
        expect(copy.lines).toContain(PAUSED);
        expect(copy.lines).not.toContain(NOT_APPLIED);
      }
    });

    it("a status with no benefits summary (older API) is treated as the verification pause", () => {
      expect(view({ benefits: undefined, lastVerifiedAt: minutesAgo(1) })).toMatchObject({
        benefitsPause: "verification",
      });
    });

    /*
     * Verify-review finding: the server now turns `benefits.active` off for a
     * trial its trial policy grants nothing (2+ net refunds, trial benefits
     * switched off). That must read as a plain fact about the trial, never as
     * "ready", a store test account or a verification to wait out.
     */
    const TRIAL_NOT_APPLIED = "GoGoPass benefits don't apply during this free trial.";
    const READY = "Your GoGoPass benefits are ready.";

    it("a free trial verified just now with benefits off: a neutral trial line, no status check, never 'ready'", () => {
      const trial = view({
        benefits: benefitsOff,
        lastVerifiedAt: minutesAgo(1),
        periodType: "trial",
        trialFeeWaiverAllowance: 0,
      });
      expect(trial).toMatchObject({
        benefitsPause: "trial",
        benefitsReady: false,
        trialEndsAt: "2026-10-27T05:00:00.000Z",
        trialWaiver: null,
      });
      const copy = resolveMembershipActiveCopy({ justActivated: true, locale: "en", tc, view: trial });
      expect(copy.lines).toEqual([
        "Your free trial ends on 27 Oct 2026.",
        TRIAL_NOT_APPLIED,
      ]);
      for (const line of [PAUSED, NOT_APPLIED, READY]) expect(copy.lines).not.toContain(line);
      // The welcome promises no waiver the trial will not get.
      expect(copy.welcome).toBe("Welcome to GoGoPass! Your subscription is active.");
      expect(copy.chip).toEqual({ label: "Free trial", tone: "info" });
    });

    it("a free trial with a stale verification keeps the verification pause and its status check", () => {
      const stale = view({
        benefits: benefitsOff,
        lastVerifiedAt: minutesAgo(25 * 60),
        periodType: "trial",
      });
      expect(stale).toMatchObject({ benefitsPause: "verification" });
    });

    it("a free trial whose benefits are on still says they are ready", () => {
      const live = view({ lastVerifiedAt: minutesAgo(1), periodType: "trial", trialFeeWaiverAllowance: 1 });
      expect(live).toMatchObject({ benefitsPause: null, benefitsReady: true });
      const copy = resolveMembershipActiveCopy({ justActivated: false, locale: "en", tc, view: live });
      expect(copy.lines).toContain(READY);
      expect(copy.lines).not.toContain(TRIAL_NOT_APPLIED);
    });

    it("the trial line reaches Thai and Vietnamese", () => {
      expect(translateCopy(TRIAL_NOT_APPLIED, "th")).toBe(
        "สิทธิประโยชน์ GoGoPass ไม่มีผลในช่วงทดลองใช้ฟรีนี้",
      );
      expect(translateCopy(TRIAL_NOT_APPLIED, "vi")).toBe(
        "Quyền lợi GoGoPass không áp dụng trong thời gian dùng thử miễn phí này.",
      );
    });
  });

  it("an active member is never shown checkout, even inside LINE", () => {
    expect(
      resolveMembershipView(input({ inLineMiniApp: true, status: active() })).kind,
    ).toBe("active");
  });

  it("an active member always reaches the manage view, whatever the app-chrome gate says", () => {
    for (const chromeGate of ["hidden", "pending"] as const) {
      expect(
        resolveMembershipView(
          input({ canPurchase: false, chromeGate, status: active(), unavailableReason: "already_active" }),
        ).kind,
      ).toBe("active");
    }
  });

  it.each(["ios", "android"] as const)(
    "never links a Web Billing subscriber out from %s (no steering)",
    (platform) => {
      const view = resolveMembershipView(
        input({
          canPurchase: false,
          platform,
          status: active({ managementUrl: "https://pay.rev.cat/manage/abc", store: "rc_billing" }),
          supportsManageSubscription: true,
          unavailableReason: "already_active",
        }),
      );
      expect(view).toMatchObject({ kind: "active", manage: "web_elsewhere", managementUrl: null });
      if (view.kind !== "active") throw new Error("expected the active view");
      const copy = resolveMembershipActiveCopy({ justActivated: false, locale: "en", tc, view });
      expect(copy.otherStoreNote).toBe(
        "You're already subscribed on another platform. Manage it there.",
      );
      expect(JSON.stringify(copy)).not.toMatch(/Manage subscription|website|pay\.rev\.cat/);
    },
  );

  it.each(["ios", "android"] as const)(
    "keeps a Web Billing billing issue store-neutral on %s, with no pointer to the web page",
    (platform) => {
      const view = resolveMembershipView(
        input({
          canPurchase: false,
          platform,
          status: active({
            billingIssue: true,
            managementUrl: "https://pay.rev.cat/manage/abc",
            store: "rc_billing",
          }),
          unavailableReason: "already_active",
        }),
      );
      if (view.kind !== "active") throw new Error("expected the active view");
      const { lines } = resolveMembershipActiveCopy({ justActivated: false, locale: "en", tc, view });
      expect(lines).toContain(
        "We couldn't renew your membership. Update your payment to keep your benefits.",
      );
      expect(lines.join(" ")).not.toContain("Manage subscription");
    },
  );

  it("on the web, a Web Billing billing issue still points at Manage subscription", () => {
    const view = resolveMembershipView(
      input({
        canPurchase: false,
        platform: "web",
        status: active({
          billingIssue: true,
          managementUrl: "https://pay.rev.cat/manage/abc",
          store: "rc_billing",
        }),
        supportsManageSubscription: false,
        unavailableReason: "already_active",
      }),
    );
    if (view.kind !== "active") throw new Error("expected the active view");
    expect(
      resolveMembershipActiveCopy({ justActivated: false, locale: "en", tc, view }).lines,
    ).toContain(
      "We couldn't renew your GoGoPass. Update your payment from Manage subscription to keep your benefits.",
    );
  });

  it("states a trial member's fee waiver only from the server's trial allowance", () => {
    const lines = (overrides: Partial<GoGoPassSubscriptionStatus>) => {
      const view = resolveMembershipView(
        input({ canPurchase: false, status: active(overrides), unavailableReason: "already_active" }),
      );
      if (view.kind !== "active") throw new Error("expected the active view");
      return resolveMembershipActiveCopy({ justActivated: false, locale: "en", tc, view }).lines;
    };
    const note =
      "Your free trial includes up to 1 withdrawal-fee waiver (one per payout bank account), up to ฿20. From your first paid month you get 2 a month.";
    expect(lines({ periodType: "trial", trialFeeWaiverAllowance: 1 })).toContain(note);
    // Used, barred (refund flag, review sandbox) or not sent: no promise.
    expect(lines({ periodType: "trial", trialFeeWaiverAllowance: 0 })).not.toContain(note);
    expect(lines({ periodType: "trial" })).not.toContain(note);
    // A count this line cannot state exactly (policy `full`) is not rounded to 1.
    expect(lines({ periodType: "trial", trialFeeWaiverAllowance: 2 })).not.toContain(note);
    expect(lines({ periodType: "normal", trialFeeWaiverAllowance: 1 })).not.toContain(note);
  });

  it("writes the manage view lines in the member's terms", () => {
    const copy = (
      overrides: Partial<GoGoPassSubscriptionStatus>,
      platform: MembershipViewInput["platform"] = "ios",
    ) => {
      const view = resolveMembershipView(
        input({ canPurchase: false, platform, status: active(overrides) }),
      );
      if (view.kind !== "active") throw new Error("expected the active view");
      return resolveMembershipActiveCopy({ justActivated: false, locale: "en", tc, view });
    };
    expect(copy({}).lines).toContain("Renews on 27 Oct 2026.");
    expect(copy({ periodType: "trial" }).lines).toContain("Your free trial ends on 27 Oct 2026.");
    expect(copy({ willRenew: false }).lines).toContain(
      "Auto-renew is off. Your benefits continue until 27 Oct 2026.",
    );
    expect(copy({ billingIssue: true }).chip).toEqual({ label: "Payment issue", tone: "pending" });
    expect(copy({ billingIssue: true }).lines).toContain(
      "We couldn't renew your GoGoPass. Update your payment in App Store to keep your benefits.",
    );
    expect(copy({}, "android").otherStoreNote).toBe(
      "You're subscribed through App Store. Manage it there.",
    );
  });
});

describe("membership v2 > plan card, disclosure and CTA", () => {
  const present = (
    overrides: Partial<Parameters<typeof resolveMembershipPlanPresentation>[0]> = {},
  ) =>
    resolveMembershipPlanPresentation({
      benefits: undefined,
      locale: "en",
      now: NOW,
      offering: OFFERING,
      platform: "ios",
      reminderEnabled: false,
      requested: "monthly",
      tc,
      ...overrides,
    });

  it("prices the requested period with the store string and discloses auto-renewal", () => {
    const monthly = present();
    expect(monthly).toMatchObject({
      ctaLabel: "Subscribe · ฿49.00/month",
      periodLabel: "per month",
      periods: ["monthly", "annual"],
      priceAccessibilityLabel: "฿49.00 per month",
      priceLabel: "฿49.00",
      savingsLabel: null,
      selected: "monthly",
      timeline: null,
      trialBenefitNote: null,
      benefitsNote: null,
    });
    expect(monthly?.disclosure).toBe(
      "฿49.00/month. Renews automatically every month until you cancel. Cancel anytime in your App Store subscriptions, at least 24 hours before renewal.",
    );
  });

  it("follows the store when it changes the price (no literals)", () => {
    const repriced = present({
      offering: { annual: null, monthly: plan({ priceMicros: 59_000_000, priceString: "฿59.00" }) },
    });
    expect(repriced?.ctaLabel).toBe("Subscribe · ฿59.00/month");
    expect(repriced?.periods).toEqual(["monthly"]);
  });

  it("yearly > shows the saving against 12 monthly payments from store prices", () => {
    const annual = present({ requested: "annual" });
    expect(annual).toMatchObject({
      ctaLabel: "Subscribe · ฿490.00/year",
      periodLabel: "per year",
      priceLabel: "฿490.00",
      savingsLabel: "Save ฿98.00 vs 12 monthly payments",
    });
    expect(annual?.disclosure).toBe(
      "฿490.00/year. Renews automatically every year until you cancel. Cancel anytime in your App Store subscriptions, at least 24 hours before renewal.",
    );
  });

  it("yearly > hides the saving unless it is positive and in one currency", () => {
    expect(
      present({
        offering: { annual: ANNUAL, monthly: plan({ currencyCode: "USD" }) },
        requested: "annual",
      })?.savingsLabel,
    ).toBeNull();
    expect(
      present({
        offering: { annual: plan({ ...ANNUAL, priceMicros: 600_000_000 }), monthly: MONTHLY },
        requested: "annual",
      })?.savingsLabel,
    ).toBeNull();
  });

  it("falls back to the plan the store actually offers", () => {
    const onlyAnnual = present({ offering: { annual: ANNUAL, monthly: null } });
    expect(onlyAnnual?.selected).toBe("annual");
    expect(onlyAnnual?.periods).toEqual(["annual"]);
    expect(present({ offering: { annual: null, monthly: null } })).toBeNull();
  });

  it("trial > uses the store's trial length in the disclosure, CTA and timeline", () => {
    const trial = present({
      benefits: {
        active: false,
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 2,
      },
      offering: { annual: ANNUAL, monthly: plan({ trial: TRIAL }) },
      platform: "android",
    });
    expect(trial?.ctaLabel).toBe("Start free month");
    expect(trial?.disclosure).toBe(
      "Free for 1 month, then ฿49.00/month. Renews automatically every month until you cancel. Cancel at least 24 hours before renewal in your Google Play subscriptions.",
    );
    expect(trial?.timeline).toEqual([
      { what: "Your free month starts", when: "Today" },
      { what: "฿49.00/month starts", when: "27 Oct 2026" },
    ]);
    // The server sends no trial allowance to a non-member, so no waiver count
    // is promised on the paywall (shared contract decision).
    expect(trial?.trialBenefitNote).toBeNull();
  });

  it("trial > states the trial fee waiver only when the server grants exactly one", () => {
    const benefits = {
      active: false,
      questBoostPercent: 20,
      ratingBoostPercent: 20,
      withdrawFeeWaiverCapThb: 20,
      withdrawFeeWaiversPerMonth: 2,
    };
    const offering = { annual: ANNUAL, monthly: plan({ trial: TRIAL }) };
    expect(present({ benefits, offering, trialFeeWaiverAllowance: 1 })?.trialBenefitNote).toBe(
      "Your free trial includes up to 1 withdrawal-fee waiver (one per payout bank account), up to ฿20. From your first paid month you get 2 a month.",
    );
    for (const trialFeeWaiverAllowance of [undefined, 0, 2]) {
      expect(
        present({ benefits, offering, trialFeeWaiverAllowance })?.trialBenefitNote,
      ).toBeNull();
    }
    // No store trial: never a trial note, whatever the status says.
    expect(present({ benefits, trialFeeWaiverAllowance: 1 })?.trialBenefitNote).toBeNull();
  });

  it("trial > says the monthly benefit list is for paid months, and only when a trial is offered", () => {
    const trial = present({ offering: { annual: ANNUAL, monthly: plan({ trial: TRIAL }) } });
    expect(trial?.benefitsNote).toBe("Monthly benefits start with your first paid month.");
    // The annual plan here has no store trial: no note for it.
    expect(
      present({ offering: { annual: ANNUAL, monthly: plan({ trial: TRIAL }) }, requested: "annual" })
        ?.benefitsNote,
    ).toBeNull();
    expect(present()?.benefitsNote).toBeNull();
  });

  it("trial > adds the reminder step only once the reminder ships", () => {
    const trial = present({
      offering: { annual: ANNUAL, monthly: plan({ trial: TRIAL }) },
      reminderEnabled: true,
    });
    expect(trial?.timeline).toEqual([
      { what: "Your free month starts", when: "Today" },
      { what: "We'll remind you before your trial ends", when: "24 Oct 2026" },
      { what: "฿49.00/month starts", when: "27 Oct 2026" },
    ]);
  });

  it("trial > a non-monthly trial says free trial, and web points at Manage subscription", () => {
    const week = present({
      offering: {
        annual: ANNUAL,
        monthly: plan({ trial: { period: { iso: "P7D", unit: "D", value: 7 } } }),
      },
      platform: "web",
    });
    expect(week?.ctaLabel).toBe("Start free trial");
    expect(week?.disclosure).toBe(
      "Free for 7 days, then ฿49.00/month. Renews automatically every month until you cancel. Cancel anytime from Manage subscription.",
    );
    expect(week?.timeline?.[0]).toEqual({ what: "Your free trial starts", when: "Today" });
  });
});

describe("membership v2 > formatting a store amount like the store does", () => {
  it("keeps the store's symbol, position, separators and decimals", () => {
    expect(formatLikeStorePrice("฿49.00", 49_000_000, 98_000_000)).toBe("฿98.00");
    expect(formatLikeStorePrice("฿49", 49_000_000, 98_000_000)).toBe("฿98");
    expect(formatLikeStorePrice("THB 49.00", 49_000_000, 1_234_500_000)).toBe("THB 1,234.50");
    expect(formatLikeStorePrice("49,00 ฿", 49_000_000, 98_000_000)).toBe("98,00 ฿");
  });

  it("returns null rather than guess when the template does not match the price", () => {
    expect(formatLikeStorePrice("฿4 9", 1_000_000, 98_000_000)).toBeNull();
    expect(formatLikeStorePrice("Free", 49_000_000, 98_000_000)).toBeNull();
    expect(formatLikeStorePrice("฿49", 49_000_000, 98_500_000)).toBeNull();
  });

  it("computes the annual saving in integer micro-units", () => {
    expect(resolveAnnualSavingsMicros(MONTHLY, ANNUAL)).toBe(98_000_000);
    expect(resolveAnnualSavingsMicros(MONTHLY, plan({ ...ANNUAL, priceMicros: 588_000_000 }))).toBeNull();
    expect(resolveAnnualSavingsMicros(null, ANNUAL)).toBeNull();
  });
});

describe("membership v2 > benefits with their caps", () => {
  it("states the caps from server config", () => {
    expect(
      resolveMembershipBenefitLines(tc, {
        active: false,
        questBoostPercent: 25,
        ratingBoostPercent: 15,
        withdrawFeeWaiverCapThb: 30,
        withdrawFeeWaiversPerMonth: 3,
      }),
    ).toEqual([
      "3 withdrawal-fee waivers a month, up to ฿30 each (Thai baht withdrawals)",
      "+25% points on eligible Quests",
      "+15% boost on My Rating Score",
    ]);
  });

  it("uses the published defaults when the status omits benefits, and a singular for one waiver", () => {
    expect(resolveMembershipBenefitLines(tc, undefined)[0]).toBe(
      "2 withdrawal-fee waivers a month, up to ฿20 each (Thai baht withdrawals)",
    );
    expect(
      resolveMembershipBenefitLines(tc, {
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 1,
      })[0],
    ).toBe("1 withdrawal-fee waiver a month, up to ฿20 (Thai baht withdrawals)");
  });
});

describe("membership v2 > personal value card (truthful savings only)", () => {
  // The shared contract's parsed shape (slice A5), exactly as the hook hands it over.
  const preview: GoGoPassValuePreview = {
    currency: "THB",
    questAwardCount: 3,
    questBonusPoints: 340,
    windowDays: 90,
    windowEndAt: "2026-09-27T00:00:00.000Z",
    windowStartAt: "2026-06-29T00:00:00.000Z",
    withdrawFeeSavingsSatang: 6_000,
    withdrawFeeWaiverCount: 3,
  };

  it("states the member's real 90-day history without extrapolating", () => {
    expect(resolveMembershipValueCard({ monthly: MONTHLY, preview, tc })).toEqual({
      aboveMonthlyPrice: null,
      footnote: "Based on your past activity; future savings depend on how you use GoGoCash.",
      sentence:
        "In the last 90 days GoGoPass would have saved you ฿60 in withdrawal fees and added 340 Quest points.",
    });
  });

  it("hides the card with no value, too little history, or a malformed preview", () => {
    for (const bad of [
      null,
      { ...preview, questBonusPoints: 0, withdrawFeeSavingsSatang: 0 },
      { ...preview, windowDays: 29 },
      { ...preview, withdrawFeeSavingsSatang: 60.5 },
      { ...preview, questBonusPoints: -1 },
    ]) {
      expect(resolveMembershipValueCard({ monthly: MONTHLY, preview: bad, tc })).toBeNull();
    }
  });

  it("never adds points to baht: each side is stated on its own", () => {
    expect(
      resolveMembershipValueCard({
        monthly: MONTHLY,
        preview: { ...preview, questBonusPoints: 0 },
        tc,
      })?.sentence,
    ).toBe("In the last 90 days GoGoPass would have saved you ฿60 in withdrawal fees.");
    expect(
      resolveMembershipValueCard({
        monthly: MONTHLY,
        preview: { ...preview, withdrawFeeSavingsSatang: 0 },
        tc,
      })?.sentence,
    ).toBe("In the last 90 days GoGoPass would have added 340 Quest points.");
  });

  it("compares with the monthly price only when the monthly average reaches it", () => {
    const atPrice = { ...preview, withdrawFeeSavingsSatang: 14_700 };
    expect(
      resolveMembershipValueCard({ monthly: MONTHLY, preview: atPrice, tc })?.aboveMonthlyPrice,
    ).toBe("That's more than the ฿49.00 monthly price.");
    expect(
      resolveMembershipValueCard({
        monthly: MONTHLY,
        preview: { ...atPrice, withdrawFeeSavingsSatang: 14_699 },
        tc,
      })?.aboveMonthlyPrice,
    ).toBeNull();
    expect(
      resolveMembershipValueCard({ monthly: null, preview: atPrice, tc })?.aboveMonthlyPrice,
    ).toBeNull();
  });
});

describe("membership v2 > notices", () => {
  it("a cancelled store sheet gets a neutral line, no nag and no code", () => {
    expect(resolveMembershipErrorNotice(tc, "purchase_cancelled", "purchase")).toEqual({
      code: null,
      message: "Purchase cancelled. You can try again whenever you're ready.",
      offerStatusCheck: false,
      tone: "neutral",
    });
  });

  it("a pending Play payment says it will activate when it clears", () => {
    expect(resolveMembershipErrorNotice(tc, "payment_pending", "purchase")).toMatchObject({
      message: "Payment pending. We'll activate GoGoPass when it clears.",
      offerStatusCheck: true,
    });
  });

  it("an unconfirmed store outcome asks for a status check and shows its code", () => {
    expect(resolveMembershipErrorNotice(tc, "purchase_failed", "purchase")).toMatchObject({
      code: "purchase_failed",
      offerStatusCheck: true,
    });
  });

  it("a restore that finds nothing does not claim the store charged the member", () => {
    expect(resolveMembershipErrorNotice(tc, "entitlement_pending", "restore")).toMatchObject({
      message: "No active GoGoPass purchase was found to restore.",
      offerStatusCheck: false,
    });
  });

  it("writes each closed state with its remedy", () => {
    expect(resolveMembershipStateCopy({ locale: "en", tc, view: { kind: "terms_required" } }))
      .toMatchObject({ action: "review_terms" });
    expect(resolveMembershipStateCopy({ locale: "en", tc, view: { kind: "store_unavailable" } }))
      .toMatchObject({ action: "retry_offering" });
    expect(resolveMembershipStateCopy({ locale: "en", tc, view: { kind: "status_error" } }))
      .toMatchObject({ action: "retry_status" });
    expect(
      resolveMembershipStateCopy({
        locale: "en",
        tc,
        view: { kind: "blocked", opensAt: null, reason: "reconciling" },
      }),
    ).toMatchObject({ action: "check_status" });
    expect(
      resolveMembershipStateCopy({
        locale: "en",
        tc,
        view: { kind: "blocked", opensAt: "2026-10-01T00:00:00+07:00", reason: "not_open" },
      })?.message,
    ).toBe("GoGoPass sign-ups open on 1 Oct 2026.");
    expect(
      resolveMembershipStateCopy({
        locale: "en",
        tc,
        view: { kind: "active_elsewhere", store: "play_store" },
      })?.message,
    ).toBe("You're already subscribed through Google Play. Manage it there.");
  });
});
