import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement, type ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const viewport = vi.hoisted(() => ({ width: 390, height: 844 }));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: viewport.height,
      scale: 2,
      width: viewport.width,
    }),
  };
});

import { CustomerGoGoTrackScreen } from "@mobile/screens/CustomerGoGoTrackScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { GOTOTRACK_MERCHANT_COPY } from "@mobile/gototrack/merchantPageCopy";
import { mapGoGoTrackMerchants } from "@mobile/gototrack/useGoGoTrackMerchants";

function renderMerchant(
  props: ComponentProps<typeof CustomerGoGoTrackScreen>,
) {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(CustomerGoGoTrackScreen, props),
    ),
  );
}

const MERCHANTS = mapGoGoTrackMerchants([
  {
    merchant_id: "merchant-shopee",
    merchant_name: "Shopee",
    android_packages: ["com.shopee.th"],
    logo_url: "https://media.gogocash.co/brands/shopee/logo.webp",
    enabled: true,
  },
]);

describe("GoGoTrack merchant guide (#3674)", () => {
  beforeEach(() => {
    viewport.width = 390;
    viewport.height = 844;
  });

  it("phone + automatic > then the guide board keeps supported-shop check and cashback start", () => {
    renderMerchant({
      capabilityOverride: "automatic",
      merchantCatalogOverride: MERCHANTS,
      merchantId: "merchant-shopee",
      mode: "merchant",
    });

    expect(screen.getByTestId("gototrack-merchant-guide")).toBeTruthy();
    expect(screen.getByLabelText("Shopee logo")).toBeTruthy();
    expect(screen.getByText("Shopee")).toBeTruthy();
    expect(screen.getByText(GOTOTRACK_MERCHANT_COPY.reminders)).toBeTruthy();
    expect(screen.getByText(GOTOTRACK_MERCHANT_COPY.remindsForShop)).toBeTruthy();
    expect(screen.getByText("Live catalog marks this merchant as supported.")).toBeTruthy();
    // Cashback session start stays available via overview; mapped shops stay on-device.
    expect(screen.getByRole("button", { name: "GoGoTrack overview" })).toBeTruthy();
    expect(screen.queryByText("Merchant tracking detail")).toBeNull();
  });

  it("phone + automatic + unmapped shop > then Start with GoGoLink is the cashback session start", () => {
    const unmapped = mapGoGoTrackMerchants([
      {
        merchant_id: "offer-involve-4942",
        merchant_name: "Gother",
        android_packages: [],
        domains: ["gother.com"],
        enabled: true,
      },
    ]);

    renderMerchant({
      capabilityOverride: "automatic",
      merchantCatalogOverride: unmapped,
      merchantId: "offer-involve-4942",
      mode: "merchant",
    });

    expect(screen.getByTestId("gototrack-merchant-guide")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start with GoGoLink" })).toBeTruthy();
  });

  it("desktop width > then the old AccountPageShell shop page stays as fallback", () => {
    viewport.width = 1280;

    renderMerchant({
      capabilityOverride: "automatic",
      merchantCatalogOverride: MERCHANTS,
      merchantId: "merchant-shopee",
      mode: "merchant",
    });

    expect(screen.queryByTestId("gototrack-merchant-guide")).toBeNull();
    expect(screen.getByText("Merchant tracking detail")).toBeTruthy();
  });

  it("catalog mode on phone > then the old shop page stays as fallback", () => {
    renderMerchant({
      capabilityOverride: "catalog",
      merchantCatalogOverride: MERCHANTS,
      merchantId: "merchant-shopee",
      mode: "merchant",
    });

    expect(screen.queryByTestId("gototrack-merchant-guide")).toBeNull();
    expect(screen.getByText("Merchant cashback detail")).toBeTruthy();
    expect(screen.getByText("Start with GoGoLink")).toBeTruthy();
  });

  it("onboarding and settings routes > then still redirect to /gototrack", () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
    for (const route of ["app/gototrack/onboarding.tsx", "app/gototrack/settings.tsx"]) {
      const source = readFileSync(resolve(root, route), "utf8");
      expect(source).toContain('Redirect href="/gototrack"');
    }
  });
});
