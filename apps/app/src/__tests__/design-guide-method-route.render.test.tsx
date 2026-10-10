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
const payoutMethods = vi.hoisted(() => ({ saveMethod: vi.fn() }));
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
      width: 390,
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
    findMethodById: vi.fn(),
    methods: [],
    saveMethod: payoutMethods.saveMethod,
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

function renderAddPayout() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "methodCreate" }),
    ),
  );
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
  type("Account Owner Name", "เอดา เลิฟเลซ");
  type("Owner English Name", "Ada Lovelace");
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideMethod,guideNewMember";
  nav.params = {};
  nav.push.mockReset();
  nav.replace.mockReset();
  payoutMethods.saveMethod.mockReset();
  payoutMethods.saveMethod.mockResolvedValue(undefined);
  globalThis.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.EXPO_PUBLIC_DESIGN_MIX;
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

  it("promptpay > given a short phone number > shows today's error and saves nothing", async () => {
    renderAddPayout();
    fireEvent.click(screen.getByTestId("method-kind-promptpay"));
    type("PromptPay Code", "08123");
    type("Owner Thai Name", "เอดา");
    type("Owner English Name", "Ada");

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
    type("Owner Thai Name", "เอดา");
    type("Owner English Name", "Ada");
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
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    renderAddPayout();

    expect(screen.queryByTestId("method-guide-screen")).toBeNull();
    expect(
      screen.getByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
    ).toBeTruthy();
  });
});
