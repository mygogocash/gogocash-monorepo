import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Add payout method, design B wired to the real page (owner picked
 * 2026-10-09): the same rules, errors and save as today, through the new
 * choose-then-fill page; the bank comes from the list and is saved by name.
 */
const nav = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
}));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const payoutMethods = vi.hoisted(() => ({ saveMethod: vi.fn(), saved: undefined as Record<string, unknown> | undefined }));
const auth = vi.hoisted(() => ({
  session: { _id: "customer-1", access_token: "private-backend-jwt" },
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: screenSize.width,
    }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => nav.params,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: nav.push,
      replace: nav.replace,
    }),
  };
});

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => auth.session,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => auth.session }),
}));

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({
    data: {
      fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 0,
    },
    status: "ready",
  }),
}));

vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: () => payoutMethods.saved,
    methods: payoutMethods.saved ? [payoutMethods.saved] : [],
    saveMethod: payoutMethods.saveMethod,
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

function renderAddPayout({ withToast = false }: { withToast?: boolean } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = () => {
    const page = createElement(CustomerMoneyActionScreen, { mode: "methodCreate" });
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      withToast ? createElement(ToastProvider, {}, page) : page,
    );
  };
  const view = render(tree());
  const redraw = () => {
    act(() => {
      view.rerender(tree());
    });
  };
  return {
    /** The page draws again, as when a query answers. */
    redraw,
    /** A fold or a rotation: the window takes this width and the page draws again. */
    resizeTo(width: number) {
      screenSize.width = width;
      redraw();
    },
  };
}

function inputValue(element: HTMLElement) {
  return (element as HTMLInputElement).value;
}

/** Lets a closed sheet finish sliding out. */
function settleSheets() {
  act(() => {
    vi.advanceTimersByTime(2_000);
  });
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  });
}

async function fillKasikornAccount() {
  fireEvent.click(screen.getByTestId("method-kind-bank"));
  fireEvent.click(screen.getByTestId("method-bank-picker"));
  fireEvent.click(screen.getByTestId("method-bank-kbank"));
  type("Account Number", "123-456-7890");
  type("Account name (Thai)", "เอดา เลิฟเลซ");
  type("Account name (English)", "Ada Lovelace");
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideMethod,guideNewMember";
  nav.params = {};
  nav.push.mockReset();
  nav.replace.mockReset();
  payoutMethods.saveMethod.mockReset();
  payoutMethods.saved = undefined;
  screenSize.width = 390;
  payoutMethods.saveMethod.mockResolvedValue(undefined);
  globalThis.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Add payout method · design B on the real page", () => {
  it("open > given the mix is on > the page opens on the choice, not on today's tabs", () => {
    renderAddPayout();

    expect(screen.getByTestId("method-guide-screen")).toBeTruthy();
    expect(screen.getByTestId("method-kind-promptpay")).toBeTruthy();
    expect(
      screen.queryByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
    ).toBeNull();
  });

  it("bank > given a bank from the list and the boxes filled > saves today's bank record with the bank's name", async () => {
    renderAddPayout();
    await fillKasikornAccount();

    await save();

    expect(payoutMethods.saveMethod).toHaveBeenCalledTimes(1);
    expect(payoutMethods.saveMethod.mock.calls[0]?.[0]).toMatchObject({
      type: "bank",
      bankName: "Kasikorn Bank",
      accountNo: "1234567890",
      isDefault: false,
    });
  });

  it("edit > given a saved bank account with no English account name > Save says it is required by its new name", async () => {
    nav.params = { id: "kb-1" };
    payoutMethods.saved = { accountName: "E2E Customer", accountNo: "1234567890", bankName: "Kasikorn Bank", id: "kb-1", isDefault: true, type: "bank" };
    renderAddPayout();
    type("Account Number", "1234567899");

    await save();

    expect(payoutMethods.saveMethod).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert").map((line) => line.textContent)).toContain("English account name is required.");
  });

  it("edit > given the saved method arrives after the first draw > the page opens its filled form, not the choice", () => {
    nav.params = { id: "kb-1" };
    const page = renderAddPayout();

    payoutMethods.saved = { accountName: "E2E Customer", accountNo: "1234567890", bankName: "Kasikorn Bank", id: "kb-1", isDefault: true, type: "bank" };
    page.redraw();

    expect(screen.queryByTestId("method-kind-bank")).toBeNull();
    expect(inputValue(screen.getByLabelText("Account Number"))).toBe("1234567890");
  });

  it("edit > given a wide screen (today's form) > keeps today's message words", async () => {
    screenSize.width = 1280;
    nav.params = { id: "kb-1" };
    payoutMethods.saved = { accountName: "E2E Customer", accountNo: "1234567890", bankName: "Kasikorn Bank", id: "kb-1", isDefault: true, type: "bank" };
    renderAddPayout();
    fireEvent.change(screen.getByPlaceholderText("Account Number"), { target: { value: "1234567899" } });

    await save();

    expect(payoutMethods.saveMethod).not.toHaveBeenCalled();
    // Today's desktop notice puts a bullet before each line.
    expect(screen.getByText(/English owner name is required\./)).toBeTruthy();
    expect(screen.queryByText(/English account name is required\./)).toBeNull();
  });

  it("promptpay > given no Thai account name > says it is required by its new name", async () => {
    renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-promptpay"));
    type("PromptPay Code", "0812345678");
    type("Account name (English)", "Ada");

    await save();

    expect(payoutMethods.saveMethod).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert").map((line) => line.textContent)).toContain("Thai account name is required.");
  });

  it("promptpay > given a short phone number > shows today's error and saves nothing", async () => {
    renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-promptpay"));
    type("PromptPay Code", "08123");
    type("Account name (Thai)", "เอดา");
    type("Account name (English)", "Ada");

    await save();

    expect(payoutMethods.saveMethod).not.toHaveBeenCalled();
    expect(
      screen
        .getAllByRole("alert")
        .map((line) => line.textContent),
    ).toContain("Enter a valid Thai mobile number.");
  });

  it("promptpay > given a citizen ID and the default switch on > saves a PromptPay record as default", async () => {
    renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-promptpay"));
    fireEvent.click(screen.getByRole("tab", { name: "Citizen ID" }));
    type("PromptPay Code", "1234567890123");
    type("Account name (Thai)", "เอดา");
    type("Account name (English)", "Ada");
    fireEvent.click(
      screen.getByRole("switch", { name: "Set as Default Method" }),
    );

    await save();

    expect(payoutMethods.saveMethod.mock.calls[0]?.[0]).toMatchObject({
      type: "promptpay",
      accountNo: "1234567890123",
      isDefault: true,
    });
  });

  it("saved > given the member came from the new-member page > Go to Home shows, as before", async () => {
    nav.params = { from: "new-member" };
    renderAddPayout();
    await fillKasikornAccount();

    await save();
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expect(screen.getByTestId("new-member-payout-saved")).toBeTruthy();
    expect(nav.push).not.toHaveBeenCalledWith("/method");
  });

  it("saved > given the pop-up (owner go 2, 2026-10-16) > the pop-up says it is saved and the list opens at once, with no green line on the page", async () => {
    renderAddPayout({ withToast: true });
    await fillKasikornAccount();

    await save();

    expect(screen.getByText("Payout method saved")).toBeTruthy();
    expect(screen.queryByText("Payout method saved successfully!")).toBeNull();
    expect(nav.push).toHaveBeenCalledWith("/method");
  });

  it("saved > given any other way in > the method list opens, as today", async () => {
    renderAddPayout();
    await fillKasikornAccount();

    await save();
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expect(nav.push).toHaveBeenCalledWith("/method");
  });

  it("open > given the mix is off > today's page with the typed bank box", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderAddPayout();

    expect(screen.queryByTestId("method-guide-screen")).toBeNull();
    expect(
      screen.getByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
    ).toBeTruthy();
  });
});

describe("Add payout method · design B across the desktop line (1024)", () => {
  // A fold, an unfold or a rotation can cross 1024: the phone's guide gives way to the
  // desktop form, and crossing back brings the guide again.
  it("crossing > given the bank form with the bank list open and a search typed > the wide form and back keeps the form, the open list and the search", () => {
    const page = renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-bank"));
    type("Account Number", "1234567890");
    fireEvent.click(screen.getByTestId("method-bank-picker"));
    fireEvent.change(screen.getByPlaceholderText("Search banks"), {
      target: { value: "kasi" },
    });

    page.resizeTo(1280);
    expect(screen.queryByTestId("method-guide-screen")).toBeNull();
    page.resizeTo(390);

    expect(screen.queryByTestId("method-kind-bank")).toBeNull();
    expect(screen.getByTestId("method-bank-sheet")).toBeTruthy();
    expect(inputValue(screen.getByPlaceholderText("Search banks"))).toBe("kasi");
    expect(screen.getByTestId("method-bank-kbank")).toBeTruthy();
    expect(screen.queryByTestId("method-bank-scb")).toBeNull();
    expect(inputValue(screen.getByLabelText("Account Number"))).toBe("1234567890");
  });

  it("crossing > given a kind picked > back on the phone shows that kind's form, not the choice", () => {
    const page = renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-promptpay"));
    type("PromptPay Code", "0812345678");

    page.resizeTo(1280);
    page.resizeTo(390);

    expect(screen.queryByTestId("method-kind-promptpay")).toBeNull();
    expect(inputValue(screen.getByLabelText("PromptPay Code"))).toBe("0812345678");
  });

  it("crossing > given the wide form moved to PromptPay while the bank list was open > the phone shows the PromptPay form with no bank list", () => {
    const page = renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-bank"));
    fireEvent.click(screen.getByTestId("method-bank-picker"));

    page.resizeTo(1280);
    fireEvent.click(screen.getByRole("tab", { name: "PromptPay" }));
    page.resizeTo(390);

    expect(screen.getByLabelText("PromptPay Code")).toBeTruthy();
    expect(screen.queryByTestId("method-bank-sheet")).toBeNull();
  });

  it("bank list > given it was closed with a search typed > opening it again starts with an empty search, as before", () => {
    renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-bank"));
    fireEvent.click(screen.getByTestId("method-bank-picker"));
    fireEvent.change(screen.getByPlaceholderText("Search banks"), {
      target: { value: "kasi" },
    });
    fireEvent.click(screen.getByTestId("method-bank-kbank"));
    settleSheets();

    fireEvent.click(screen.getByTestId("method-bank-picker"));

    expect(inputValue(screen.getByPlaceholderText("Search banks"))).toBe("");
  });

  it("bank list > given it was closed by the dim behind it > it stays closed, across the desktop line too", () => {
    const page = renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-bank"));
    fireEvent.click(screen.getByTestId("method-bank-picker"));

    fireEvent.click(screen.getByTestId("guide-sheet-dim"));
    settleSheets();
    expect(screen.queryByTestId("method-bank-sheet")).toBeNull();

    page.resizeTo(1280);
    page.resizeTo(390);
    settleSheets();
    expect(screen.queryByTestId("method-bank-sheet")).toBeNull();
  });

  it("back > given the bank list open > Back returns to the choice, and choosing the bank again leaves the list closed", () => {
    renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-bank"));
    fireEvent.click(screen.getByTestId("method-bank-picker"));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("method-kind-bank")).toBeTruthy();
    fireEvent.click(screen.getByTestId("method-kind-bank"));
    settleSheets();

    expect(screen.queryByTestId("method-bank-sheet")).toBeNull();
  });
});
