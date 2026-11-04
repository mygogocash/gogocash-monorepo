import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerProfileOffersScreen } from "@mobile/screens/CustomerProfileOffersScreen";
import type { MyOfferRow } from "@mobile/api/offersMapper";
import { OfferGuide } from "@mobile/screens/guide/offer/OfferGuide";

// Render coverage for the redesigned My Offer guide (#3673). The harness
// defaults to fixtures, so demo Agoda/Shopee rows still mount — live mode is
// pinned by resolveMyOfferRows unit tests (never fall back to those demos).
function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, createElement(CustomerProfileOffersScreen)),
    ),
  );
}

const offersSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerProfileOffersScreen.tsx"),
  "utf8",
);
const offerGuideSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/guide/offer/OfferGuide.tsx"),
  "utf8",
);
const offerModelSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/guide/offer/offerGuideModel.ts"),
  "utf8",
);

describe("CustomerProfileOffersScreen (render)", () => {
  it("renders the guide title and supporting body", () => {
    renderScreen();
    expect(screen.getByText("My Offer")).toBeTruthy();
    expect(
      screen.getByText(
        "Activated cashback offers from your GoGoCash account, including each deeplink and created date.",
      ),
    ).toBeTruthy();
  });

  it("fixtures mode renders both demo offer rows with name, date, and Copy Link", () => {
    renderScreen();
    expect(screen.getByText("Agoda Summer Cashback")).toBeTruthy();
    expect(screen.getByText("28 Mar 2026")).toBeTruthy();
    expect(screen.getByText("Shopee Daily Deal")).toBeTruthy();
    expect(screen.getByText("22 Mar 2026")).toBeTruthy();
    expect(screen.getAllByLabelText("Copy Link").length).toBe(2);
  });

  it("mounts without throwing inside a QueryClientProvider", () => {
    expect(() => renderScreen()).not.toThrow();
  });
});

describe("CustomerProfileOffersScreen — #3673 live demos gated + guide kit", () => {
  it("wires resolveMyOfferRows so live never falls back to hard-coded demos", () => {
    expect(offersSource).toContain("resolveMyOfferRows");
    expect(offersSource).toContain("MY_OFFER_FIXTURE_ROWS");
    expect(offersSource).not.toMatch(/:\s*myOfferRows\b/);
    expect(offersSource).not.toContain("Agoda Summer Cashback");
    expect(offersSource).not.toContain("Shopee Daily Deal");
  });

  it("keeps demo brand names only in the fixtures model", () => {
    expect(offerModelSource).toContain("Agoda Summer Cashback");
    expect(offerModelSource).toContain("Shopee Daily Deal");
  });

  it("uses the guide kit (empty state, guide text, round back)", () => {
    expect(offerGuideSource).toContain("GuideEmptyState");
    expect(offerGuideSource).toContain("GuideRoundButton");
    expect(offerGuideSource).toContain('from "@mobile/design/guide/GuideText"');
    expect(offerGuideSource).toContain("useGuide");
  });

  it("imports useToast and shows a copy-confirmation toast on copy-to-clipboard", () => {
    expect(offersSource).toContain('from "@mobile/hooks/useToast"');
    expect(offersSource).toContain("useToast(");
    expect(offersSource).toContain(".show(");
  });

  it("reuses the existing translated 'Copied to clipboard' string for the toast (no new copy)", () => {
    expect(offersSource).toContain('tc("Copied to clipboard")');
  });

  it("ticks valueCopied on copy, not success (haptic language, 2026-10-24)", () => {
    expect(offersSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(offersSource).not.toContain('from "@mobile/lib/haptics"');
    expect(offersSource).toMatch(/toast\.show\(tc\("Copied to clipboard"\)\);\s*playHaptic\("valueCopied"\);/);
  });

  it("gives the copy control a hitSlop so the tap target reaches 44px", () => {
    expect(offerGuideSource).toContain("hitSlop=");
  });
});

// #4938 (D12): Shopee TH's terms forbid sharing its links in chat apps, so a
// row the API marks has no Copy Link; every other row keeps it.
describe("OfferGuide share-restricted rows (#4938)", () => {
  const rows: MyOfferRow[] = [
    {
      createdAt: "1 Nov 2026",
      deeplink: "",
      id: "shopee-th",
      offer_id: "5031",
      offer_name: "Shopee TH",
      shareRestricted: true,
    },
    {
      createdAt: "1 Nov 2026",
      deeplink: "https://invl.me/member-link",
      id: "lazada",
      offer_id: "7",
      offer_name: "Lazada",
      shareRestricted: false,
    },
  ];

  function renderGuide() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          ToastProvider,
          {},
          createElement(OfferGuide, { onBack: vi.fn(), onCopyLink: vi.fn(), rows }),
        ),
      ),
    );
  }

  it("hides Copy Link on a share-restricted row but keeps the row", () => {
    renderGuide();
    const restricted = within(screen.getByTestId("offer-row-5031"));
    expect(restricted.getByText("Shopee TH")).toBeTruthy();
    expect(restricted.queryByLabelText("Copy Link")).toBeNull();
  });

  it("keeps Copy Link on every other row", () => {
    renderGuide();
    expect(within(screen.getByTestId("offer-row-7")).getByLabelText("Copy Link")).toBeTruthy();
    expect(screen.getAllByLabelText("Copy Link")).toHaveLength(1);
  });
});
