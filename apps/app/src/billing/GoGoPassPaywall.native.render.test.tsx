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
    expect(screen.queryByText("Get ฿490/year")).toBeNull();
  });

  it("mounts the branded checkout with annual pre-selected", () => {
    renderPaywall();
    expect(screen.getByText("Monthly")).toBeTruthy();
    expect(screen.getByText("Annual")).toBeTruthy();
    expect(screen.getByText("Get ฿490/year")).toBeTruthy();
  });

  it("given the annual CTA > then runs the app purchase flow for annual", async () => {
    const { performPurchase } = renderPaywall();

    fireEvent.click(screen.getByText("Get ฿490/year"));
    await vi.waitFor(() => {
      expect(performPurchase).toHaveBeenCalledWith("annual");
    });
  });

  it("given monthly is selected > then purchases monthly only", async () => {
    const { performPurchase } = renderPaywall();

    fireEvent.click(screen.getByText("Monthly"));
    fireEvent.click(screen.getByText("Start for ฿49/month"));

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
});
