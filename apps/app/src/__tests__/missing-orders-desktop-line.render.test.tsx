import { createElement, Fragment, type ReactNode } from "react";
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
/** The signed-in account. One test signs another account in while the screen stays open. */
const session = vi.hoisted(() => ({
  current: { _id: "missing-orders-user", access_token: "missing-orders-user-token" },
}));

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
  useMobileSessionSnapshot: () => session.current,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: vi.fn(async () => ({
    getSession: async () => session.current,
  })),
}));

import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useAccountTreeKeyForSession } from "@mobile/providers/accountTreeKey";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";
import { ApiError } from "@mobile/api/client";

function backendClient() {
  const get = vi.fn((path: string) => {
    if (path.startsWith("/offer/claim-brands")) {
      return Promise.resolve({ data: [{ id: "live-offer-1", brand: "Live Merchant", live: true }] });
    }
    // The profile belongs to whoever is signed in: the account resource refuses anyone else's.
    return Promise.resolve({ _id: session.current._id, provider: "phone" });
  });
  const post = vi.fn(() => Promise.resolve({ data: [], limit: 10, page: 1, total: 0, totalPages: 0 }));
  const postFormData = vi.fn(() => Promise.resolve({ id: "claim-new-77" }));
  const client = { get, post, postFormData, postFormDataWithProgress: vi.fn() };
  vi.mocked(getSharedMobileApiClient).mockResolvedValue(client as never);
  return client;
}

/**
 * The account boundary AppProviders draws around the routed screens (#1302): another
 * account signing in, or a sign-out, remounts everything under it, this screen included.
 */
function AccountTree({ children }: { children: ReactNode }) {
  const treeKey = useAccountTreeKeyForSession(useMobileSessionSnapshot());
  return createElement(Fragment, { key: treeKey }, children);
}

/**
 * One QueryClient for the whole test, so a rerender is the same app at a new width.
 * `accountTree` puts the screen under the app's account boundary; without it, a test
 * sees only what the screen does on its own.
 */
function mountScreen({ accountTree = false }: { accountTree?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const missingOrders = () =>
    accountTree
      ? createElement(AccountTree, null, createElement(CustomerMissingOrdersScreen))
      : createElement(CustomerMissingOrdersScreen);
  const tree = () =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, null, missingOrders()),
    );
  const view = render(tree());
  return {
    at(width: number) {
      screenSize.width = width;
      view.rerender(tree());
    },
    queryClient,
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
  session.current = { _id: "missing-orders-user", access_token: "missing-orders-user-token" };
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
    // The phone page opens on its check pop-up, its own sending view, so the form under it stays shut.
    expect(screen.getByTestId("missing-guide-check")).toBeTruthy();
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

  it("given a claim still sending from the phone page > when the member edits or clears the wide page that replaced it > then the form keeps the claim as sent until it lands", async () => {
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
    // The sent claim is shut: its fields are read-only, and an edit or a Clear that still arrives changes nothing.
    const sentOrderId = screen.getByDisplayValue("GC-2026-0001") as HTMLInputElement;
    expect(sentOrderId.readOnly).toBe(true);
    expect((screen.getByDisplayValue("1250") as HTMLInputElement).readOnly).toBe(true);
    expect((screen.getByLabelText("Purchase Date") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: /^Store or marketplace/ }).getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByRole("button", { name: webMissingOrdersPage.clearActionLabel }).getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.change(sentOrderId, { target: { value: "GC-2026-0002" } });
    fireEvent.click(screen.getByText(webMissingOrdersPage.clearActionLabel));
    expect(screen.getByDisplayValue("GC-2026-0001")).toBeTruthy();
    expect(screen.getByDisplayValue("1250")).toBeTruthy();
    expect(screen.queryByDisplayValue("GC-2026-0002")).toBeNull();

    // It lands as sent; only then does the form clear and open for the next claim.
    await act(async () => {
      land({ id: "claim-new-77" });
    });
    expect(await wideClaimList()).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: webMissingOrdersPage.sectionTabs.create }));
    expect(wideOrderId()).toBe("");
    expect((screen.getByPlaceholderText("Order ID *") as HTMLInputElement).readOnly).toBe(false);
  });

  it("given a claim typed by one account > when another account signs in while the screen stays open > then the form starts empty and sends as the new account", async () => {
    screenSize.width = 1024;
    const client = backendClient();
    // No account boundary here: the screen's own account key is what empties the form.
    const app = mountScreen();
    await fillWideForm();
    expect(screen.getByDisplayValue("GC-2026-0001")).toBeTruthy();

    session.current = { _id: "second-user", access_token: "second-user-token" };
    app.at(1024);
    expect(screen.queryByDisplayValue("GC-2026-0001")).toBeNull();
    expect(screen.queryByDisplayValue("1250")).toBeNull();

    // The new account's claim goes out as the new account, not refused as an account change.
    await fillWideForm();
    await sendWideClaim(client);
    expect(await wideClaimList()).toBeTruthy();
  });

  it("given a claim that lands while the claim list reads again > when the claim form opens again > then it is empty and open, however long the read takes", async () => {
    screenSize.width = 1024;
    const client = backendClient();
    let land: (value: { id: string }) => void = () => undefined;
    client.postFormData.mockImplementation(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    mountScreen();
    await fillWideForm();
    await sendWideClaim(client);

    // The member opens the claim list while the claim sends, and the list loads.
    fireEvent.click(screen.getByRole("tab", { name: webMissingOrdersPage.sectionTabs.review }));
    expect(await wideClaimList()).toBeTruthy();
    await waitFor(() => expect(client.post).toHaveBeenCalled());
    // The list's read after the claim lands never answers (it is a POST, with no client time limit).
    const reads = client.post.mock.calls.length;
    client.post.mockImplementation(() => new Promise<never>(() => undefined));
    await act(async () => {
      land({ id: "claim-new-77" });
    });
    await waitFor(() => expect(client.post.mock.calls.length).toBeGreaterThan(reads));

    fireEvent.click(screen.getByRole("tab", { name: webMissingOrdersPage.sectionTabs.create }));
    expect(wideOrderId()).toBe("");
    expect((screen.getByPlaceholderText("Order ID *") as HTMLInputElement).readOnly).toBe(false);
  });

  it("given a claim still sending, under the app's account boundary > when another account signs in and the first signs back in before it lands > then the first starts an empty, open form, and the landing leaves its new claim alone", async () => {
    screenSize.width = 1024;
    const client = backendClient();
    let land: (value: { id: string }) => void = () => undefined;
    client.postFormData.mockImplementation(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    const app = mountScreen({ accountTree: true });
    await fillWideForm();
    await sendWideClaim(client);

    const first = session.current;
    session.current = { _id: "second-user", access_token: "second-user-token" };
    app.at(1024);
    expect(screen.queryByDisplayValue("GC-2026-0001")).toBeNull();
    session.current = first;
    app.at(1024);

    // The boundary dropped the first account's tree with its draft: the form is empty and open.
    expect(wideOrderId()).toBe("");
    expect((screen.getByPlaceholderText("Order ID *") as HTMLInputElement).readOnly).toBe(false);
    fireEvent.change(screen.getByPlaceholderText("Order ID *"), { target: { value: "GC-2026-0002" } });

    // The sent claim lands into the form it was sent from, which is gone.
    const invalidate = vi.spyOn(app.queryClient, "invalidateQueries");
    await act(async () => {
      land({ id: "claim-new-77" });
    });
    // The landing ends by reading the claim list again, so it has run in full here.
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: expect.arrayContaining(["missing-orders"]) }),
      ),
    );
    const newOrderId = screen.getByDisplayValue("GC-2026-0002") as HTMLInputElement;
    expect(newOrderId.readOnly).toBe(false);
    expect(client.postFormData).toHaveBeenCalledTimes(1);
  });
});

describe("Missing orders receipts across the desktop line", () => {
  type Upload = { formData: FormData; reject: (error: unknown) => void };

  /** Receipt uploads on: a claim goes out through the progress transport, held here until the test settles it. */
  function receiptClient() {
    const client = backendClient();
    const uploads: Upload[] = [];
    client.postFormDataWithProgress.mockImplementation(
      (_path: string, formData: FormData) =>
        new Promise((_resolve, reject) => {
          uploads.push({ formData, reject });
        }),
    );
    return uploads;
  }

  /** The picker parks its file input in the DOM, so a test can hand it files. */
  function pickReceipts(names: string[]) {
    fireEvent.click(screen.getByRole("button", { name: "Add images" }));
    const input = document.querySelector('[data-testid="missing-order-evidence-input"]') as HTMLInputElement;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: names.map((name) => new File(["fake-png-bytes"], name, { type: "image/png" })),
    });
    fireEvent.change(input);
  }

  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_MISSING_ORDER_EVIDENCE", "1");
  });

  it("given a claim with receipts still sending from the phone page > when the window crosses 1024 and the member removes a receipt > then the receipt stays, the refusal marks the receipt it named, and Try again sends the same claim", async () => {
    const uploads = receiptClient();
    const app = mountScreen();
    await fillPhoneForm();
    pickReceipts(["receipt-1.png", "receipt-2.png"]);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove image" })).toHaveLength(2));
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByTestId("missing-guide-check")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("missing-guide-check")).getByRole("button", { name: "Submit claim" }));
    });
    await waitFor(() => expect(uploads).toHaveLength(1));

    app.at(1024);
    // The receipts that went out are shut: none can be removed and none added.
    const remove = screen.getByRole("button", { name: "Remove receipt-2.png" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("button", { name: "Add images" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(remove);
    expect(screen.getByText("receipt-2.png")).toBeTruthy();

    // The server refuses the second receipt: the mark lands on the receipt it judged.
    await act(async () => {
      uploads[0].reject(
        Object.assign(new ApiError("receipt-2.png is not an accepted image.", 400, "EVIDENCE_FILE_REJECTED"), {
          file: "receipt-2.png",
          reason: "mime_mismatch",
        }),
      );
    });
    const reasonCopy = "This file's contents don't match its image type.";
    expect(await screen.findByLabelText(`receipt-2.png: ${reasonCopy}`)).toBeTruthy();

    // Try again sends the claim the refusal was about.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect((uploads[1].formData.getAll("documents") as File[]).map((file) => file.name)).toEqual([
      "receipt-1.png",
      "receipt-2.png",
    ]);
  });
});
