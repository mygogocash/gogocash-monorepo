import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Missing orders, the whole picked page wired to the real /missing-orders
 * screen (owner: "3 > apply", 2026-10-15). Today's rules, brand list, send
 * and claim list are reused as they are; only the page changes. A wide screen
 * or the mix off keeps today's page.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), navigate: vi.fn(), push: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 393 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: nav.navigate, push: nav.push, replace: vi.fn() }),
  };
});

vi.mock("@mobile/components/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "missing-orders-user", access_token: "missing-orders-user-token" }),
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: vi.fn(async () => ({
    getSession: async () => ({ _id: "missing-orders-user", access_token: "missing-orders-user-token" }),
  })),
}));

import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { ApiError } from "@mobile/api/client";
import { findRefreshControls, getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

const CLAIM = {
  currency: "THB",
  id: "claim-1042",
  merchantName: "Shopee",
  orderAmount: 1250,
  orderId: "240915ABCD1234",
  purchaseDate: "2026-09-15",
  remarks: "",
  resolvedAt: null,
  status: "pending",
  submittedDate: "2026-09-20T09:40:00.000Z",
};

let claims: unknown[] = [];

function backendClient() {
  const get = vi.fn((path: string) => {
    if (path.startsWith("/offer/claim-brands")) {
      return Promise.resolve({ data: [{ id: "live-offer-1", brand: "Live Merchant", live: true }] });
    }
    return Promise.resolve({ _id: "missing-orders-user", provider: "phone" });
  });
  const post = vi.fn(() =>
    Promise.resolve({ data: claims, limit: 10, page: 1, total: claims.length, totalPages: claims.length ? 1 : 0 }),
  );
  const postFormData = vi.fn(() => Promise.resolve({ id: "claim-new-77" }));
  const client = { get, post, postFormData, postFormDataWithProgress: vi.fn() };
  vi.mocked(getSharedMobileApiClient).mockResolvedValue(client as never);
  return client;
}

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, null, createElement(CustomerMissingOrdersScreen))),
  );
}

async function fillForm() {
  fireEvent.click(await screen.findByRole("button", { name: /^Store or marketplace/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Live Merchant" }));
  fireEvent.change(screen.getByLabelText("Order ID"), { target: { value: "GC-2026-0001" } });
  fireEvent.change(screen.getByLabelText("Purchase Amount in THB"), { target: { value: "1250" } });
  fireEvent.change(screen.getByLabelText("Purchase Date"), { target: { value: "2026-10-01" } });
}

beforeEach(() => {
  claims = [];
  screenSize.width = 393;
  nav.push.mockReset();
  nav.navigate.mockReset();
  nav.back.mockReset();
  vi.mocked(openExternalUrl).mockReset();
  vi.mocked(getSharedMobileApiClient).mockReset();
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideMissing");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Missing orders · the picked page on the real screen", () => {
  it("page > given the mix on a phone > shows the new page instead of today's", () => {
    backendClient();
    renderScreen();
    expect(screen.getByTestId("missing-guide-fill")).toBeTruthy();
    expect(screen.queryByText("Clear Data")).toBeNull();
  });

  it("page > given the mix off > keeps today's page", () => {
    backendClient();
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "none");
    renderScreen();
    expect(screen.queryByTestId("missing-guide-fill")).toBeNull();
    expect(screen.getByText("Clear Data")).toBeTruthy();
  });

  it("page > given a wide screen > keeps today's page", () => {
    backendClient();
    screenSize.width = 1280;
    renderScreen();
    expect(screen.queryByTestId("missing-guide-fill")).toBeNull();
  });

  it("back > given the back button > goes back the phone's way, as Personal information does (owner, 2026-10-18)", () => {
    backendClient();
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it("next > given an empty form > says what is missing and opens nothing", async () => {
    backendClient();
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Fill in the store, order ID, amount and purchase date");
    expect(screen.queryByTestId("missing-guide-check")).toBeNull();
  });

  it("send > given a filled form > check pop-up → today's send → claim sent → View claim status opens the list", async () => {
    const client = backendClient();
    renderScreen();
    await fillForm();
    // The profile (whose id the send needs) races the first tap; a member would simply tap again.
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByTestId("missing-guide-check")).toBeTruthy();
    });
    const sheet = screen.getByTestId("missing-guide-check");
    expect(within(sheet).getByText("Live Merchant")).toBeTruthy();
    expect(within(sheet).getByText("1,250.00 THB")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Submit claim" }));
    });
    await waitFor(() => expect(client.postFormData).toHaveBeenCalledTimes(1));
    const [path, body] = client.postFormData.mock.calls[0] as unknown as [string, FormData];
    expect(path).toBe("/offer/saveMissingOrder");
    expect(body.get("orderId")).toBe("GC-2026-0001");
    expect(await screen.findByRole("heading", { name: "Claim sent" })).toBeTruthy();
    expect(screen.getByText("Live Merchant · GC-2026-0001")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy claim-new-77" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View claim status" }));
    expect(await screen.findByTestId("missing-guide-claims")).toBeTruthy();
  });

  // #3094 — #3570 left the repeat-claim refusal out because production's API
  // had none. With the API refusing a repeat, the picked page shows the same
  // member-facing words as today's page and never shows "Claim sent".
  it("send > given a repeat claim for an order already tracked > shows the tracked status in words, not Claim sent", async () => {
    const client = backendClient();
    client.postFormData.mockImplementation(() =>
      Promise.reject(
        new ApiError(
          "We already tracked this order.",
          409,
          "MISSING_ORDER_ALREADY_TRACKED",
          undefined,
          undefined,
          { trackedStatus: "pending" },
        ),
      ),
    );
    renderScreen();
    await fillForm();
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByTestId("missing-guide-check")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.click(
        within(screen.getByTestId("missing-guide-check")).getByRole("button", {
          name: "Submit claim",
        }),
      );
    });

    await waitFor(() => expect(client.postFormData).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(
        "We already tracked this order. It is waiting for the shop's confirmation.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/HTTP 409/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Claim sent" })).toBeNull();
  });

  // Owner decision, 13 Nov 2026 (claim form round 2): a refused claim shows
  // one line that says what to fix, never "HTTP 400: …" in English.
  it("send > given the server refuses the amount > shows the line that says what to fix, no HTTP code", async () => {
    const client = backendClient();
    client.postFormData.mockImplementation(() =>
      Promise.reject(new ApiError("Amount must be more than 0.", 400)),
    );
    renderScreen();
    await fillForm();
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByTestId("missing-guide-check")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.click(
        within(screen.getByTestId("missing-guide-check")).getByRole("button", {
          name: "Submit claim",
        }),
      );
    });

    expect(await screen.findByText("Enter an amount above 0 baht.")).toBeTruthy();
    expect(screen.queryByText(/HTTP 400/)).toBeNull();
  });

  it("sent > given Continue Shopping > goes to the brands, as today's Shop More does", async () => {
    backendClient();
    renderScreen();
    await fillForm();
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByTestId("missing-guide-check")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("missing-guide-check")).getByRole("button", { name: "Submit claim" }));
    });
    fireEvent.click(await screen.findByRole("button", { name: "Continue Shopping" }));
    expect(nav.push).toHaveBeenCalledWith("/brand");
  });

  it("list > given a claim > its row opens the details; chat goes to LINE OA while in-app chat is off", async () => {
    claims = [CLAIM];
    backendClient();
    renderScreen();
    fireEvent.click(screen.getByRole("tab", { name: "Under review" }));
    fireEvent.click(await screen.findByRole("button", { name: /Shopee/ }));
    const sheet = screen.getByTestId("missing-guide-details");
    fireEvent.click(within(sheet).getByRole("button", { name: "Chat with us about this claim" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://lin.ee/7om5sAr");
  });

  it("list > given no claims yet > the empty state", async () => {
    backendClient();
    renderScreen();
    fireEvent.click(screen.getByRole("tab", { name: "Under review" }));
    expect(await screen.findByText("No missing conversions yet")).toBeTruthy();
  });

  it("list > given a status chip > the server is asked for that status", async () => {
    claims = [CLAIM];
    const client = backendClient();
    renderScreen();
    fireEvent.click(screen.getByRole("tab", { name: "Under review" }));
    await screen.findByRole("button", { name: /Shopee/ });
    fireEvent.click(screen.getByRole("button", { name: "Rejected" }));
    await waitFor(() => {
      const bodies = client.post.mock.calls.map((call) => (call as unknown as [string, { status?: string }])[1]);
      expect(bodies.some((body) => body.status === "rejected")).toBe(true);
    });
  });

  it("refresh > given a pull on the claim list > one RefreshControl on the page's scroll, and the list is read again", async () => {
    claims = [CLAIM];
    const client = backendClient();
    const { container } = renderScreen();
    fireEvent.click(screen.getByRole("tab", { name: "Under review" }));
    await screen.findByRole("button", { name: /Shopee/ });
    const control = getOnlyRefreshControl(container);
    // On the list page's own scroller (the page's root wraps it).
    expect(control.element?.contains(within(screen.getByTestId("missing-guide-claims")).getByTestId("keyboard-aware-scroll"))).toBe(true);
    const listReadsBefore = client.post.mock.calls.length;
    claims = [CLAIM, { ...CLAIM, id: "claim-1043", merchantName: "Lazada", orderId: "240916WXYZ5678" }];
    await pullToRefresh(container);
    expect(client.post.mock.calls.length).toBeGreaterThan(listReadsBefore);
    expect(await screen.findByRole("button", { name: /Lazada/ })).toBeTruthy();
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("refresh > given the claim form > no pull to refresh (a form, nothing to re-read)", () => {
    backendClient();
    const { container } = renderScreen();
    expect(screen.getByTestId("missing-guide-fill")).toBeTruthy();
    expect(findRefreshControls(container)).toHaveLength(0);
  });

  // Owner pick A, 13 Nov 2026: while uploads are off the receipt box is hidden,
  // not shown with an "unavailable" note. It comes back when uploads go on.
  it("photos > given uploads off > the receipt box is hidden", () => {
    backendClient();
    renderScreen();
    expect(screen.queryByText("Screenshots or receipts")).toBeNull();
    expect(
      screen.queryByText(
        "Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.",
      ),
    ).toBeNull();
  });

  it("photos > given uploads on for this web build > the 3-to-a-row grid takes picked images", async () => {
    vi.stubEnv("EXPO_PUBLIC_MISSING_ORDER_EVIDENCE", "1");
    backendClient();
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Add images" }));
    const input = document.querySelector('[data-testid="missing-order-evidence-input"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["png"], "receipt-1.png", { type: "image/png" })] });
    fireEvent.change(input);
    expect(await screen.findByText("1/5")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Remove image" })).toHaveLength(1);
  });
});
