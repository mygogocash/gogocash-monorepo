import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * New member, design A (owner 2026-10-09, canvas NewMember3–4): the payout row
 * opens the REAL add-payout page; after saving there, a "Go to Home" button
 * shows once — only when the member came from the new-member page. Anyone
 * else keeps today's page: the method list opens a second after saving.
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

// The icon stub drops colour; this probe writes the check's colour onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  function Check({ color }: { color?: string }) {
    return createElement(View as never, { dataSet: { color, icon: "Check" } });
  }
  return { ...actual, Check };
});

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";
import { NewMemberPayoutSaved } from "@mobile/screens/guide/newMember/NewMemberPayoutSaved";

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

async function saveBankAccount() {
  fireEvent.change(
    screen.getByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
    { target: { value: "Bangkok Bank" } },
  );
  fireEvent.change(screen.getByPlaceholderText("Account Number"), {
    target: { value: "1234567890" },
  });
  fireEvent.change(screen.getByPlaceholderText("Full Name"), {
    target: { value: "เอดา เลิฟเลซ" },
  });
  fireEvent.change(screen.getByPlaceholderText("English Name"), {
    target: { value: "Ada Lovelace" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideNewMember";
  nav.params = {};
  nav.push.mockReset();
  nav.replace.mockReset();
  payoutMethods.saveMethod.mockReset();
  payoutMethods.saveMethod.mockResolvedValue(undefined);
  globalThis.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("New member · the real add-payout page", () => {
  it("saved > given the member came from the new-member page > shows Go to Home and stays", async () => {
    nav.params = { from: "new-member" };
    renderAddPayout();

    await saveBankAccount();
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expect(payoutMethods.saveMethod).toHaveBeenCalledTimes(1);
    expect(
      within(screen.getByTestId("new-member-payout-saved")).getByText(
        "Payout method saved successfully!",
      ),
    ).toBeTruthy();
    expect(nav.push).not.toHaveBeenCalledWith("/method");

    fireEvent.click(screen.getByRole("button", { name: "Go to Home" }));

    expect(nav.replace).toHaveBeenCalledWith("/");
  });

  it("saved > given any other way in > keeps today's page: the list opens, no Go to Home", async () => {
    renderAddPayout();

    await saveBankAccount();
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expect(nav.push).toHaveBeenCalledWith("/method");
    expect(screen.queryByRole("button", { name: "Go to Home" })).toBeNull();
  });

  it("saved > given the mix is off > keeps today's page even from the new-member page", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    nav.params = { from: "new-member" };
    renderAddPayout();

    await saveBankAccount();
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expect(nav.push).toHaveBeenCalledWith("/method");
    expect(screen.queryByRole("button", { name: "Go to Home" })).toBeNull();
  });

  it("saved sheet > given it opens > the check on its soft disc is the Home menu icon green #00AA80", () => {
    render(
      createElement(NewMemberPayoutSaved, { onHome: vi.fn(), visible: true }),
    );

    const check = screen
      .getByTestId("new-member-payout-saved")
      .querySelector('[data-icon="Check"]');
    expect(check?.getAttribute("data-color")).toBe("#00AA80");
  });
});
