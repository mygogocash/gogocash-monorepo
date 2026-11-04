import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@mobile/config/featureFlags", () => ({
  isGoGoPassEnabled: vi.fn(() => true),
}));

import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { haptics } from "@mobile/lib/haptics";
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
  vi.mocked(isGoGoPassEnabled).mockReturnValue(true);
});

describe("GoGoPassPaywall (native)", () => {
  it("reports the paywall as supported on native", () => {
    expect(isGoGoPassPaywallSupported).toBe(true);
  });

  it("never mounts the generic RevenueCat paywall template", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(
      resolve(here, "GoGoPassPaywall.native.tsx"),
      "utf8",
    );
    expect(source).not.toContain("react-native-purchases-ui");
    expect(source).not.toContain("RevenueCatUI");
    expect(source).toContain("GoGoPassBrandedCheckout");
  });

  it("given the GoGoPass flag is off > then renders nothing", () => {
    vi.mocked(isGoGoPassEnabled).mockReturnValue(false);
    renderPaywall();
    expect(screen.queryByText("Monthly")).toBeNull();
    expect(screen.queryByText("Start free for 3 months — then ฿490/year")).toBeNull();
  });

  it("mounts the branded checkout with annual pre-selected", () => {
    renderPaywall();
    expect(screen.getByText("Monthly")).toBeTruthy();
    expect(screen.getByText("Annual")).toBeTruthy();
    expect(screen.getByText("Start free for 3 months — then ฿490/year")).toBeTruthy();
  });

  it("given the annual CTA > then runs the app purchase flow for annual", async () => {
    const { performPurchase } = renderPaywall();

    fireEvent.click(screen.getByText("Start free for 3 months — then ฿490/year"));
    await vi.waitFor(() => {
      expect(performPurchase).toHaveBeenCalledWith("annual");
    });
  });

  it("given monthly is selected > then purchases monthly only", async () => {
    const { performPurchase } = renderPaywall();

    fireEvent.click(screen.getByText("Monthly"));
    fireEvent.click(screen.getByText("Start free for 3 months — then ฿49/month"));

    await vi.waitFor(() => {
      expect(performPurchase).toHaveBeenCalledWith("monthly");
    });
    expect(performPurchase).not.toHaveBeenCalledWith("annual");
  });

  it("forwards dismissal to the caller", () => {
    const onDismiss = vi.fn();
    renderPaywall({ onDismiss });

    fireEvent.click(screen.getByLabelText("Close"));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not purchase on dismiss", () => {
    const { performPurchase } = renderPaywall({ onDismiss: vi.fn() });

    fireEvent.click(screen.getByLabelText("Close"));

    expect(performPurchase).not.toHaveBeenCalled();
  });

  it("restore on the paywall runs the app restore flow only", async () => {
    const { performPurchase, performRestore } = renderPaywall();

    fireEvent.click(screen.getByText("Restore purchases"));

    await vi.waitFor(() => {
      expect(performRestore).toHaveBeenCalledOnce();
    });
    expect(performPurchase).not.toHaveBeenCalled();
  });

  it("haptics > the other plan ticks a selection, the picked one is silent, and the purchase tap knocks commit first", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      const { performPurchase } = renderPaywall();

      fireEvent.click(screen.getByText("Annual")); // already picked
      expect(moment).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText("Monthly"));
      expect(moment.mock.calls).toEqual([["valueChanged"]]);

      fireEvent.click(screen.getByText("Start free for 3 months — then ฿49/month"));
      await vi.waitFor(() => {
        expect(performPurchase).toHaveBeenCalledWith("monthly");
      });
      expect(moment.mock.calls).toEqual([["valueChanged"], ["commit"]]);
      expect(moment.mock.invocationCallOrder[1]).toBeLessThan(performPurchase.mock.invocationCallOrder[0]);
    } finally {
      moment.mockRestore();
    }
  });
});
