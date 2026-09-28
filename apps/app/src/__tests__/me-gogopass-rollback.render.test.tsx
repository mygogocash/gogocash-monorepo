import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";

/*
 * Rollback (brief section 10): "GOGOPASS_SALES_OPEN=false plus the app-chrome
 * gate off. Paid members keep their benefits." The chrome gate hides the
 * GoGoPass OFFER on the Me tab; a paying member keeps their card, including
 * the billing-issue warning, and a way into the manage view.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));
vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: vi.fn(),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));

const { chromeAnswer, sessionGoGoPass, statusHook } = vi.hoisted(() => ({
  chromeAnswer: vi.fn(),
  sessionGoGoPass: { current: "hidden" as "hidden" | "live" },
  statusHook: vi.fn(),
}));
// The session chrome (nav, menu rows): "hidden" is the rollback switch.
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  const { resolveAppChrome } = await import("@gogocash/contracts");
  const base = resolveAppChrome([], "TH");
  return {
    ...actual,
    useSessionAppChrome: () => ({
      ...base,
      features: { ...base.features, gogopass: sessionGoGoPass.current },
    }),
  };
});
// The market's own answer, which the promo (a sales surface) requires.
vi.mock("@mobile/billing/useGoGoPassChromeAnswer", () => ({
  useGoGoPassChromeAnswer: chromeAnswer,
}));
// Like the real hook, a disabled read reports idle with no data.
vi.mock("@mobile/screens/v2/me/useMeGoGoPassStatus", () => ({
  useMeGoGoPassStatus: statusHook,
}));

import { router } from "expo-router";
import { ToastProvider } from "@mobile/components/Toast";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerMeV2Screen } from "@mobile/screens/v2/me/CustomerMeV2Screen";

const MEMBER: GoGoPassSubscriptionStatusResponse = {
  allowedProductIds: ["gogopass_monthly_thb_v2"],
  appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
  currentPeriodEnd: "2026-10-27T05:00:00.000Z",
  enabled: true,
  entitlementId: "gogopass",
  isActive: true,
  status: "active",
  willRenew: true,
};

function serve(data: GoGoPassSubscriptionStatusResponse) {
  statusHook.mockImplementation((visible: boolean) =>
    visible
      ? { data, refetch: vi.fn(async () => undefined), state: "ready" }
      : { data: null, refetch: vi.fn(async () => undefined), state: "idle" },
  );
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        ToastProvider,
        {},
        createElement(
          CustomerShellContext.Provider,
          { value: "v2" },
          createElement(CustomerMeV2Screen),
        ),
      ),
    ),
  );
}

let pushed: string[] = [];

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  sessionGoGoPass.current = "hidden";
  chromeAnswer.mockReturnValue({ gogopass: "hidden", settled: true });
  pushed = [];
  resetSessionEntrances();
  vi.spyOn(router, "push").mockImplementation((href: unknown) => {
    pushed.push(String(href));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  statusHook.mockReset();
});

describe("Me tab > GoGoPass while the app-chrome gate is hidden", () => {
  it("a paying member in a billing issue still sees the fix-payment card", () => {
    serve({ ...MEMBER, billingIssue: true, store: "play_store" });
    mount();
    expect(screen.getByTestId("me-v2-gogopass-billing-issue")).toBeTruthy();
    expect(screen.getByText("Fix payment in Google Play")).toBeTruthy();
  });

  it("a paying member keeps the card and its way into the manage view", () => {
    serve({ ...MEMBER, store: "play_store" });
    mount();
    fireEvent.click(screen.getByTestId("me-v2-gogopass-active"));
    expect(pushed).toContain("/membership");
  });

  it("a non-member sees no offer: no promo, no win-back, no GoGoPass row", () => {
    serve({
      ...MEMBER,
      enrollment: { enrollmentOpen: true, maxMembers: 100 },
      isActive: false,
      status: "none",
    });
    mount();
    expect(screen.queryByTestId("me-v2-gogopass-promo")).toBeNull();
    expect(screen.queryByTestId("me-v2-gogopass-winback")).toBeNull();
    expect(screen.queryByTestId("me-v2-gogopass-loading")).toBeNull();
    expect(screen.queryByTestId("me-v2-row-/membership")).toBeNull();
  });
});

describe("Me tab > GoGoPass promo needs the market's real answer", () => {
  const PROSPECT = {
    ...MEMBER,
    enrollment: { enrollmentOpen: true, maxMembers: 100 },
    isActive: false,
    status: "none",
  };

  it("a failed chrome fetch (session chrome on the compiled default) shows no promo", () => {
    sessionGoGoPass.current = "live";
    chromeAnswer.mockReturnValue({ gogopass: null, settled: true });
    serve(PROSPECT);
    mount();
    expect(screen.queryByTestId("me-v2-gogopass-promo")).toBeNull();
  });

  it("the market answered live: the promo shows", () => {
    sessionGoGoPass.current = "live";
    chromeAnswer.mockReturnValue({ gogopass: "live", settled: true });
    serve(PROSPECT);
    mount();
    expect(screen.getByTestId("me-v2-gogopass-promo")).toBeTruthy();
  });
});
