import { describe, expect, it } from "vitest";

import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import type {
  MembershipStoreOffering,
  MembershipStorePlan,
} from "@mobile/screens/v2/membership/membershipOffering";
import type { MembershipOfferingState } from "@mobile/screens/v2/membership/membershipPaywallModel";
import {
  resolveMembershipPlanChange,
  resolveMembershipPlanChangeErrorNotice,
  resolveMembershipPlanChangeOutcomeNotice,
  shouldLoadMembershipPlanChangeOffering,
  type MembershipPlanChangeInput,
} from "@mobile/screens/v2/membership/membershipPlanChangeModel";

/*
 * Slice B3 (brief section 6): what the manage view offers an active member
 * who wants to switch between monthly and yearly, and what the confirm sheet
 * says before the store sheet opens. Pure: server status + store offering.
 */

const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? english.replace(/\{([a-zA-Z0-9_]+)\}/g, (token, key: string) =>
        values[key] === undefined ? token : String(values[key]),
      )
    : english;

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
const READY: MembershipOfferingState = { kind: "ready", offering: OFFERING };

function active(overrides: Partial<GoGoPassSubscriptionStatus> = {}): GoGoPassSubscriptionStatus {
  return {
    allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
    appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    currentPeriodEnd: "2026-10-27T05:00:00.000Z",
    enabled: true,
    entitlementId: "gogopass",
    isActive: true,
    periodType: "normal",
    planChange: { allowed: true },
    productId: "gogopass_monthly_thb_v2",
    status: "active",
    store: "play_store",
    willRenew: true,
    ...overrides,
  };
}

function input(overrides: Partial<MembershipPlanChangeInput> = {}): MembershipPlanChangeInput {
  return {
    locale: "en",
    manageAvailable: true,
    offering: READY,
    platform: "android",
    status: active(),
    supportsPlanChange: true,
    tc,
    ...overrides,
  };
}

describe("resolveMembershipPlanChange > offer", () => {
  it("offers monthly -> yearly on Google Play with the store price, the saving and the Play proration terms", () => {
    const view = resolveMembershipPlanChange(input());
    expect(view).toEqual({
      actionLabel: "Switch to yearly · ฿490.00/year",
      confirm: {
        cancelLabel: "Keep monthly",
        confirmLabel: "Switch to yearly · ฿490.00/year",
        direction: "upgrade",
        disclosure:
          "฿490.00/year. Renews automatically every year until you cancel. Cancel anytime in your Google Play subscriptions, at least 24 hours before renewal.",
        lines: [
          "Your yearly plan starts today. Google Play credits the unused time on your monthly plan toward it and shows your next charge date before you confirm.",
        ],
        target: "annual",
        title: "Switch to yearly?",
      },
      currentLine: "Your plan: Monthly",
      kind: "offer",
      savingsLabel: "Save ฿98.00 vs 12 monthly payments",
    });
  });

  it("says the App Store charges today and credits the unused time", () => {
    const view = resolveMembershipPlanChange(
      input({ platform: "ios", status: active({ store: "app_store" }) }),
    );
    expect(view.kind === "offer" && view.confirm.lines).toEqual([
      "You'll be charged ฿490.00 today. Your monthly plan ends now and the App Store credits you for the unused time.",
    ]);
    expect(view.kind === "offer" && view.confirm.disclosure).toContain("App Store subscriptions");
  });

  it("warns that an upgrade during the free month ends the trial", () => {
    const ios = resolveMembershipPlanChange(
      input({ platform: "ios", status: active({ periodType: "trial", store: "app_store" }) }),
    );
    expect(ios.kind === "offer" && ios.confirm.lines).toEqual([
      "This ends your free trial.",
      "You'll be charged ฿490.00 today.",
    ]);
    const android = resolveMembershipPlanChange(input({ status: active({ periodType: "trial" }) }));
    expect(android.kind === "offer" && android.confirm.lines).toEqual([
      "This ends your free trial.",
      "Your yearly plan starts today. Google Play shows the amount and date of your first charge before you confirm.",
    ]);
  });

  it("offers yearly -> monthly as a switch at the renewal date, with no saving line", () => {
    const view = resolveMembershipPlanChange(
      input({ status: active({ productId: "gogopass_annual_thb_v2" }) }),
    );
    expect(view).toMatchObject({
      actionLabel: "Switch to monthly · ฿49.00/month",
      confirm: {
        cancelLabel: "Keep yearly",
        confirmLabel: "Switch to monthly",
        direction: "downgrade",
        disclosure:
          "฿49.00/month. Renews automatically every month until you cancel. Cancel anytime in your Google Play subscriptions, at least 24 hours before renewal.",
        lines: [
          "You keep your yearly plan until 27 Oct 2026. Your monthly plan starts after that.",
        ],
        target: "monthly",
        title: "Switch to monthly?",
      },
      currentLine: "Your plan: Yearly",
      savingsLabel: null,
    });
  });

  it("keeps the downgrade honest during a yearly trial and without a known date", () => {
    const trial = resolveMembershipPlanChange(
      input({ status: active({ periodType: "trial", productId: "gogopass_annual_thb_v2" }) }),
    );
    expect(trial.kind === "offer" && trial.confirm.lines).toEqual([
      "Your free trial continues until 27 Oct 2026. Your monthly plan starts after that.",
    ]);
    const noDate = resolveMembershipPlanChange(
      input({
        status: active({ currentPeriodEnd: undefined, productId: "gogopass_annual_thb_v2" }),
      }),
    );
    expect(noDate.kind === "offer" && noDate.confirm.lines).toEqual([
      "You keep your yearly plan until your next renewal. Your monthly plan starts after that.",
    ]);
  });

  it("matches a Play product reported with its base plan on one side only", () => {
    const view = resolveMembershipPlanChange(
      input({ status: active({ productId: "gogopass_monthly_thb_v2:monthly" }) }),
    );
    expect(view.kind).toBe("offer");
  });
});

describe("resolveMembershipPlanChange > blocked and hidden", () => {
  it.each([
    ["the flag or store client is off", { supportsPlanChange: false }],
    ["the member is not active", { status: active({ isActive: false }) }],
    ["there is no status", { status: null }],
    ["the store offering has not loaded", { offering: { kind: "loading" } as const }],
    ["the store offering failed", { offering: { kind: "error" } as const }],
    ["the server does not allow a change (billing issue)", { status: active({ billingIssue: true, planChange: { allowed: false } }) }],
    ["the server says nothing about plan change", { status: active({ planChange: undefined }) }],
    ["the subscription is a promotional grant", { status: active({ store: "promotional" }) }],
    ["the target plan is missing from the offering", { offering: { kind: "ready", offering: { annual: null, monthly: MONTHLY } } as const }],
  ] as const)("hides the switch when %s", (_label, overrides) => {
    expect(resolveMembershipPlanChange(input(overrides as Partial<MembershipPlanChangeInput>))).toEqual({
      kind: "hidden",
    });
  });

  it("names the other platform's store instead of offering a switch", () => {
    expect(resolveMembershipPlanChange(input({ status: active({ store: "app_store" }) }))).toEqual({
      kind: "note",
      line: "Switch between monthly and yearly in App Store.",
    });
  });

  it.each(["android", "ios"] as const)(
    "offers a Web Billing subscriber on %s no switch and no pointer to the web page (no steering)",
    (platform) => {
      expect(
        resolveMembershipPlanChange(input({ platform, status: active({ store: "rc_billing" }) })),
      ).toEqual({ kind: "hidden" });
      expect(
        resolveMembershipPlanChange(input({ platform, status: active({ store: "stripe" }) })),
      ).toEqual({ kind: "hidden" });
    },
  );

  it("on the web, points a Web Billing subscriber at Manage subscription", () => {
    expect(
      resolveMembershipPlanChange(
        input({ platform: "web", status: active({ store: "rc_billing" }) }),
      ),
    ).toEqual({
      kind: "note",
      line: "Switch between monthly and yearly from Manage subscription.",
    });
    expect(
      resolveMembershipPlanChange(
        input({ manageAvailable: false, platform: "web", status: active({ store: "rc_billing" }) }),
      ),
    ).toEqual({ kind: "hidden" });
  });

  it("sends a product the offering does not carry (legacy SKU) to Manage subscription", () => {
    expect(
      resolveMembershipPlanChange(input({ status: active({ productId: "gogopass_monthly_thb" }) })),
    ).toEqual({ kind: "note", line: "To switch plans, use Manage subscription." });
    expect(
      resolveMembershipPlanChange(
        input({ manageAvailable: false, status: active({ productId: "gogopass_monthly_thb" }) }),
      ),
    ).toEqual({ kind: "hidden" });
  });

  it("refuses to guess when the status product matches both plans", () => {
    const view = resolveMembershipPlanChange(
      input({
        offering: {
          kind: "ready",
          offering: {
            annual: { ...ANNUAL, productId: "gogopass:annual" },
            monthly: { ...MONTHLY, productId: "gogopass:monthly" },
          },
        },
        status: active({ productId: "gogopass" }),
      }),
    );
    expect(view).toEqual({ kind: "note", line: "To switch plans, use Manage subscription." });
  });

  it("shows a switch the store already scheduled instead of offering another", () => {
    const status = active({
      planChange: {
        allowed: false,
        effectiveAt: "2026-10-27T05:00:00.000Z",
        pendingProductId: "gogopass_monthly_thb_v2",
      },
      productId: "gogopass_annual_thb_v2",
    });
    expect(resolveMembershipPlanChange(input({ status }))).toEqual({
      kind: "note",
      line: "Switches to monthly on 27 Oct 2026.",
    });
    expect(resolveMembershipPlanChange(input({ offering: { kind: "idle" }, status }))).toEqual({
      kind: "note",
      line: "Your plan change takes effect on 27 Oct 2026.",
    });
  });
});

describe("shouldLoadMembershipPlanChangeOffering", () => {
  it("loads prices only for an active member who can switch in this store", () => {
    const base = { platform: "android" as const, supportsPlanChange: true };
    expect(shouldLoadMembershipPlanChangeOffering({ ...base, status: active() })).toBe(true);
    expect(
      shouldLoadMembershipPlanChangeOffering({
        ...base,
        status: active({
          planChange: {
            allowed: false,
            effectiveAt: "2026-10-27T05:00:00.000Z",
            pendingProductId: "gogopass_monthly_thb_v2",
          },
        }),
      }),
    ).toBe(true);
    expect(shouldLoadMembershipPlanChangeOffering({ ...base, supportsPlanChange: false, status: active() })).toBe(false);
    expect(shouldLoadMembershipPlanChangeOffering({ ...base, status: active({ store: "app_store" }) })).toBe(false);
    expect(shouldLoadMembershipPlanChangeOffering({ ...base, status: active({ planChange: { allowed: false } }) })).toBe(false);
    expect(shouldLoadMembershipPlanChangeOffering({ ...base, status: active({ isActive: false }) })).toBe(false);
  });
});

describe("plan change notices", () => {
  it("reports each store answer in plain words", () => {
    const status = active({ productId: "gogopass_annual_thb_v2" });
    expect(
      resolveMembershipPlanChangeOutcomeNotice({ locale: "en", outcome: "changed", status, target: "annual", tc }),
    ).toEqual({ code: null, message: "You're now on the yearly plan.", offerStatusCheck: false, tone: "neutral" });
    expect(
      resolveMembershipPlanChangeOutcomeNotice({ locale: "en", outcome: "scheduled", status, target: "monthly", tc }),
    ).toMatchObject({ message: "Your plan switches to monthly on 27 Oct 2026." });
    expect(
      resolveMembershipPlanChangeOutcomeNotice({
        locale: "en",
        outcome: "scheduled",
        status: active({ currentPeriodEnd: undefined }),
        target: "monthly",
        tc,
      }),
    ).toMatchObject({ message: "Your plan switches to monthly at your next renewal." });
    expect(
      resolveMembershipPlanChangeOutcomeNotice({ locale: "en", outcome: "confirming", status, target: "annual", tc }),
    ).toEqual({
      code: null,
      message: "The store accepted your plan change. We're still confirming it. Check membership status in a moment.",
      offerStatusCheck: true,
      tone: "warning",
    });
    expect(
      resolveMembershipPlanChangeOutcomeNotice({ locale: "en", outcome: "cancelled", status, target: "annual", tc }),
    ).toEqual({
      code: null,
      message: "Plan change cancelled. Your current plan stays the same.",
      offerStatusCheck: false,
      tone: "neutral",
    });
  });

  it("prefers the server's scheduled date over the period end", () => {
    const status = active({
      planChange: {
        allowed: false,
        effectiveAt: "2026-11-02T05:00:00.000Z",
        pendingProductId: "gogopass_monthly_thb_v2",
      },
    });
    expect(
      resolveMembershipPlanChangeOutcomeNotice({ locale: "en", outcome: "scheduled", status, target: "monthly", tc })
        .message,
    ).toBe("Your plan switches to monthly on 2 Nov 2026.");
  });

  it.each([
    ["payment_pending", { code: null, message: "Payment pending. We'll switch your plan when it clears.", offerStatusCheck: true, tone: "warning" }],
    ["plan_change_elsewhere", { code: null, message: "This subscription is managed in another store. Change your plan there.", offerStatusCheck: false, tone: "neutral" }],
    ["plan_unchanged", { code: null, message: "You're already on this plan.", offerStatusCheck: false, tone: "neutral" }],
    ["plan_change_unavailable", { code: "plan_change_unavailable", message: "Plan changes aren't available for this subscription right now.", offerStatusCheck: false, tone: "neutral" }],
    ["package_mismatch", { code: "package_mismatch", message: "We couldn't load this plan from the store. Please try again.", offerStatusCheck: false, tone: "danger" }],
    ["purchase_failed", { code: "purchase_failed", message: "We couldn't confirm whether the store changed your plan. Check membership status before trying again.", offerStatusCheck: true, tone: "danger" }],
    ["identity_unavailable", { code: "identity_unavailable", message: "Could not change your plan. Please try again.", offerStatusCheck: false, tone: "danger" }],
  ] as const)("explains %s", (code, expected) => {
    expect(resolveMembershipPlanChangeErrorNotice(tc, code)).toEqual(expected);
  });

  it("has nothing to say without an error", () => {
    expect(resolveMembershipPlanChangeErrorNotice(tc, null)).toBeNull();
  });
});
