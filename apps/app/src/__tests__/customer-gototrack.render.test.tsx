import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement, type ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// CustomerGoGoTrackScreen reaches i18n/LocaleProvider (-> CustomerLocaleRegionControl ->
// expo-localization -> expo-modules-core, which touches the native `expo` global that does
// not exist under happy-dom: "__DEV__ is not defined"). Device locale is not under test, so
// mock the module at the seam — the same pattern the discovery/wallet/auth render tests use.
// (No @mobile/observability mock needed: this screen imports no Sentry.)
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { CustomerGoGoTrackScreen } from "@mobile/screens/CustomerGoGoTrackScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { GOTOTRACK_MERCHANT_COPY } from "@mobile/gototrack/merchantPageCopy";
import { mapGoGoTrackMerchants } from "@mobile/gototrack/useGoGoTrackMerchants";
import { translateCopy } from "@mobile/i18n/messages";

function renderGoGoTrackScreen(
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

// The GoGoTrack shop page (`/gototrack/merchant/[id]`). Since the GoGoTrack
// page redesign (design approved 2026-10-23) this screen renders only the
// merchant flow; the page itself, with turning GoGoTrack on and off, is
// screens/guide/gototrack (gototrack-guide.render.test.tsx), and the old
// onboarding, permissions and settings sub-pages redirect there. The hub,
// onboarding, permissions and settings mounts and their source signals that
// used to live here went with those modes.
const gogoSenseSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerGoGoTrackScreen.tsx",
  ),
  "utf8",
);

const webDesignParitySource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../design/webDesignParity.ts",
  ),
  "utf8",
);

describe("CustomerGoGoTrackScreen (render)", () => {
  it("mounts the merchant flow without throwing", () => {
    expect(() => renderGoGoTrackScreen({ mode: "merchant" })).not.toThrow();
  });

  it("mounts the merchant flow with a merchantId without throwing", () => {
    expect(() =>
      renderGoGoTrackScreen({
        mode: "merchant",
        merchantId: "grocery-galaxy",
      }),
    ).not.toThrow();
  });
});

describe("CustomerGoGoTrackScreen every live brand (2026-10-19)", () => {
  it("given detection on and a brand with no Android package > then the merchant page starts it in GoGoLink", () => {
    const merchants = mapGoGoTrackMerchants([
      {
        merchant_id: "offer-involve-4942",
        merchant_name: "Gother",
        android_packages: [],
        domains: ["gother.com"],
        enabled: true,
      },
    ]);

    renderGoGoTrackScreen({
      capabilityOverride: "automatic",
      merchantCatalogOverride: merchants,
      merchantId: "offer-involve-4942",
      mode: "merchant",
    });

    expect(
      screen.getByText(
        "This store isn't detected automatically yet. Start in GoGoLink before you shop to earn cashback.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Start with GoGoLink")).toBeTruthy();
    expect(screen.queryByText("Tracking settings")).toBeNull();
  });

  it("given detection on and a mapped brand > then member words: reminders, never the raw Android package", () => {
    const merchants = mapGoGoTrackMerchants([
      {
        merchant_id: "merchant-shopee",
        merchant_name: "Shopee",
        android_packages: ["com.shopee.th"],
        enabled: true,
      },
    ]);

    const { container } = renderGoGoTrackScreen({
      capabilityOverride: "automatic",
      merchantCatalogOverride: merchants,
      merchantId: "merchant-shopee",
      mode: "merchant",
    });

    expect(screen.getByText(GOTOTRACK_MERCHANT_COPY.reminders)).toBeTruthy();
    expect(screen.getByText(GOTOTRACK_MERCHANT_COPY.remindsForShop)).toBeTruthy();
    expect(container.textContent).not.toContain("com.shopee.th");
    expect(container.textContent).not.toContain("Android packages");
    expect(container.textContent).not.toContain("merchantId");
    // The settings sub-page is gone: the GoGoTrack page is the one place for it.
    expect(screen.queryByText("Tracking settings")).toBeNull();
    expect(screen.getByText("GoGoTrack overview")).toBeTruthy();
  });

  it("given a store build > then no 'Play build' wording; the shop starts in GoGoLink", () => {
    const merchants = mapGoGoTrackMerchants([
      { merchant_id: "merchant-shopee", merchant_name: "Shopee", android_packages: ["com.shopee.th"], enabled: true },
    ]);

    const { container } = renderGoGoTrackScreen({
      capabilityOverride: "catalog",
      merchantCatalogOverride: merchants,
      merchantId: "merchant-shopee",
      mode: "merchant",
    });

    expect(screen.getByText(GOTOTRACK_MERCHANT_COPY.startInGoLink)).toBeTruthy();
    expect(container.textContent).not.toMatch(/Play build|Store-safe mode/);
    expect(screen.getByText("Start with GoGoLink")).toBeTruthy();
  });

  it("given an unknown shop id > then a plain sentence, not a route or package note", () => {
    const { container } = renderGoGoTrackScreen({
      capabilityOverride: "automatic",
      merchantCatalogOverride: [],
      merchantId: "grocery-galaxy",
      mode: "merchant",
    });

    expect(screen.getByText(GOTOTRACK_MERCHANT_COPY.notFound)).toBeTruthy();
    expect(container.textContent).not.toMatch(/Android package detection|this route/);
  });
});

describe("GoGoTrack shop page copy", () => {
  it("new member words > then read in Thai and Vietnamese", () => {
    for (const english of Object.values(GOTOTRACK_MERCHANT_COPY)) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
    expect(translateCopy(GOTOTRACK_MERCHANT_COPY.reminders, "th")).toBe("การเตือนอัตโนมัติ");
    expect(translateCopy(GOTOTRACK_MERCHANT_COPY.reminders, "vi")).toBe("Nhắc nhở tự động");
  });
});

describe("GoGoTrack route wiring", () => {
  it("the GoGoTrack route renders the single guide page with the native detector", () => {
    const routeSource = readFileSync("app/gototrack/index.tsx", "utf8");

    expect(routeSource).toContain("GoGoTrackGuideScreen");
    expect(routeSource).toContain("detector={gototrackDetector}");
  });

  it("the merchant route renders the shop page", () => {
    const routeSource = readFileSync("app/gototrack/merchant/[id].tsx", "utf8");

    expect(routeSource).toContain("CustomerGoGoTrackScreen");
    expect(routeSource).toContain('mode="merchant"');
  });

  it("old sub-page and legacy deep links redirect to the GoGoTrack page", () => {
    [
      "app/gototrack/onboarding.tsx",
      "app/gototrack/permissions.tsx",
      "app/gototrack/settings.tsx",
      "app/gototrack/timeline.tsx",
      "app/gototrack/recovery.tsx",
    ].forEach((routeFile) => {
      const routeSource = readFileSync(routeFile, "utf8");

      expect(routeSource).toContain('Redirect href="/gototrack"');
    });
  });
});

describe("CustomerGoGoTrackScreen — Wave B (B5) foundations adopted (source signals)", () => {
  it("renders inside AccountPageShell so desktop profile routes get the sidebar rail", () => {
    expect(gogoSenseSource).toContain("AccountPageShell");
    expect(gogoSenseSource).toContain("showProfileRail");
    expect(gogoSenseSource).not.toContain("styles.phoneFrame");
    expect(gogoSenseSource).not.toContain("CustomerDesktopFooterSlot");
  });

  it("the navigation CTAs name the silent navigate moment (navigation is silent, 2026-10-24)", () => {
    // The Link buttons used to buzz; the policy table says navigation is silent.
    expect(gogoSenseSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(gogoSenseSource).not.toContain('from "@mobile/lib/haptics"');
    expect(gogoSenseSource.match(/playHaptic\("navigate"\)/g)).toHaveLength(2);
  });

  it("caps the single-line labels with numberOfLines so they don't overflow in Thai", () => {
    // The eyebrow, title, CTA text and section/row titles are single-line labels that grow in
    // Thai; cap each to one line (additive prop). Multi-line bodies are left to wrap on purpose.
    expect(gogoSenseSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.eyebrow\}/,
    );
    expect(gogoSenseSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.title\}/,
    );
    expect(gogoSenseSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.sectionTitle\}/,
    );
    expect(gogoSenseSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.rowTitle\}/,
    );
    expect(gogoSenseSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.primaryButtonText\}/,
    );
    expect(gogoSenseSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.secondaryButtonText\}/,
    );
  });

  it("keeps merchant-detail copy aligned to the Android UsageStats MVP boundary", () => {
    expect(gogoSenseSource).toContain("GOTOTRACK_MERCHANT_COPY.reminders");
    expect(gogoSenseSource).toContain("Checking live merchant catalog.");
    expect(webDesignParitySource).toContain("Android Usage Access");
    expect(gogoSenseSource).not.toContain("Notification listener matching");
    expect(gogoSenseSource).not.toContain("notificationListenerEnabled");
    expect(gogoSenseSource).not.toContain("NotificationListenerService");
  });

  it("route guard > follows the build's GoGoTrack mode and the market's switch, as the Profile menu does", () => {
    expect(gogoSenseSource).toContain("getGoGoTrackMode");
    expect(gogoSenseSource).toContain('chrome.features.gototrack === "hidden"');
  });
});
