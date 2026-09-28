import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";
import {
  isMeGoGoPassCardNavigable,
  resolveMeGoGoPassTarget,
  resolveMeGoGoPassView,
  toGoGoPassClientPlatform,
  type MeGoGoPassView,
} from "@mobile/screens/v2/me/meV2Model";
import {
  resolveCustomerServices,
  withoutGoGoPassInLineMiniApp,
} from "@mobile/navigation/customerServiceRegistry";
import { resolveAppChrome } from "@gogocash/contracts";

/*
 * Brief section 2, Me card: promo and not-available-in-region (hidden) for
 * non-members; trial, active, billing issue, cancelled-still-active and a
 * 30-day win-back for members. Every state comes from the billing status
 * only: no price, no invented savings, no trial promise.
 */

const NOW = Date.parse("2026-09-27T05:00:00.000Z");
const DAY = 86_400_000;
const FUTURE = "2026-10-27T05:00:00.000Z";

const BENEFITS = {
  active: true,
  questBoostPercent: 20,
  ratingBoostPercent: 20,
  withdrawFeeWaiverCapThb: 20,
  withdrawFeeWaiversPerMonth: 2,
};

const MEMBER: GoGoPassSubscriptionStatusResponse = {
  enabled: true,
  status: "active",
  isActive: true,
  appUserId: "user-1",
  entitlementId: "gogopass",
  allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
  benefits: BENEFITS,
  billingIssue: false,
  currentPeriodEnd: FUTURE,
  productId: "gogopass_monthly_thb_v2",
  store: "app_store",
  managementUrl: "https://apps.apple.com/account/subscriptions",
  periodType: "normal",
  planChange: { allowed: true },
  willRenew: true,
  enrollment: { enrollmentOpen: false, maxMembers: 100 },
};

const NON_MEMBER: GoGoPassSubscriptionStatusResponse = {
  enabled: true,
  status: "none",
  isActive: false,
  appUserId: "user-1",
  entitlementId: "gogopass",
  allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
  benefits: { ...BENEFITS, active: false },
  enrollment: { enrollmentOpen: true, maxMembers: 100 },
};

function view(
  data: GoGoPassSubscriptionStatusResponse,
  platform: "ios" | "android" | "web" | null = "ios",
): MeGoGoPassView {
  return resolveMeGoGoPassView({ visible: true, state: "ready", data, platform, now: NOW });
}

describe("Me GoGoPass card: member states", () => {
  it("active: renews line from willRenew + currentPeriodEnd, benefit lines while benefits apply", () => {
    expect(view(MEMBER)).toEqual({
      kind: "active",
      benefits: [
        {
          template: "Up to ฿{cap} off {count} withdrawals each membership month",
          values: { cap: "20", count: "2" },
        },
        { template: "{percent}% boost for GoGoQuest", values: { percent: "20" } },
      ],
      renewsIso: FUTURE,
      pendingChangeIso: null,
    });
  });

  it("active: a store-deferred plan change replaces the renew line with its own date", () => {
    const effectiveAt = "2027-01-01T00:00:00.000Z";
    const result = view({
      ...MEMBER,
      planChange: { allowed: false, pendingProductId: "gogopass_monthly_thb_v2", effectiveAt },
    });
    expect(result).toMatchObject({ kind: "active", pendingChangeIso: effectiveAt });
  });

  it("active: no renew line when the API does not say whether it renews", () => {
    const { willRenew: _omit, ...unknownRenewal } = MEMBER;
    expect(view(unknownRenewal)).toMatchObject({ kind: "active", renewsIso: null });
  });

  it("trial: shows the trial end date and no benefit lines (trial benefits follow the server's trial policy)", () => {
    expect(view({ ...MEMBER, periodType: "trial" })).toEqual({ kind: "trial", endsIso: FUTURE });
    expect(view({ ...MEMBER, periodType: "trial", currentPeriodEnd: undefined })).toEqual({
      kind: "trial",
      endsIso: null,
    });
  });

  it("an intro period is a paid period: active, never trial", () => {
    expect(view({ ...MEMBER, periodType: "intro" }).kind).toBe("active");
  });

  it("cancelled-still-active: benefits continue until the period end, with a Resubscribe path", () => {
    expect(view({ ...MEMBER, willRenew: false })).toEqual({ kind: "cancelled", endsIso: FUTURE });
    // Cancelling during the free trial is the same state: benefits run to the end.
    expect(view({ ...MEMBER, periodType: "trial", willRenew: false })).toEqual({
      kind: "cancelled",
      endsIso: FUTURE,
    });
    expect(resolveMeGoGoPassTarget(view({ ...MEMBER, willRenew: false }))).toEqual({
      kind: "route",
      href: "/membership",
    });
  });

  it("billing issue wins over every other member state and names the store", () => {
    const issue = { ...MEMBER, billingIssue: true, willRenew: false, periodType: "trial" as const };
    expect(view(issue)).toEqual({
      kind: "billingIssue",
      store: "app_store",
      manageUrl: "https://apps.apple.com/account/subscriptions",
    });
    expect(view({ ...issue, store: "play_store", managementUrl: undefined }, "android")).toEqual({
      kind: "billingIssue",
      store: "play_store",
      manageUrl: null,
    });
    expect(view({ ...issue, store: "promotional" })).toMatchObject({ store: null, manageUrl: null });
  });

  it("billing issue opens the store's own page only on that store's platform", () => {
    const issue = { ...MEMBER, billingIssue: true };
    // Same store: fix it directly.
    expect(resolveMeGoGoPassTarget(view(issue, "ios"))).toEqual({
      kind: "external",
      url: "https://apps.apple.com/account/subscriptions",
    });
    // Other platform: the manage view explains where to fix it.
    expect(resolveMeGoGoPassTarget(view(issue, "android"))).toEqual({
      kind: "route",
      href: "/membership",
    });
    // A web subscriber is never linked out from a native app (no steering).
    const web = { ...issue, store: "rc_billing", managementUrl: "https://billing.example.com/manage" };
    expect(resolveMeGoGoPassTarget(view(web, "ios"))).toEqual({ kind: "route", href: "/membership" });
    expect(resolveMeGoGoPassTarget(view(web, "web"))).toEqual({
      kind: "external",
      url: "https://billing.example.com/manage",
    });
    expect(view(web, "web")).toMatchObject({ store: "web" });
    // Unknown platform: never an external link.
    expect(resolveMeGoGoPassTarget(view(issue, null))).toEqual({ kind: "route", href: "/membership" });
  });

  it("never links out to an unsafe management URL", () => {
    const issue = { ...MEMBER, billingIssue: true, managementUrl: "http://apps.apple.com/x" };
    expect(view(issue)).toMatchObject({ kind: "billingIssue", manageUrl: null });
  });
});

describe("Me GoGoPass card: non-member states", () => {
  it("promo when admitted and enrollment is open; no price and one benefit line", () => {
    expect(view(NON_MEMBER)).toEqual({
      kind: "promo",
      benefits: [
        {
          template: "Up to ฿{cap} off {count} withdrawals each membership month",
          values: { cap: "20", count: "2" },
        },
      ],
    });
  });

  it("not available in the member's region: hidden", () => {
    expect(
      view({ ...NON_MEMBER, admissionReason: "not_in_region", purchaseBlockedReason: "tier_unavailable" })
        .kind,
    ).toBe("hidden");
  });

  it.each([
    "sales_closed",
    "already_active_other_store",
    "unavailable",
    "pilot_not_invited",
    "pilot_capacity_reached",
    "purchase_not_open",
    "quest_incompatible",
    "manual_membership_conflict",
    "purchase_reconciliation_pending",
    "tier_unavailable",
  ] as const)("admission blocked by %s: hidden, never a dead-end promo", (admissionReason) => {
    expect(view({ ...NON_MEMBER, admissionReason }).kind).toBe("hidden");
  });

  it("terms re-acceptance happens on the paywall, so the promo still shows", () => {
    expect(view({ ...NON_MEMBER, admissionReason: "terms_required" }).kind).toBe("promo");
  });

  it("an older server with only the legacy blocked reason stays hidden", () => {
    expect(view({ ...NON_MEMBER, purchaseBlockedReason: "pilot_not_invited" }).kind).toBe("hidden");
  });

  it("closed enrollment with no reason fails closed", () => {
    expect(view({ ...NON_MEMBER, enrollment: { enrollmentOpen: false, maxMembers: 100 } }).kind).toBe(
      "hidden",
    );
    const { enrollment: _omit, ...noEnrollment } = NON_MEMBER;
    expect(view(noEnrollment).kind).toBe("hidden");
  });
});

describe("Me GoGoPass card: 30-day win-back", () => {
  const expired = (daysAgo: number): GoGoPassSubscriptionStatusResponse => ({
    ...NON_MEMBER,
    status: "expired",
    currentPeriodEnd: new Date(NOW - daysAgo * DAY).toISOString(),
  });

  it("an expiry in the last 30 days is a win-back with the end date and no trial", () => {
    const result = view(expired(3));
    expect(result).toEqual({
      kind: "winback",
      endedIso: new Date(NOW - 3 * DAY).toISOString(),
      benefits: [
        {
          template: "Up to ฿{cap} off {count} withdrawals each membership month",
          values: { cap: "20", count: "2" },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/trial/i);
    expect(view(expired(30)).kind).toBe("winback");
  });

  it("after 30 days the member is an ordinary non-member again", () => {
    expect(view(expired(31)).kind).toBe("promo");
  });

  it("win-back follows admission like the promo", () => {
    expect(view({ ...expired(3), admissionReason: "not_in_region" }).kind).toBe("hidden");
    expect(view({ ...expired(3), admissionReason: "sales_closed" }).kind).toBe("hidden");
  });

  it("an expired row with a future or missing end date is not a win-back", () => {
    expect(view({ ...expired(3), currentPeriodEnd: FUTURE }).kind).toBe("promo");
    expect(view({ ...expired(3), currentPeriodEnd: undefined }).kind).toBe("promo");
  });
});

describe("Me GoGoPass card: navigation and reachability", () => {
  it("every navigable state opens /membership; hidden and error open nothing", () => {
    const states: MeGoGoPassView[] = [
      view(MEMBER),
      view({ ...MEMBER, periodType: "trial" }),
      view({ ...MEMBER, willRenew: false }),
      view(NON_MEMBER),
      view({ ...NON_MEMBER, status: "expired", currentPeriodEnd: new Date(NOW - DAY).toISOString() }),
      { kind: "loading" },
    ];
    for (const state of states) {
      expect(resolveMeGoGoPassTarget(state), state.kind).toEqual({ kind: "route", href: "/membership" });
      expect(isMeGoGoPassCardNavigable(state), state.kind).toBe(true);
    }
    expect(resolveMeGoGoPassTarget({ kind: "hidden" })).toBeNull();
    expect(resolveMeGoGoPassTarget({ kind: "error" })).toBeNull();
  });

  it("a card that links out to the store keeps the GoGoPass row, so /membership stays reachable", () => {
    const direct = view({ ...MEMBER, billingIssue: true }, "ios");
    expect(isMeGoGoPassCardNavigable(direct)).toBe(false);
    const viaManage = view({ ...MEMBER, billingIssue: true }, "android");
    expect(isMeGoGoPassCardNavigable(viaManage)).toBe(true);
  });

  it("maps the runtime to a billing platform, unknown runtimes to null", () => {
    expect(toGoGoPassClientPlatform("ios")).toBe("ios");
    expect(toGoGoPassClientPlatform("android")).toBe("android");
    expect(toGoGoPassClientPlatform("web")).toBe("web");
    expect(toGoGoPassClientPlatform("windows")).toBeNull();
  });
});

describe("GoGoPass is not offered inside the LINE MINI App", () => {
  const chrome = resolveAppChrome([], "TH");

  it("drops only the GoGoPass entry in LINE, and nothing outside it", () => {
    const items = [{ href: "/membership" }, { href: "/spend" }];
    expect(withoutGoGoPassInLineMiniApp(items, true)).toEqual([{ href: "/spend" }]);
    expect(withoutGoGoPassInLineMiniApp(items, false)).toEqual(items);
  });

  it("the More directory has no GoGoPass tile in LINE", () => {
    const input = { chrome, goLinkMode: "hidden" as const, allowedProfileHrefs: ["/membership", "/spend"] };
    expect(resolveCustomerServices(input).some((s) => s.id === "membership")).toBe(true);
    expect(
      resolveCustomerServices({ ...input, inLineMiniApp: true }).some((s) => s.id === "membership"),
    ).toBe(false);
    expect(
      resolveCustomerServices({ ...input, inLineMiniApp: true }).some((s) => s.id === "spend"),
    ).toBe(true);
  });

  it("the Me screen and the More hook apply the LINE rule", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const screen = fs.readFileSync(path.join(root, "src/screens/v2/me/CustomerMeV2Screen.tsx"), "utf8");
    expect(screen).toMatch(/withoutGoGoPassInLineMiniApp\(/);
    const hook = fs.readFileSync(path.join(root, "src/navigation/useCustomerServices.ts"), "utf8");
    expect(hook).toContain("inLineMiniApp: detectLineMiniAppRuntime()");
  });
});

describe("Me GoGoPass card: 200% text and the green CTA label", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const card = fs.readFileSync(path.join(root, "src/screens/v2/me/MeGoGoPassCard.tsx"), "utf8");

  it("clamps no line, so a renewal, trial-end or win-back date is never cut off", () => {
    // The date is the one fact these lines exist to show; at 200% text and in
    // Thai or Vietnamese a 2-line clamp ellipsizes it. The card grows instead.
    expect(card).not.toMatch(/numberOfLines|maxFontSizeMultiplier|adjustsFontSizeToFit/);
  });

  it("labels every green CTA with the one onPrimary token used across v2", () => {
    // on-primary-label.test.ts: one label colour on the brand green, never a
    // dark variant on one screen and white on the next.
    expect(card).not.toContain("onPrimaryDark");
    const greenCtas = [
      ...card.matchAll(/\{ backgroundColor: colors\.primary \}\]\}>\s*<Text style=\{\[styles\.ctaText, \{ color: ([^}]+) \}\]\}>/g),
    ];
    expect(greenCtas).toHaveLength(2);
    for (const match of greenCtas) expect(match[1].trim()).toBe("colors.onPrimary");
  });
});
