import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same seam mocks as customer-account-settings.render.test.tsx — the screen
// pulls locale, session, auth and API modules that need happy-dom stand-ins.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const clientGet = vi.fn(async () => ({
  email: { enabled: false, available: true, comingSoon: false },
  line: { enabled: false, available: false, comingSoon: true },
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: clientGet,
    patch: vi.fn(),
    post: vi.fn(),
  }),
  resetSharedMobileApiClientForTests: () => {},
}));

const activeSession = vi.hoisted(() => ({
  _id: "user-a",
  access_token: "backend-user-a",
  email: "seeker@example.com",
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => activeSession,
  }),
  resetSharedSessionStoreForTests: () => {},
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => activeSession,
}));
vi.mock("@mobile/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@mobile/auth/session")>(
    "@mobile/auth/session",
  );
  return {
    ...actual,
    resolveMobileSessionFirebaseId: () => "firebase-user-a",
  };
});
vi.mock("@mobile/auth/useMobileLogout", () => ({
  useMobileLogout: () => ({ logout: vi.fn(), pending: false }),
}));
vi.mock("@mobile/auth/emailPasswordAuth", () => ({
  changeEmailPassword: vi.fn(),
  getEmailPasswordCredentialOwner: () => Promise.resolve(null),
  hasEmailPasswordCredential: () => false,
}));

// The seams under test: platform Customer Center support and the billing hook.
const billingHarness = vi.hoisted(() => ({
  centerSupported: true,
  manageSubscription: vi.fn(async () => true),
  phase: "ready" as string,
  status: { isActive: true } as { isActive: boolean } | null,
  supportsManageSubscription: true,
}));

vi.mock("@mobile/billing/revenuecatCustomerCenter", () => ({
  revenueCatCustomerCenterClient: {
    presentCustomerCenter: vi.fn(async () => undefined),
    get supportsCustomerCenter() {
      return billingHarness.centerSupported;
    },
  },
}));

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({
  useGoGoPassPurchase: () => ({
    canPurchase: false,
    errorCode: null,
    manageSubscription: billingHarness.manageSubscription,
    paywallReady: false,
    phase: billingHarness.phase,
    preparePaywall: vi.fn(async () => false),
    purchase: vi.fn(async () => false),
    purchaseWithOutcome: vi.fn(async () => "error" as const),
    reconcile: vi.fn(),
    refresh: vi.fn(),
    restore: vi.fn(async () => false),
    status: billingHarness.status,
    supportsManageSubscription: billingHarness.supportsManageSubscription,
    supportsRestore: false,
    unavailableReason: null,
  }),
}));

import { CustomerAccountSettingsScreen } from "@mobile/screens/CustomerAccountSettingsScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

const renderScreen = () =>
  render(
    createElement(
      ThemeProvider,
      {},
      createElement(
        LocaleProvider,
        {},
        createElement(
          ToastProvider,
          {},
          createElement(CustomerAccountSettingsScreen),
        ),
      ),
    ),
  );

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  // GoGoPass fails closed (brief section 9): only "1" shows the manage row.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  billingHarness.centerSupported = true;
  billingHarness.manageSubscription.mockReset();
  billingHarness.manageSubscription.mockResolvedValue(true);
  billingHarness.phase = "ready";
  billingHarness.status = { isActive: true };
  billingHarness.supportsManageSubscription = true;
});

describe("CustomerAccountSettingsScreen > Manage subscription (Customer Center)", () => {
  it("given an active member on a supporting platform > then the row opens the Customer Center", async () => {
    renderScreen();

    const row = await screen.findByText("Manage subscription");
    fireEvent.click(row);

    await waitFor(() => {
      expect(billingHarness.manageSubscription).toHaveBeenCalledTimes(1);
    });
  });

  it("given the platform has no Customer Center (web) > then the row never renders", async () => {
    billingHarness.centerSupported = false;
    renderScreen();

    await screen.findByText("Open GoGoPass");
    expect(screen.queryByText("Manage subscription")).toBeNull();
  });

  it("given no active membership > then the row is hidden", async () => {
    billingHarness.status = { isActive: false };
    renderScreen();

    await screen.findByText("Open GoGoPass");
    expect(screen.queryByText("Manage subscription")).toBeNull();
  });

  it("given the Customer Center fails to open > then a toast explains the failure", async () => {
    billingHarness.manageSubscription.mockResolvedValue(false);
    renderScreen();

    fireEvent.click(await screen.findByText("Manage subscription"));

    expect(
      await screen.findByText(
        "Could not open subscription management. Please try again.",
      ),
    ).toBeTruthy();
  });
});
