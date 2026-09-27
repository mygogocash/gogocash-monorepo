import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * S13 — where the contextual support chat entries sit on screens shared with
 * the legacy shell (in-app support chat plan §10.1): the FAQs footer and each
 * missing-order claim. Legacy, flag off or slot hidden renders nothing new.
 */

const state = vi.hoisted(() => ({
  variant: "v2" as "v2" | "legacy",
  supportChat: "live" as "live" | "hidden",
  push: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "entry-user",
    access_token: "entry-user-token",
  }),
}));
vi.mock("@mobile/navigation/CustomerShellProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/CustomerShellProvider")>()),
  useCustomerShellVariant: () => state.variant,
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return {
    ...actual,
    useSessionAppChrome: () => {
      const chrome = actual.useSessionAppChrome();
      return { ...chrome, features: { ...chrome.features, support_chat: state.supportChat } };
    },
  };
});
vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/faqs",
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => false,
    navigate: state.push,
    push: state.push,
    replace: vi.fn(),
    setParams: vi.fn(),
  }),
}));

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { ToastProvider } from "@mobile/components/Toast";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";
import { CustomerFaqsScreen } from "@mobile/screens/CustomerFaqsScreen";
import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";

const CLAIM = "6512a1b2c3d4e5f6a7b8c9d0";

function mount(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client }, createElement(ToastProvider, null, node)),
  );
}

function claim(id: string, merchantName: string) {
  return {
    id,
    merchantName,
    orderId: `ORDER-${merchantName}`,
    orderAmount: 10,
    currency: "THB",
    purchaseDate: "2026-09-20T00:00:00.000Z",
    remarks: "",
    status: "pending",
    submittedDate: "2026-09-20T01:00:00.000Z",
    resolvedAt: null,
  };
}

function backendClaims() {
  const client = {
    get: vi.fn((path: string) =>
      Promise.resolve(
        path.startsWith("/offer/claim-brands")
          ? { data: [{ id: "live-offer-1", brand: "Live Merchant", live: true }] }
          : { _id: "live-user-1", provider: "phone" },
      ),
    ),
    post: vi.fn(() =>
      Promise.resolve({
        data: [claim(CLAIM, "Shopee"), claim("legacy-row-7", "Lazada")],
        limit: 10,
        page: 1,
        total: 2,
        totalPages: 1,
      }),
    ),
    postFormData: vi.fn(),
  };
  vi.mocked(getSharedMobileApiClient).mockResolvedValue(client as never);
}

async function openClaimList() {
  fireEvent.click(
    await screen.findByRole("tab", { name: webMissingOrdersPage.sectionTabs.review }),
  );
  await screen.findByText("ORDER-Shopee");
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
  state.variant = "v2";
  state.supportChat = "live";
  state.push.mockReset();
  vi.mocked(getSharedMobileApiClient).mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("FAQs footer", () => {
  it("support chat on: 'Still need help? Chat with us' opens the thread from the FAQs", () => {
    mount(createElement(CustomerFaqsScreen));
    const footer = screen.getByTestId("faqs-support-chat");
    expect(within(footer).getByText("Still need help?")).toBeTruthy();
    fireEvent.click(within(footer).getByRole("button", { name: "Chat with us" }));
    expect(state.push).toHaveBeenCalledWith("/wallet/support?src=faqs_footer");
  });

  it.each([
    ["the legacy shell", () => (state.variant = "legacy")],
    ["the flag off", () => vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "0")],
    ["the market slot hidden", () => (state.supportChat = "hidden")],
  ])("renders no footer with %s", (_name, arrange) => {
    arrange();
    mount(createElement(CustomerFaqsScreen));
    expect(screen.getByTestId("faq-group-cashback")).toBeTruthy();
    expect(screen.queryByTestId("faqs-support-chat")).toBeNull();
  });
});

describe("missing-order claims", () => {
  it("support chat on: each claim with a real id offers 'Need a hand? Chat with us' about itself", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    backendClaims();
    mount(createElement(CustomerMissingOrdersScreen));
    await openClaimList();
    const buttons = screen.getAllByRole("button", { name: "Chat with us about this claim" });
    // The row without an ObjectId has nothing the API could check: no entry.
    expect(buttons).toHaveLength(1);
    expect(screen.getByTestId(`missing-order-claim-support-${CLAIM}`)).toBeTruthy();
    fireEvent.click(buttons[0]!);
    expect(state.push).toHaveBeenCalledWith(
      `/wallet/support?src=missing_order_detail&context=missing_order:${CLAIM}`,
    );
  });

  it("legacy shell: the claim cards are exactly as before", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    state.variant = "legacy";
    backendClaims();
    mount(createElement(CustomerMissingOrdersScreen));
    await openClaimList();
    expect(screen.queryByRole("button", { name: "Chat with us about this claim" })).toBeNull();
  });
});
