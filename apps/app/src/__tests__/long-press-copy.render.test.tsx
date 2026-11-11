import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  copy: vi.fn(async (_text: string) => true),
  haptic: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/lib/clipboard", () => ({
  copyToClipboard: state.copy,
}));

vi.mock("@mobile/lib/hapticMoment", () => ({
  playHaptic: state.haptic,
}));

vi.mock("@mobile/api/couponAnalytics", () => ({
  createCouponEventId: (type: string) => `${type}-event`,
  recordCouponEngagement: vi.fn(async () => true),
}));

vi.mock("@mobile/analytics/events", () => ({
  trackCouponCopied: vi.fn(),
  trackCouponViewed: vi.fn(),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { MaskedUserIdRow } from "@mobile/components/MaskedUserIdRow";
import { WalletTransactions } from "@mobile/screens/CustomerWalletScreen";
import { ShopV2CouponTicket } from "@mobile/screens/v2/shop/ShopV2CouponTicket";
import { ShopCouponDeals } from "@mobile/components/shop/ShopCouponDeals";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import type { WalletTxRow } from "@mobile/api/walletTransactions";

type A11yProps = {
  accessibilityActions?: readonly { label?: string; name: string }[];
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  onLongPress?: (event?: unknown) => void;
};
type A11yFiber = { memoizedProps?: A11yProps; return?: A11yFiber | null };

function getA11yProps(element: Element): Required<Pick<A11yProps, "accessibilityActions" | "onAccessibilityAction">> {
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  let fiber: A11yFiber | null = key ? (element as unknown as Record<string, A11yFiber>)[key] : null;
  while (fiber) {
    const props = fiber.memoizedProps;
    if (props?.onAccessibilityAction && props.accessibilityActions) {
      return props as Required<Pick<A11yProps, "accessibilityActions" | "onAccessibilityAction">>;
    }
    fiber = fiber.return ?? null;
  }
  throw new Error("no accessibilityActions found on element");
}

function getLongPressHandler(element: Element): (event?: unknown) => void {
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  let fiber: A11yFiber | null = key ? (element as unknown as Record<string, A11yFiber>)[key] : null;
  while (fiber) {
    const props = fiber.memoizedProps;
    if (props?.onLongPress) {
      return props.onLongPress;
    }
    fiber = fiber.return ?? null;
  }
  throw new Error("no onLongPress found on element");
}

beforeEach(() => {
  state.copy.mockReset();
  state.copy.mockResolvedValue(true);
  state.haptic.mockReset();
});

describe("long-press and accessibility copy", () => {
  describe("MaskedUserIdRow", () => {
    function renderMaskedRow(props: Partial<Parameters<typeof MaskedUserIdRow>[0]> = {}) {
      return render(
        createElement(
          ToastProvider,
          {},
          createElement(MaskedUserIdRow, {
            iconColor: "#000",
            maskedId: "6058***masked",
            textStyle: {},
            userId: "6058-unmasked-user-id",
            ...props,
          }),
        ),
      );
    }

    it("long press on the masked ID plays longPressMenu, copies userId, and plays valueCopied once", async () => {
      renderMaskedRow();

      const idText = screen.getByText("6058***masked");
      const longPress = getLongPressHandler(idText);

      act(() => {
        longPress();
      });

      expect(state.haptic).toHaveBeenCalledWith("longPressMenu");
      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("6058-unmasked-user-id"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);

      // Masked ID stays masked in UI
      expect(screen.getByText("6058***masked")).toBeTruthy();
      expect(screen.queryByText("6058-unmasked-user-id")).toBeNull();
    });

    it("long press on the copy button plays longPressMenu, copies userId, and plays valueCopied once", async () => {
      renderMaskedRow();

      const copyBtn = screen.getByRole("button", { name: "Copy User ID" });
      const longPress = getLongPressHandler(copyBtn);

      act(() => {
        longPress();
      });

      expect(state.haptic).toHaveBeenCalledWith("longPressMenu");
      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("6058-unmasked-user-id"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
    });

    it("screen readers get the same copy action via accessibilityActions", async () => {
      renderMaskedRow();

      const idText = screen.getByText("6058***masked");
      const a11y = getA11yProps(idText);

      expect(a11y.accessibilityActions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "copy", label: expect.any(String) }),
        ]),
      );

      act(() => {
        a11y.onAccessibilityAction({ nativeEvent: { actionName: "copy" } });
      });

      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("6058-unmasked-user-id"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
      // Accessibility action did not trigger longPressMenu
      expect(state.haptic).not.toHaveBeenCalledWith("longPressMenu");
    });

    it("regular tap on the copy button plays valueCopied once without longPressMenu", async () => {
      renderMaskedRow();

      const copyBtn = screen.getByRole("button", { name: "Copy User ID" });
      fireEvent.click(copyBtn);

      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("6058-unmasked-user-id"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic).not.toHaveBeenCalledWith("longPressMenu");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
    });
  });

  describe("WalletTxIdentifierSlots (wallet earn IDs)", () => {
    const row: WalletTxRow = {
      amount: "฿12.00",
      brand: "Test Merchant",
      brandIsLabel: false,
      currency: "THB",
      dateLabel: "10 Nov 2026",
      id: "tx-1",
      identifiers: [
        { title: "Conversion ID", value: "236123929298507" },
        { title: "Order ID", value: "2606263KDC602P" },
      ],
      info: "Test Merchant",
      infoIsOrderId: false,
      infoIsStatusFallback: false,
      kind: "earn",
      status: "success",
      statusLabel: "Success",
      ts: 1762732800000,
    };

    function renderWalletRows() {
      return render(
        createElement(
          ToastProvider,
          {},
          createElement(WalletTransactions, {
            rows: [row],
          }),
        ),
      );
    }

    it("long press on wallet earn ID plays longPressMenu, copies ID, and plays valueCopied once", async () => {
      renderWalletRows();

      const conversionText = screen.getByText("Conversion ID : 236123929298507");
      const longPress = getLongPressHandler(conversionText);

      act(() => {
        longPress();
      });

      expect(state.haptic).toHaveBeenCalledWith("longPressMenu");
      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("236123929298507"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
    });

    it("screen readers get the copy action on wallet earn ID via accessibilityActions", async () => {
      renderWalletRows();

      const conversionText = screen.getByText("Conversion ID : 236123929298507");
      const a11y = getA11yProps(conversionText);

      expect(a11y.accessibilityActions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "copy", label: expect.stringContaining("Conversion ID") }),
        ]),
      );

      act(() => {
        a11y.onAccessibilityAction({ nativeEvent: { actionName: "copy" } });
      });

      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("236123929298507"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
      expect(state.haptic).not.toHaveBeenCalledWith("longPressMenu");
    });
  });

  describe("ShopV2CouponTicket (coupon codes)", () => {
    const coupon: ShopCoupon = {
      brandId: "brand-1",
      brandLogoUri: null,
      brandName: "Shopee",
      code: "DISCOUNT50",
      codeEnabled: true,
      description: "50 THB off",
      discount: 50,
      discountCurrency: "THB",
      discountType: "cash",
      endDate: "2099-12-31",
      endTime: "23:59",
      eligibility: null,
      id: "coupon-1",
      link: null,
      linkAvailable: true,
      maxCap: null,
      maxCapCurrency: null,
      minimumSpend: null,
      minimumSpendCurrency: null,
      name: "50 Off",
      oneTimeUse: true,
      remainingQuantity: 10,
      startDate: "2026-01-01",
      startTime: "00:00",
      termsAndConditions: null,
      totalQuantity: 10,
      usagePerUser: 1,
    };

    function renderCoupon() {
      return render(
        createElement(
          ToastProvider,
          {},
          createElement(ShopV2CouponTicket, {
            brandId: "brand-1",
            brandName: "Shopee",
            coupon,
            index: 0,
            now: new Date("2026-11-10T00:00:00Z").getTime(),
            onUseCoupon: vi.fn(),
          }),
        ),
      );
    }

    it("long press on coupon code plays longPressMenu, copies code, and plays valueCopied once", async () => {
      renderCoupon();

      const codeButton = screen.getByRole("button", { name: "Copy code DISCOUNT50" });
      const longPress = getLongPressHandler(codeButton);

      act(() => {
        longPress();
      });

      expect(state.haptic).toHaveBeenCalledWith("longPressMenu");
      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("DISCOUNT50"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
    });

    it("screen readers get copy action on coupon code via accessibilityActions", async () => {
      renderCoupon();

      const codeButton = screen.getByRole("button", { name: "Copy code DISCOUNT50" });
      const a11y = getA11yProps(codeButton);

      expect(a11y.accessibilityActions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "copy", label: expect.any(String) }),
        ]),
      );

      act(() => {
        a11y.onAccessibilityAction({ nativeEvent: { actionName: "copy" } });
      });

      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("DISCOUNT50"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
      expect(state.haptic).not.toHaveBeenCalledWith("longPressMenu");
    });
  });

  describe("ShopCouponDeals (legacy coupon deals)", () => {
    const coupon: ShopCoupon = {
      brandId: "brand-1",
      brandLogoUri: null,
      brandName: "Shopee",
      code: "DEAL20",
      codeEnabled: true,
      description: "20% off",
      discount: 20,
      discountCurrency: "%",
      discountType: "percent",
      endDate: "2099-12-31",
      endTime: "23:59",
      eligibility: null,
      id: "coupon-legacy-1",
      link: null,
      linkAvailable: true,
      maxCap: null,
      maxCapCurrency: null,
      minimumSpend: null,
      minimumSpendCurrency: null,
      name: "20% Off Deal",
      oneTimeUse: true,
      remainingQuantity: 5,
      startDate: "2026-01-01",
      startTime: "00:00",
      termsAndConditions: null,
      totalQuantity: 5,
      usagePerUser: 1,
    };

    function renderDeals() {
      return render(
        createElement(
          ToastProvider,
          {},
          createElement(ShopCouponDeals, {
            brandId: "brand-1",
            brandName: "Shopee",
            coupons: [coupon],
            emptySubtitle: "No deals",
            emptyTitle: "Empty",
            onRetry: vi.fn(),
            onUseCoupon: vi.fn(),
            status: "ready",
            title: "Deals",
          }),
        ),
      );
    }

    it("long press on legacy coupon code plays longPressMenu, copies code, and plays valueCopied once", async () => {
      renderDeals();

      const codeButton = screen.getByRole("button", { name: "Copy code DEAL20" });
      const longPress = getLongPressHandler(codeButton);

      act(() => {
        longPress();
      });

      expect(state.haptic).toHaveBeenCalledWith("longPressMenu");
      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("DEAL20"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
    });

    it("screen readers get copy action on legacy coupon code via accessibilityActions", async () => {
      renderDeals();

      const codeButton = screen.getByRole("button", { name: "Copy code DEAL20" });
      const a11y = getA11yProps(codeButton);

      expect(a11y.accessibilityActions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "copy", label: expect.any(String) }),
        ]),
      );

      act(() => {
        a11y.onAccessibilityAction({ nativeEvent: { actionName: "copy" } });
      });

      await waitFor(() => expect(state.copy).toHaveBeenCalledWith("DEAL20"));
      expect(state.haptic).toHaveBeenCalledWith("valueCopied");
      expect(state.haptic.mock.calls.filter(([m]) => m === "valueCopied")).toHaveLength(1);
      expect(state.haptic).not.toHaveBeenCalledWith("longPressMenu");
    });
  });
});
