import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Foldable plan, slice 1.4 (knowledge/surfaces/foldable-dual-pane.md).
 *
 * Below the desktop line (1024dp) the picked phone page draws the claim form at
 * the root; above it the wide page draws the form inside the Profile frame. A
 * tablet turned sideways or a window resize crosses the line and remounts the
 * form. These tests type a claim, or send one, on one side and cross the line.
 */
const screenSize = vi.hoisted(() => ({ width: 1023 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 800, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  };
});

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
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";

function backendClient() {
  const get = vi.fn((path: string) => {
    if (path.startsWith("/offer/claim-brands")) {
      return Promise.resolve({ data: [{ id: "live-offer-1", brand: "Live Merchant", live: true }] });
    }
    return Promise.resolve({ _id: "missing-orders-user", provider: "phone" });
  });
  const post = vi.fn(() => Promise.resolve({ data: [], limit: 10, page: 1, total: 0, totalPages: 0 }));
  const postFormData = vi.fn(() => Promise.resolve({ id: "claim-new-77" }));
  const client = { get, post, postFormData, postFormDataWithProgress: vi.fn() };
  vi.mocked(getSharedMobileApiClient).mockResolvedValue(client as never);
  return client;
}

/** One QueryClient for the whole test, so a rerender is the same app at a new width. */
function mountScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, null, createElement(CustomerMissingOrdersScreen)),
    );
  const view = render(tree());
  return {
    at(width: number) {
      screenSize.width = width;
      view.rerender(tree());
    },
  };
}

async function fillPhoneForm() {
  fireEvent.click(await screen.findByRole("button", { name: /^Store or marketplace/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Live Merchant" }));
  fireEvent.change(screen.getByLabelText("Order ID"), { target: { value: "GC-2026-0001" } });
  fireEvent.change(screen.getByLabelText("Purchase Amount in THB"), { target: { value: "1250" } });
  fireEvent.change(screen.getByLabelText("Purchase Date"), { target: { value: "2026-10-01" } });
}

async function fillWideForm() {
  await waitFor(() => {
    expect(screen.queryByRole("progressbar", { name: /Loading merchant catalog/ })).toBeNull();
  });
  fireEvent.click(screen.getByText(/^Store or marketplace/));
  fireEvent.click(await screen.findByRole("button", { name: "Live Merchant" }));
  fireEvent.change(screen.getByPlaceholderText("Order ID *"), { target: { value: "GC-2026-0001" } });
  fireEvent.change(screen.getByPlaceholderText("Purchase Amount in THB *"), { target: { value: "1250" } });
  fireEvent.change(screen.getByLabelText("Purchase Date"), { target: { value: "2026-10-01" } });
}

/** The profile (whose id the send needs) races the first tap; a member would simply tap again. */
async function sendWideClaim(client: ReturnType<typeof backendClient>) {
  await waitFor(() => {
    if (client.postFormData.mock.calls.length === 0) {
      fireEvent.click(screen.getAllByText("Submit claim")[0]);
    }
    expect(client.postFormData).toHaveBeenCalledTimes(1);
  });
}

const phonePage = () => screen.queryByTestId("missing-guide-fill");
/** Only an empty field shows the placeholder, so this also proves the field is empty. */
const wideOrderId = () => (screen.getByPlaceholderText("Order ID *") as HTMLInputElement).value;
const wideClaimList = () => screen.findByText("Your missing conversions");

beforeEach(() => {
  screenSize.width = 1023;
  vi.mocked(getSharedMobileApiClient).mockReset();
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideMissing");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Missing orders across the desktop line", () => {
  it("given a claim typed on the phone page > when the window crosses 1024 and back > then each page shows the typed claim", async () => {
    backendClient();
    const app = mountScreen();
    await fillPhoneForm();

    app.at(1024);
    expect(phonePage()).toBeNull();
    // A filled outlined field drops its placeholder for the floating label, so find it by value.
    expect(screen.getByDisplayValue("GC-2026-0001")).toBeTruthy();
    expect(screen.getByDisplayValue("1250")).toBeTruthy();
    expect(screen.getByText("Live Merchant")).toBeTruthy();

    app.at(1023);
    expect(phonePage()).not.toBeNull();
    expect((screen.getByLabelText("Order ID") as HTMLInputElement).value).toBe("GC-2026-0001");
  });

  it("given a claim still sending > when the window crosses 1024 > then the wide page shows it sending, sends nothing more, and opens the claim list when it lands", async () => {
    const client = backendClient();
    let land: (value: { id: string }) => void = () => undefined;
    client.postFormData.mockImplementation(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    const app = mountScreen();
    await fillPhoneForm();
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByTestId("missing-guide-check")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("missing-guide-check")).getByRole("button", { name: "Submit claim" }));
    });
    await waitFor(() => expect(client.postFormData).toHaveBeenCalledTimes(1));

    app.at(1024);
    expect(phonePage()).toBeNull();
    // Still sending: the wide page's submit is the busy one, and pressing it sends nothing.
    fireEvent.click(screen.getByText("Loading…"));
    expect(client.postFormData).toHaveBeenCalledTimes(1);

    // The claim sent from the phone page lands on the wide page that replaced it.
    await act(async () => {
      land({ id: "claim-new-77" });
    });
    expect(await wideClaimList()).toBeTruthy();
    expect(client.postFormData).toHaveBeenCalledTimes(1);

    // ...and the next claim starts empty.
    fireEvent.click(screen.getByRole("tab", { name: webMissingOrdersPage.sectionTabs.create }));
    expect(wideOrderId()).toBe("");
  });

  it("given a claim still sending from the wide page > when the window crosses below 1024 > then the phone page opens its claim sent page when it lands", async () => {
    screenSize.width = 1024;
    const client = backendClient();
    let land: (value: { id: string }) => void = () => undefined;
    client.postFormData.mockImplementation(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    const app = mountScreen();
    await fillWideForm();
    await sendWideClaim(client);

    app.at(1023);
    expect(phonePage()).not.toBeNull();
    await act(async () => {
      land({ id: "claim-new-77" });
    });
    expect(await screen.findByTestId("missing-guide-sent")).toBeTruthy();
    expect(client.postFormData).toHaveBeenCalledTimes(1);
  });

  it("given a claim sent on the wide page > when the claim form opens again > then it is empty, with no success pop-up", async () => {
    screenSize.width = 1024;
    const client = backendClient();
    mountScreen();
    await fillWideForm();
    await sendWideClaim(client);
    expect(await wideClaimList()).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: webMissingOrdersPage.sectionTabs.create }));
    expect(wideOrderId()).toBe("");
    expect(screen.queryByText("Order Tracking Submitted!")).toBeNull();
  });

  it("given a demo claim (fixture data) sent on the wide page > when the claim form opens again > then it is empty", async () => {
    screenSize.width = 1024;
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
    backendClient();
    mountScreen();
    fireEvent.change(screen.getByPlaceholderText("Order ID *"), { target: { value: "GC-2026-0001" } });
    // A demo claim needs only a receipt image. The picker parks its file input in the DOM.
    fireEvent.click(screen.getByRole("button", { name: "Add images" }));
    const input = document.querySelector('[data-testid="missing-order-evidence-input"]') as HTMLInputElement;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [new File(["fake-png-bytes"], "receipt.png", { type: "image/png" })],
    });
    fireEvent.change(input);
    expect(await screen.findByRole("button", { name: "Remove receipt.png" })).toBeTruthy();

    fireEvent.click(screen.getAllByText("Submit claim")[0]);
    // Demo data titles the list differently; the open tab says the page moved to it.
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: webMissingOrdersPage.sectionTabs.review }).getAttribute("aria-selected"),
      ).toBe("true");
    });

    fireEvent.click(screen.getByRole("tab", { name: webMissingOrdersPage.sectionTabs.create }));
    expect(wideOrderId()).toBe("");
    expect(screen.queryByRole("button", { name: "Remove receipt.png" })).toBeNull();
  });

  it("given a claim sent on the wide page > when the window crosses back below 1024 > then the phone page shows the claim list, not a sent page", async () => {
    const client = backendClient();
    const app = mountScreen();
    expect(await screen.findByTestId("missing-guide-fill")).toBeTruthy();

    app.at(1024);
    await fillWideForm();
    await sendWideClaim(client);
    expect(await wideClaimList()).toBeTruthy();

    app.at(1023);
    expect(await screen.findByTestId("missing-guide-claims")).toBeTruthy();
    expect(screen.queryByTestId("missing-guide-sent")).toBeNull();
  });
});
