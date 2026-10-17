import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * v2 brand-page coupon list (ShopV2CouponList + ShopV2CouponTicket). It must
 * be a drop-in for the legacy ShopCouponDeals inside ShopDetailV2Body, so this
 * suite mirrors the legacy card's behaviour tests
 * (customer-shop-detail.render.test.tsx, "Design D" block) on the v2 ticket:
 * the same admin-field facts, the same onUseCoupon hand-off, the same view /
 * copy engagement sinks and payloads, and the same list states.
 */
const state = vi.hoisted(() => ({
  copy: vi.fn(async (_text: string) => true),
  haptic: vi.fn(),
  record: vi.fn(async (_input: Record<string, unknown>) => true),
  viewed: vi.fn(),
  copied: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/api/couponAnalytics", () => ({
  createCouponEventId: (type: string) => `${type}-event`,
  recordCouponEngagement: state.record,
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackCouponCopied: state.copied,
  trackCouponViewed: state.viewed,
}));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: state.copy }));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: state.haptic }));

import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { ToastProvider } from "@mobile/components/Toast";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { bangkokDay } from "@mobile/screens/v2/deals/couponPresentation";
import { motion } from "@mobile/theme/motion";
import { ShopV2CouponList } from "@mobile/screens/v2/shop/ShopV2CouponList";

const DAY = 24 * 60 * 60 * 1000;
const dayFromToday = (offset: number) =>
  new Date(bangkokDay(Date.now()) + offset * DAY).toISOString().slice(0, 10);

// Same admin fields as the legacy "social coupon" fixture; a far-future end
// date so the validity line is the calendar date, not an urgent chip.
const socialCoupon: ShopCoupon = {
  brandId: null,
  brandLogoUri: null,
  brandName: null,
  code: "GOTRAVEL2026",
  codeEnabled: true,
  description: "Cannot be combined with other coupons.",
  // Production's coupon still carries its destination (the v2 ticket reads linkAvailable).
  destinationUrl: null,
  linkAvailable: true,
  discount: 8,
  discountCurrency: null,
  discountType: "percent",
  endDate: "2099-09-30",
  endTime: "23:59",
  eligibility: "New Traveloka Users Only",
  id: "coupon-social",
  link: null,
  maxCap: 100,
  maxCapCurrency: "THB",
  minimumSpend: null,
  minimumSpendCurrency: null,
  name: "GoTravel2026",
  oneTimeUse: true,
  remainingQuantity: 40,
  startDate: "2026-08-01",
  startTime: "00:01",
  termsAndConditions: "Full terms apply.",
  totalQuantity: 40,
  usagePerUser: 1,
};

const linkOnlyCoupon: ShopCoupon = {
  ...socialCoupon,
  code: null,
  codeEnabled: false,
  description: null,
  linkAvailable: true,
  discount: 100,
  discountCurrency: "THB",
  discountType: "cash",
  id: "coupon-no-code",
  maxCap: null,
  maxCapCurrency: null,
  name: "No-code deal",
  remainingQuantity: null,
  termsAndConditions: null,
  totalQuantity: null,
};

function renderList(
  props: Partial<{
    coupons: readonly ShopCoupon[];
    onRetry: () => void;
    onUseCoupon: (coupon: ShopCoupon) => void;
    status: CustomerAccountResourceStatus;
  }> = {},
) {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(ShopV2CouponList, {
        brandId: "shop-1",
        brandName: "Traveloka",
        coupons: props.coupons ?? [socialCoupon],
        emptySubtitle: "Please favorite us to stay updated on great deals",
        emptyTitle: "No deals available right now",
        onRetry: props.onRetry ?? vi.fn(),
        onUseCoupon: props.onUseCoupon ?? vi.fn(),
        status: props.status ?? "ready",
        title: "Deals",
      }),
    ),
  );
}

function renderCoupon(overrides: Partial<ShopCoupon> = {}) {
  return renderList({ coupons: [{ ...socialCoupon, ...overrides }] });
}

beforeEach(() => {
  resetSessionEntrances();
  state.copy.mockReset();
  state.copy.mockResolvedValue(true);
  state.haptic.mockReset();
  state.record.mockReset();
  state.record.mockResolvedValue(true);
  state.viewed.mockReset();
  state.copied.mockReset();
});

describe("ShopV2CouponList > the ticket (Design D hierarchy, v2 styling)", () => {
  it("lays the ticket out from admin fields only: brand, title, value, conditions, limit, validity, action", () => {
    renderList();

    const ticket = screen.getByTestId("shop-v2-coupon-coupon-social");
    // A shop page's coupons carry no brand; the ticket falls back to the page's.
    expect(within(ticket).getByTestId("coupon-brand").textContent).toBe("Traveloka");
    expect(within(ticket).getByTestId("coupon-name").textContent).toBe("GoTravel2026");
    // The stub: the saving, then its cap on a line of its own.
    expect(within(ticket).getByTestId("coupon-headline").textContent).toBe("8% off");
    expect(within(ticket).getByTestId("coupon-cap").textContent).toBe("Max THB 100");
    expect(within(ticket).getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · Once per person · No min. spend",
    );
    expect(within(ticket).getByTestId("coupon-quantity").textContent).toBe(
      "First 40 people only",
    );
    expect(within(ticket).getByTestId("coupon-period").textContent).toBe(
      "Valid until 30 Sep 2099",
    );
    // Admin's own sentence is not on the face of the coupon.
    expect(screen.queryByText(/Cannot be combined/)).toBeNull();
    expect(screen.getByRole("button", { name: "Copy code GOTRAVEL2026" })).toBeTruthy();
    expect(within(ticket).getByText("GOTRAVEL2026")).toBeTruthy();
  });

  it("keeps money in strong ink and drops Design D's italics", () => {
    renderList();

    const headline = screen.getByTestId("coupon-headline");
    // Strong ink (#1F2421), never the Deals hue (#E03A45) — colour is not on money.
    expect(window.getComputedStyle(headline).color).toMatch(/^rgba?\(31, 36, 33(, 1(\.0+)?)?\)$/);
    for (const testId of ["coupon-name", "coupon-quantity", "coupon-period"]) {
      expect(window.getComputedStyle(screen.getByTestId(testId)).fontStyle).not.toBe(
        "italic",
      );
    }
    expect(screen.queryByText(/Limited for first|Unlimited for you all/)).toBeNull();
  });

  it("a cash coupon states its own currency, and the cap is absent when admin set none", () => {
    renderList({ coupons: [linkOnlyCoupon] });

    expect(screen.getByTestId("coupon-headline").textContent).toBe("THB 100 off");
    expect(screen.queryByTestId("coupon-cap")).toBeNull();
  });

  it("never prints a zero saving or a zero cap", () => {
    renderCoupon({ discount: 0, maxCap: 0 });

    expect(screen.queryByTestId("coupon-headline")).toBeNull();
    expect(screen.queryByTestId("coupon-cap")).toBeNull();
    expect(screen.queryByText(/\b0(\.00)?%|\b0(\.00)? off/)).toBeNull();
    // The title still carries the coupon.
    expect(screen.getByTestId("coupon-name").textContent).toBe("GoTravel2026");
  });

  it("the coupon's own brand wins over the page's brand", () => {
    renderCoupon({ brandId: "brand-own", brandName: "Agoda" });

    expect(screen.getByTestId("coupon-brand").textContent).toBe("Agoda");
    expect(state.viewed).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ brandId: "brand-own" }),
    );
  });

  it("an end date within three days is a labelled pending chip, not the calendar date", () => {
    renderCoupon({ endDate: dayFromToday(2) });

    expect(screen.getByTestId("coupon-period").textContent).toBe("Ends in 2 days");
    expect(screen.queryByText(/Valid until/)).toBeNull();
  });

  it("shows no validity line when the coupon has no readable end date", () => {
    renderCoupon({ endDate: null });

    expect(screen.queryByTestId("coupon-period")).toBeNull();
  });
});

describe("ShopV2CouponList > limit and conditions (owner rules, 2026-09-05)", () => {
  it("counts the amount admin set, not what is left", () => {
    renderCoupon({ remainingQuantity: 37, totalQuantity: 40 });

    expect(screen.getByTestId("coupon-quantity").textContent).toBe("First 40 people only");
  });

  it("an older coupon with no stored amount falls back to what is left", () => {
    renderCoupon({ remainingQuantity: 12, totalQuantity: null });

    expect(screen.getByTestId("coupon-quantity").textContent).toBe("First 12 people only");
  });

  it("no quantity line when admin set no limit", () => {
    renderCoupon({ remainingQuantity: null, totalQuantity: null });

    expect(screen.queryByTestId("coupon-quantity")).toBeNull();
  });

  it("several uses each are counted on the conditions line", () => {
    renderCoupon({ oneTimeUse: false, usagePerUser: 3 });

    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · 3× per person · No min. spend",
    );
  });

  it("no per-person part when none is stored", () => {
    renderCoupon({ oneTimeUse: null, usagePerUser: null });

    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · No min. spend",
    );
  });

  it("eligibility, the per-person limit and a minimum spend read in order", () => {
    renderCoupon({ minimumSpend: "500", minimumSpendCurrency: "THB" });

    expect(screen.getByTestId("coupon-conditions").textContent).toBe(
      "New Traveloka Users Only · Once per person · Min. spend THB 500",
    );
  });
});

describe("ShopV2CouponList > terms & conditions", () => {
  it("the description waits behind the terms panel, above the terms", () => {
    renderCoupon();

    const toggle = screen.getByRole("button", {
      name: "Read terms & conditions for GoTravel2026",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Full terms apply.")).toBeNull();

    fireEvent.click(toggle);

    const open = screen.getByRole("button", {
      name: "Hide terms & conditions: GoTravel2026",
    });
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("coupon-terms-description").textContent).toBe(
      "Cannot be combined with other coupons.",
    );
    expect(screen.getByText("Full terms apply.")).toBeTruthy();

    fireEvent.click(open);
    expect(screen.queryByText("Full terms apply.")).toBeNull();
  });

  it("only a description and no terms still opens the panel", () => {
    renderCoupon({ termsAndConditions: null });

    fireEvent.click(screen.getByRole("button", { name: /Read terms & conditions/ }));

    expect(screen.getByTestId("coupon-terms-description").textContent).toBe(
      "Cannot be combined with other coupons.",
    );
  });

  it("neither description nor terms means no panel", () => {
    renderCoupon({ description: null, termsAndConditions: null });

    expect(screen.queryByRole("button", { name: /terms & conditions/ })).toBeNull();
  });
});

describe("ShopV2CouponList > actions", () => {
  it("a visible code copies, confirms, and reports one copy with the legacy payload", async () => {
    const onUseCoupon = vi.fn();
    renderList({ onUseCoupon });

    fireEvent.click(screen.getByRole("button", { name: "Copy code GOTRAVEL2026" }));

    await waitFor(() => expect(state.copied).toHaveBeenCalledTimes(1));
    expect(state.copy).toHaveBeenCalledWith("GOTRAVEL2026");
    expect(state.haptic).toHaveBeenCalledWith("valueCopied");
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    expect(state.record).toHaveBeenCalledWith({
      apiUrl: expect.any(String),
      couponId: "coupon-social",
      eventId: "copy-event",
      eventType: "copy",
    });
    expect(state.copied).toHaveBeenCalledWith(null, {
      brandId: "shop-1",
      couponId: "coupon-social",
      discountType: "percent",
      sourceSection: "shop_detail",
    });
    // Copying a code never hands off: the screen owns every click-out.
    expect(onUseCoupon).not.toHaveBeenCalled();
  });

  it("a 16-character code is never cut short: it wraps, stacks above the Copy row, and the label keeps it whole", async () => {
    const code = "GOGOCASHSUMMER26";
    expect(code).toHaveLength(16);
    renderCoupon({ code });

    const button = screen.getByRole("button", { name: `Copy code ${code}` });
    const text = screen.getByTestId("shop-v2-coupon-code-text-coupon-social");
    expect(text.textContent).toBe(code);
    expect(button.contains(text)).toBe(true);
    // numberOfLines={1} compiles to a nowrap/ellipsis class on web; the code
    // may take a second line instead.
    expect(text.className).not.toMatch(/\br-whiteSpace-/);
    expect(text.className).toMatch(/\br-WebkitBoxOrient-/);
    // Stacked: the code sits above a full-width Copy row inside one control.
    expect(getComputedStyle(text.parentElement as HTMLElement).flexDirection).toBe("column");
    expect(within(button).getByText("Copy")).toBeTruthy();
    expect(
      text.compareDocumentPosition(within(button).getByText("Copy")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(button);
    await waitFor(() => expect(state.copy).toHaveBeenCalledWith(code));
  });

  it("a short code keeps the one-row pill and still wraps rather than truncates", () => {
    renderCoupon({ code: "SAVE10" });
    const text = screen.getByTestId("shop-v2-coupon-code-text-coupon-social");
    expect(text.textContent).toBe("SAVE10");
    expect(text.className).not.toMatch(/\br-whiteSpace-/);
    expect(getComputedStyle(text.parentElement as HTMLElement).flexDirection).toBe("row");
    expect(screen.getByRole("button", { name: "Copy code SAVE10" })).toBeTruthy();
  });

  it("a failed copy says so and reports nothing", async () => {
    state.copy.mockResolvedValue(false);
    renderList();

    fireEvent.click(screen.getByRole("button", { name: "Copy code GOTRAVEL2026" }));

    expect(await screen.findByText("Could not copy. Please try again.")).toBeTruthy();
    expect(state.copied).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "copy" }),
    );
    expect(state.haptic).not.toHaveBeenCalled();
  });

  it("a code-less coupon hands the selected coupon to onUseCoupon once, after its use signal", () => {
    const onUseCoupon = vi.fn();
    renderList({ coupons: [linkOnlyCoupon], onUseCoupon });

    expect(screen.queryByRole("button", { name: /^Copy code/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Get code now! No-code deal" }));

    expect(onUseCoupon).toHaveBeenCalledTimes(1);
    expect(onUseCoupon).toHaveBeenCalledWith(linkOnlyCoupon);
    expect(state.copied).toHaveBeenCalledWith(null, {
      brandId: "shop-1",
      couponId: "coupon-no-code",
      discountType: "cash",
      sourceSection: "shop_detail",
    });
    expect(state.copied.mock.invocationCallOrder[0]).toBeLessThan(
      onUseCoupon.mock.invocationCallOrder[0],
    );
    // The ticket never touches the clipboard or the public copy counter here.
    expect(state.copy).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "copy" }),
    );
  });

  it("never reclassifies an enabled coupon with a missing code as link-only", () => {
    const onUseCoupon = vi.fn();
    renderList({
      coupons: [{ ...socialCoupon, code: null, codeEnabled: true }],
      onUseCoupon,
    });

    expect(screen.getByText("Coupon code unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Get code now!/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy code/ })).toBeNull();
  });

  it("a code-less coupon with no available link is a safe unavailable state", () => {
    renderList({ coupons: [{ ...linkOnlyCoupon, linkAvailable: false }] });

    expect(screen.getByText("Coupon link unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Get code now!/ })).toBeNull();
  });

  it("names no second Shop Now: the sticky bar keeps the page's only one", () => {
    renderList({ coupons: [socialCoupon, linkOnlyCoupon] });

    expect(screen.queryByRole("button", { name: /Shop now/i })).toBeNull();
    expect(screen.queryByText(/Shop now/i)).toBeNull();
  });
});

describe("ShopV2CouponList > engagement analytics", () => {
  it("records one view per ticket on mount with the legacy brand-page payload", () => {
    renderList({ coupons: [socialCoupon, linkOnlyCoupon] });

    expect(state.record).toHaveBeenCalledWith({
      apiUrl: expect.any(String),
      couponId: "coupon-social",
      eventId: "view-event",
      eventType: "view",
    });
    expect(state.record).toHaveBeenCalledWith(
      expect.objectContaining({ couponId: "coupon-no-code", eventType: "view" }),
    );
    expect(state.viewed).toHaveBeenCalledTimes(2);
    expect(state.viewed).toHaveBeenCalledWith(null, {
      brandId: "shop-1",
      couponId: "coupon-social",
      discountType: "percent",
      sourceSection: "shop_detail",
    });
  });

  it("never carries a destination URL or a code in any analytics payload", async () => {
    renderList({ coupons: [socialCoupon, linkOnlyCoupon] });
    fireEvent.click(screen.getByRole("button", { name: "Copy code GOTRAVEL2026" }));
    fireEvent.click(screen.getByRole("button", { name: "Get code now! No-code deal" }));
    await waitFor(() => expect(state.copied).toHaveBeenCalledTimes(2));

    const payloads = JSON.stringify([
      state.viewed.mock.calls,
      state.copied.mock.calls,
      state.record.mock.calls.map(([input]) => {
        const { apiUrl: _apiUrl, ...rest } = input;
        return rest;
      }),
    ]);
    expect(payloads).not.toMatch(/https?:\/\/|tracking\.example|destination/i);
    expect(payloads).not.toContain("GOTRAVEL2026");
  });
});

describe("ShopV2CouponList > section and states", () => {
  it("heads the section with the page's title and the real coupon count", () => {
    renderList({ coupons: [socialCoupon, linkOnlyCoupon] });

    const root = screen.getByTestId("shop-v2-coupon-list");
    expect(within(root).getByRole("heading", { name: "Deals" })).toBeTruthy();
    expect(within(root).getByText("2 coupons")).toBeTruthy();
    const list = within(root).getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });

  it("one coupon reads in the singular", () => {
    renderList();

    expect(screen.getByText("1 coupon")).toBeTruthy();
  });

  it("loading shows exactly one labelled progressbar and no tickets", () => {
    renderList({ coupons: [], status: "loading" });

    const loading = screen.getByRole("progressbar");
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(loading.getAttribute("aria-label")).toBe("Loading… Deals");
    expect(loading.getAttribute("aria-live")).toBe("polite");
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByText("No deals available right now")).toBeNull();
    expect(screen.queryByText(/\d+ coupons?$/)).toBeNull();
  });

  it("coupons already in hand stay on screen while a refresh loads", () => {
    renderList({ coupons: [socialCoupon], status: "loading" });

    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByTestId("shop-v2-coupon-coupon-social")).toBeTruthy();
  });

  it.each(["error", "offline", "disabled"] as const)(
    "%s shows a retry card instead of claiming no deals exist",
    (status) => {
      const onRetry = vi.fn();
      renderList({ coupons: [], onRetry, status });

      expect(screen.getByText("Coupons didn't load. Please try again.")).toBeTruthy();
      expect(screen.queryByText("No deals available right now")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Try again: Deals" }));
      expect(onRetry).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["empty", "ready"] as const)(
    "%s with no coupons shows the page's empty copy, no count and no progressbar",
    (status) => {
      renderList({ coupons: [], status });

      const empty = screen.getByTestId("shop-v2-coupon-empty");
      expect(within(empty).getByText("No deals available right now")).toBeTruthy();
      expect(
        within(empty).getByText("Please favorite us to stay updated on great deals"),
      ).toBeTruthy();
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.queryByText(/\d+ coupons?$/)).toBeNull();
    },
  );

  it("the copied label returns after the toast's dwell", async () => {
    vi.useFakeTimers();
    try {
      renderList();
      // Flush the clipboard promise and the effect that arms the revert timer.
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy code GOTRAVEL2026" }));
      });
      expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
      await act(async () => {
        vi.advanceTimersByTime(motion.duration.toast + 50);
      });
      expect(screen.getByRole("button", { name: "Copy code GOTRAVEL2026" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
