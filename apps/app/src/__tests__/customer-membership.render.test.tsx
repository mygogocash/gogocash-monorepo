import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CustomerMembershipScreen reaches expo-router (<Link>) and useCopy (both aliased to
// stubs by vitest.render.config). It does NOT import Sentry/observability. Device locale
// is not under test, so mock expo-localization at the seam — the same defensive pattern
// the customer-category-detail / customer-wallet / customer-auth render tests use — so a
// stray native-module load can't break the mount under happy-dom.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const purchase = vi.fn(async () => true);
const reconcile = vi.fn(async () => undefined);
const restore = vi.fn(async () => true);

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({
  useGoGoPassPurchase: vi.fn(),
}));

vi.mock("@mobile/billing/GoGoPassPaywall", () => ({
  isGoGoPassPaywallSupported: true,
  GoGoPassPaywall: () => null,
}));

import { CustomerMembershipScreen } from "@mobile/screens/CustomerMembershipScreen";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import { haptics } from "@mobile/lib/haptics";

function purchaseHookState(
  overrides: Partial<ReturnType<typeof useGoGoPassPurchase>> = {},
): ReturnType<typeof useGoGoPassPurchase> {
  return {
    canPurchase: true,
    errorCode: null,
    manageSubscription: vi.fn(async () => false),
    paywallReady: false,
    phase: "ready",
    preparePaywall: vi.fn(async () => false),
    purchase,
    purchaseWithOutcome: vi.fn(async () => "error" as const),
    reconcile,
    refresh: vi.fn(async () => undefined),
    restore,
    status: {
      allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
      appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
      benefits: {
        active: false,
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 2,
      },
      enabled: true,
      entitlementId: "gogopass",
      enrollment: {
        enrollmentOpen: true,
        maxMembers: 100,
      },
      isActive: false,
      status: "none",
    },
    supportsManageSubscription: false,
    supportsRestore: true,
    unavailableReason: null,
    ...overrides,
  };
}

// Wave B (cluster B5) per-screen UX adoption for the GoGoPass membership screen
// (monthly/annual plan cards + subscribe CTA). RENDER suite: it MOUNTS the screen
// (react-native -> react-native-web, happy-dom) to prove it still renders after the
// additive changes, AND reads the screen source to assert a behavior/source signal for
// each APPLIED Wave A foundation.
//
// APPLIED here:
//  - Haptics through the policy table (haptic language, 2026-10-24): picking the other
//    billing cycle (Monthly / Annual) is `segmentChange` (a selection tick, not a press);
//    the purchase CTA is `commit` (the harder knock for real money); GoGoPass activated or
//    restored is `rewardLanded`.
//  - Thai-truncation: numberOfLines on plan/billing titles, perk rows, and FAQ labels
//    that interpolate Thai copy and previously had no line clamp (overflow risk at 320px).
//
// SKIPPED (NOTEs, see the report): pull-to-refresh + skeleton (every string on this
// screen is synchronous parity data — module consts `memberBenefits`/`faqItems` and the
// `webMembershipLanding` `as const` object in webDesignParity.ts; there is NO async
// resource / refetch seam, no loading branch, no CustomerAccountResourceState
// delegation); KeyboardAwareScreen (the screen has no text inputs); toast (no
// copy/clipboard/save action); hitSlop (no icon-only Pressable < 44px — the back link
// carries a "GoGoPass" text label and minHeight: 44).
const membershipSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerMembershipScreen.tsx",
  ),
  "utf8",
);

describe("CustomerMembershipScreen (render)", () => {
  beforeEach(() => {
    purchase.mockClear();
    reconcile.mockClear();
    restore.mockClear();
    vi.mocked(useGoGoPassPurchase).mockReturnValue(purchaseHookState());
  });

  it("mounts without throwing", () => {
    expect(() => render(createElement(CustomerMembershipScreen))).not.toThrow();
  });

  it("renders the hero, both billing choices, and the CTA", () => {
    render(createElement(CustomerMembershipScreen));
    expect(
      screen.getByText("Go premium for less than a coffee a week."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "New members get 3 months free, then ฿49/month or ฿490/year:",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Monthly")).toBeTruthy();
    expect(screen.getByText("Annual")).toBeTruthy();
    // Annual is selected by default → annual CTA label.
    expect(screen.getByText("Start free for 3 months — then ฿490/year")).toBeTruthy();
  });

  it("starts the pre-selected annual RevenueCat package", () => {
    render(createElement(CustomerMembershipScreen));

    fireEvent.click(screen.getByText("Start free for 3 months — then ฿490/year"));
    expect(purchase).toHaveBeenCalledWith("annual");
  });

  it("starts the monthly package after the member selects it", () => {
    render(createElement(CustomerMembershipScreen));

    fireEvent.click(screen.getByText("Monthly"));
    fireEvent.click(screen.getByText("Start free for 3 months — then ฿49/month"));
    expect(purchase).toHaveBeenCalledWith("monthly");
    expect(purchase).not.toHaveBeenCalledWith("annual");
  });

  it("offers native purchase restore", () => {
    render(createElement(CustomerMembershipScreen));

    fireEvent.click(screen.getByText("Restore purchases"));

    expect(restore).toHaveBeenCalledOnce();
  });

  it("haptics > picking the other plan ticks once, the picked one is silent, buying knocks then lands", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      render(createElement(CustomerMembershipScreen));

      fireEvent.click(screen.getByText("Annual")); // already picked: no change, no tick
      expect(moment).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText("Monthly"));
      expect(moment.mock.calls).toEqual([["valueChanged"]]);

      fireEvent.click(screen.getByText("Start free for 3 months — then ฿49/month"));
      // The commit knock is on the tap, before the store answers; the reward when it activates.
      await vi.waitFor(() => {
        expect(moment.mock.calls).toEqual([["valueChanged"], ["commit"], ["success"]]);
      });
      expect(purchase).toHaveBeenCalledWith("monthly");
    } finally {
      moment.mockRestore();
    }
  });

  /**
   * #1867: dismiss is one obvious tap on the buy surface, and Apple requires
   * restore on that same surface. Both now live on the branded checkout.
   */
  it("gives the branded checkout a working dismiss and keeps restore reachable", () => {
    render(createElement(CustomerMembershipScreen));

    expect(screen.getByLabelText("Close")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Close"));
    expect(screen.getByText("Restore purchases")).toBeTruthy();
  });

  it("shows verified active membership instead of another purchase CTA", () => {
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: false,
        status: {
          ...purchaseHookState().status!,
          benefits: { ...purchaseHookState().status!.benefits!, active: true },
          currentPeriodEnd: "2026-09-09T00:00:00.000Z",
          isActive: true,
          managementUrl: "https://play.google.com/store/account/subscriptions",
          status: "active",
        },
        unavailableReason: "already_active",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(screen.getByText("GoGoPass is active")).toBeTruthy();
    expect(screen.queryByText("Start free for 3 months — then ฿490/year")).toBeNull();
    fireEvent.click(screen.getByText("Manage subscription"));
    expect(openUrl).toHaveBeenCalledWith(
      "https://play.google.com/store/account/subscriptions",
    );
  });

  it("keeps stale paid membership visible without claiming benefits are ready", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: false,
        status: {
          ...purchaseHookState().status!,
          benefits: { ...purchaseHookState().status!.benefits!, active: false },
          isActive: true,
          status: "active",
        },
        unavailableReason: "already_active",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(screen.getByText("GoGoPass is active")).toBeTruthy();
    expect(
      screen.getByText(
        "Benefits are paused while we verify your membership. No new benefit will be spent until verification succeeds.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Check membership status"));
    expect(reconcile).toHaveBeenCalledOnce();
  });

  it("treats an unknown store outcome as pending and offers an explicit status check", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: false,
        errorCode: "purchase_failed",
        phase: "error",
        unavailableReason: "status_error",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText(
        "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Check membership status"));
    expect(reconcile).toHaveBeenCalledOnce();
  });

  it("describes a plain status failure without claiming that a store purchase occurred", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: false,
        errorCode: "status_error",
        phase: "error",
        unavailableReason: "status_error",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText(
        "We couldn't check your GoGoPass status. Check again when your connection is available.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.",
      ),
    ).toBeNull();
  });

  it("shows in-progress copy without misreporting a checkout outage", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: false,
        phase: "purchasing",
        supportsRestore: false,
        unavailableReason: "operation_in_progress",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText("Finishing your current membership action…"),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "Online checkout isn't available right now. Please try again later.",
      ),
    ).toBeNull();
  });

  it("keeps an explicit status check available while purchase reconciliation is pending", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: false,
        phase: "ready",
        supportsRestore: false,
        unavailableReason: "operation_in_progress",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    fireEvent.click(screen.getByText("Check membership status"));
    expect(reconcile).toHaveBeenCalledOnce();
    expect(screen.queryByText("Start free for 3 months — then ฿490/year")).toBeNull();
  });

  it("offers a safe same-session retry after the customer cancels the store sheet", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: true,
        errorCode: "purchase_cancelled",
        phase: "ready",
        unavailableReason: "operation_in_progress",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText(
        "Purchase was cancelled. You can reopen checkout using the same reserved pilot seat.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Start free for 3 months — then ฿490/year"));
    expect(purchase).toHaveBeenCalledWith("annual");
  });

  // #1867 replaced this test's original contract: the hero used to render the
  // static literal "Up to ฿20 off two withdrawals each membership month" even
  // though billing.status.benefits carried the real config. With benefits
  // present (the default mock), the numbers now come from the DTO — same
  // values, but spelled from data ("2"), not prose ("two").
  it("states the capped withdrawal benefit from config and does not promise priority support", () => {
    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText("Up to ฿20 off 2 withdrawals each membership month"),
    ).toBeTruthy();
    expect(screen.getByText("Withdrawal fee discounts")).toBeTruthy();
    expect(screen.queryByText("Priority customer support")).toBeNull();
    expect(screen.queryByText("Priority support")).toBeNull();
  });

  /**
   * #1867: billing.status.benefits (questBoostPercent, ratingBoostPercent,
   * withdrawFeeWaiverCapThb, withdrawFeeWaiversPerMonth) arrived unused except
   * `.active` while the screen promised hardcoded numbers. If ops tunes the
   * config, the paywall must not keep advertising stale amounts. Every number
   * below is deliberately NOT the production value, so a pass can only come
   * from the mocked DTO — never from a leftover literal.
   */
  it("renders benefit numbers from billing.status.benefits, not baked-in copy", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        status: {
          ...purchaseHookState().status!,
          benefits: {
            active: false,
            questBoostPercent: 35,
            ratingBoostPercent: 15,
            withdrawFeeWaiverCapThb: 32,
            withdrawFeeWaiversPerMonth: 3,
          },
        },
      }),
    );

    render(createElement(CustomerMembershipScreen));

    // Hero benefit list — each line carries its own configured number.
    expect(
      screen.getByText("Up to ฿32 off 3 withdrawals each membership month"),
    ).toBeTruthy();
    expect(screen.getByText("35% boost for GoGoQuest")).toBeTruthy();
    expect(screen.getByText("15% boost for My Rating Score")).toBeTruthy();
    // Perk cards — the boosts differ, so the combined "one percent" phrasing
    // would be a false claim; each product names its own lift.
    expect(
      screen.getByText("Up to ฿32 off 3 withdrawals each membership month."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "GoGoQuest earns a 35% lift and My Rating Score a 15% lift.",
      ),
    ).toBeTruthy();
    // The old static numbers must be gone everywhere.
    expect(
      screen.queryByText("Up to ฿20 off two withdrawals each membership month"),
    ).toBeNull();
    expect(screen.queryByText("20% boost for GoGoQuest")).toBeNull();
    expect(screen.queryByText("20% boost for My Rating Score")).toBeNull();
    expect(
      screen.queryByText("GoGoQuest and My Rating Score earn a 20% lift."),
    ).toBeNull();
  });

  it("keeps the combined boost phrasing when quest and rating boosts match", () => {
    // Default mock: quest 20 / rating 20 — one shared number is accurate.
    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText("GoGoQuest and My Rating Score earn a 20% lift."),
    ).toBeTruthy();
  });

  it("falls back to the static copy when the DTO omits benefits — never invented numbers", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        status: {
          ...purchaseHookState().status!,
          benefits: undefined,
        },
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText("Up to ฿20 off two withdrawals each membership month"),
    ).toBeTruthy();
    expect(screen.getByText("20% boost for GoGoQuest")).toBeTruthy();
    expect(screen.getByText("20% boost for My Rating Score")).toBeTruthy();
    expect(
      screen.getByText("Up to ฿20 off two withdrawals each membership month."),
    ).toBeTruthy();
    expect(
      screen.getByText("GoGoQuest and My Rating Score earn a 20% lift."),
    ).toBeTruthy();
  });

  it("fails closed when RevenueCat is unconfigured", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(
      purchaseHookState({
        canPurchase: false,
        unavailableReason: "sdk_unconfigured",
      }),
    );

    render(createElement(CustomerMembershipScreen));

    expect(
      screen.getByText(
        "Online checkout isn't available right now. Please try again later.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Start free for 3 months — then ฿490/year")).toBeNull();
  });

  // #1867 replaced this test's original contract: the strip used to render
  // shorthand ("Billed in THB") that existed nowhere in the synced web catalog,
  // so Thai members saw untranslated English. These are the byte-exact
  // membership.trust* values from packages/i18n/messages/en.json, whose Thai
  // already ships at th.json — a reuse, not new copy.
  it("shows the web trust strip under the CTA with the catalog sentences", () => {
    render(createElement(CustomerMembershipScreen));
    expect(
      screen.getByText("All charges are in Thai Baht (THB)."),
    ).toBeTruthy();
    expect(
      screen.getByText("Cancel anytime from your account — no lock-in."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "If you cancel, you keep full access until the end of your paid period.",
      ),
    ).toBeTruthy();
  });

  /**
   * #1867: annual is pre-selected (billingAnnual starts true) with no
   * disclosure — a dark-pattern smell on a money surface. The catalog already
   * ships membership.billingAnnualNudge in both locales; the screen just never
   * rendered it.
   */
  it("discloses the annual pre-selection beside the billing toggle", () => {
    render(createElement(CustomerMembershipScreen));
    expect(
      screen.getByText(
        "New members get 3 months free. After the trial, you are billed at the selected plan price in THB.",
      ),
    ).toBeTruthy();
  });

  it("FAQ accordion (web parity): first answer open; tapping another question reveals its answer", () => {
    render(createElement(CustomerMembershipScreen));
    // The first FAQ is expanded by default → its answer is visible.
    expect(
      screen.getByText(/All membership charges are in Thai Baht/),
    ).toBeTruthy();
    // The second FAQ's answer is hidden until its question is tapped.
    expect(
      screen.queryByText(/Use Manage subscription whenever you like/),
    ).toBeNull();
    fireEvent.click(screen.getByText("Can I cancel anytime?"));
    expect(
      screen.getByText(/Use Manage subscription whenever you like/),
    ).toBeTruthy();
  });

  it("warns that deleting a GoGoCash account does not cancel store billing", () => {
    render(createElement(CustomerMembershipScreen));

    fireEvent.click(
      screen.getByText("Does account deletion cancel my subscription?"),
    );
    expect(
      screen.getByText(/Deleting your GoGoCash account does not cancel/),
    ).toBeTruthy();
  });
});

describe("CustomerMembershipScreen — Wave B foundations adopted (source signals)", () => {
  it("plays its haptics through the policy table, never the engine directly", () => {
    expect(membershipSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(membershipSource).not.toContain('from "@mobile/lib/haptics"');
  });

  it("ticks segmentChange when the billing cycle changes", () => {
    expect(membershipSource).toContain('if (!billingAnnual) playHaptic("segmentChange")');
    expect(membershipSource).toContain('if (billingAnnual) playHaptic("segmentChange")');
  });

  it("knocks commit on the purchase tap and lands rewardLanded when GoGoPass activates or restores", () => {
    expect(membershipSource).toMatch(/onPurchase: async \(\) => \{[\s\S]{0,200}playHaptic\("commit"\);\s*const activated = await billing\.purchase/);
    expect(membershipSource).toContain('if (activated) playHaptic("rewardLanded")');
    expect(membershipSource).toContain('if (restored) playHaptic("rewardLanded")');
  });

  it("applies numberOfLines Thai-truncation to overflow-prone labels", () => {
    expect(membershipSource).toContain("numberOfLines=");
  });

  it("aligns to the web: trust strip + a state-driven FAQ accordion", () => {
    expect(membershipSource).toContain("trustStrip");
    expect(membershipSource).toContain("MEMBERSHIP_TRUST");
    expect(membershipSource).toContain("setOpenFaq");
  });

  it("lays the three perk cards out as equal columns on desktop (stacked on mobile)", () => {
    expect(membershipSource).toContain("perksGridDesktop");
    expect(membershipSource).toContain("perkCardDesktop");
    expect(membershipSource).toContain("desktop={isDesktop}");
  });
});

describe("CustomerMembershipScreen GoGoPass rollout flag (render)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('given EXPO_PUBLIC_ENABLE_GOGOPASS="0" > then the screen renders nothing (redirect guard)', () => {
    // The guard returns <Redirect href="/profile" /> (null in the render harness'
    // expo-router stub), so no membership content may reach the tree.
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    render(createElement(CustomerMembershipScreen));
    expect(
      screen.queryByText("Go premium for less than a coffee a week."),
    ).toBeNull();
    expect(screen.queryByText("Monthly")).toBeNull();
    expect(screen.queryByText("Annual")).toBeNull();
  });

  it("given the flag unset > then the membership landing still renders (default unchanged)", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
    render(createElement(CustomerMembershipScreen));
    expect(
      screen.getByText("Go premium for less than a coffee a week."),
    ).toBeTruthy();
  });
});
