import { createElement } from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type CapturedPaywallProps = {
  onDismiss?: () => void;
  options?: Record<string, unknown>;
  purchaseLogic?: {
    performPurchase: (args: {
      packageToPurchase: { packageType: string };
    }) => Promise<{ result: string }>;
    performRestore: () => Promise<{ result: string }>;
  };
};

const captured = vi.hoisted(() => ({
  paywallProps: null as CapturedPaywallProps | null,
}));

vi.mock("react-native-purchases-ui", () => ({
  PURCHASE_LOGIC_RESULT: {
    CANCELLATION: "CANCELLATION",
    ERROR: "ERROR",
    SUCCESS: "SUCCESS",
  },
  default: {
    Paywall: (props: CapturedPaywallProps) => {
      captured.paywallProps = props;
      return null;
    },
  },
}));

vi.mock("@mobile/config/featureFlags", () => ({
  isGoGoPassEnabled: vi.fn(() => true),
}));

import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import {
  GoGoPassPaywall,
  isGoGoPassPaywallSupported,
} from "./GoGoPassPaywall.native";

function renderPaywall(overrides: Record<string, unknown> = {}) {
  const performPurchase = vi.fn(async () => "active" as const);
  const performRestore = vi.fn(async () => true);
  const view = render(
    createElement(GoGoPassPaywall, {
      performPurchase,
      performRestore,
      ...overrides,
    }),
  );
  return { performPurchase, performRestore, view };
}

beforeEach(() => {
  captured.paywallProps = null;
  vi.mocked(isGoGoPassEnabled).mockReturnValue(true);
});

describe("GoGoPassPaywall (native)", () => {
  it("reports the paywall as supported on native", () => {
    expect(isGoGoPassPaywallSupported).toBe(true);
  });

  it("given the GoGoPass flag is off > then renders nothing", () => {
    vi.mocked(isGoGoPassEnabled).mockReturnValue(false);
    renderPaywall();
    expect(captured.paywallProps).toBeNull();
  });

  it("mounts the RevenueCat paywall with app-handled purchase logic", () => {
    renderPaywall();
    expect(captured.paywallProps).not.toBeNull();
    expect(captured.paywallProps?.purchaseLogic).toBeDefined();
    expect(
      typeof captured.paywallProps?.purchaseLogic?.performPurchase,
    ).toBe("function");
    expect(
      typeof captured.paywallProps?.purchaseLogic?.performRestore,
    ).toBe("function");
  });

  it("given an annual package tap > then runs the app purchase flow and reports SUCCESS", async () => {
    const { performPurchase } = renderPaywall();

    const result = await captured.paywallProps!.purchaseLogic!.performPurchase({
      packageToPurchase: { packageType: "ANNUAL" },
    });

    expect(performPurchase).toHaveBeenCalledWith("annual");
    expect(result).toEqual({ result: "SUCCESS" });
  });

  it("given a monthly package tap that is cancelled > then reports CANCELLATION", async () => {
    const { performPurchase } = renderPaywall({
      performPurchase: vi.fn(async () => "cancelled" as const),
    });
    void performPurchase;

    const result = await captured.paywallProps!.purchaseLogic!.performPurchase({
      packageToPurchase: { packageType: "MONTHLY" },
    });

    expect(result).toEqual({ result: "CANCELLATION" });
  });

  it("given the purchase flow errors > then reports ERROR", async () => {
    renderPaywall({ performPurchase: vi.fn(async () => "error" as const) });

    const result = await captured.paywallProps!.purchaseLogic!.performPurchase({
      packageToPurchase: { packageType: "ANNUAL" },
    });

    expect(result).toEqual({ result: "ERROR" });
  });

  it("given an unknown package type > then fails closed with ERROR and never purchases", async () => {
    const { performPurchase } = renderPaywall();

    const result = await captured.paywallProps!.purchaseLogic!.performPurchase({
      packageToPurchase: { packageType: "LIFETIME" },
    });

    expect(performPurchase).not.toHaveBeenCalled();
    expect(result).toEqual({ result: "ERROR" });
  });

  it("given a restore from the paywall > then maps the app restore result", async () => {
    const { performRestore } = renderPaywall();

    const success =
      await captured.paywallProps!.purchaseLogic!.performRestore();
    expect(performRestore).toHaveBeenCalledTimes(1);
    expect(success).toEqual({ result: "SUCCESS" });

    performRestore.mockResolvedValue(false);
    const failure =
      await captured.paywallProps!.purchaseLogic!.performRestore();
    expect(failure).toEqual({ result: "ERROR" });
  });

  it("forwards dismissal to the caller", () => {
    const onDismiss = vi.fn();
    renderPaywall({ onDismiss });
    captured.paywallProps?.onDismiss?.();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
