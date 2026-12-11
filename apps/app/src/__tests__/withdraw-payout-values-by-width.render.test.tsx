import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Foldable plan, slice 1.4 triage, D1 c (founder, 11 Dec 2026): the withdraw
 * page keeps one MyCashback value and one payout destination, and crossing
 * the desktop line never changes either.
 *
 * Below the line (1024) the window draws design B, which adds MyCashback on
 * its own (owner, 2026-10-14: no switch) and lists no crypto wallet. Above it
 * the desktop page keeps the opt-in MyCashback switch and lists every saved
 * method. Folding, turning or resizing across the line used to apply the other
 * layout's rule: MyCashback joined or left the withdrawal, and a crypto wallet
 * picked on the desktop page was swapped for the default bank account.
 */
// An unfolded Galaxy Z Fold: 884 wide in portrait, 1104 on its side.
const PHONE_PAGE = 884;
const DESKTOP_PAGE = 1104;
// Every method of the real API client, so any request is recorded, never a TypeError.
const backend = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  postFormData: vi.fn(),
  postFormDataWithProgress: vi.fn(),
  put: vi.fn(),
}));
const nav = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 884 }));
const linked = vi.hoisted(() => ({ mcb: null as number | null }));
const payout = vi.hoisted(() => ({ methods: [] as Array<Record<string, unknown>> }));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: { _id: "customer-1", access_token: "private-backend-jwt" },
}));
const BANK = { accountName: "Ada Lovelace", accountNo: "1234567890", bankName: "Bangkok Bank", id: "bank-1", isDefault: true, type: "bank" };
const PROMPTPAY = { accountName: "Ada Lovelace", accountNo: "0812344321", bankName: "PromptPay (Phone)", id: "pp-1", isDefault: false, type: "promptpay" };
const CRYPTO = { accountName: "Ada", accountNo: "0xabc", bankName: "Crypto Wallet", id: "c-1", isDefault: false, type: "crypto" };

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 900, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => ({}),
    usePathname: () => "/withdraw",
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: nav.replace }),
  };
});

// The desktop footer pulls in links, markets and store badges; it stands in as nothing.
vi.mock("@mobile/components/CustomerDesktopFooter", () => ({
  CustomerDesktopFooter: () => null,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "https://api.example.com" }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => backend,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: auth.getSession }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => auth.session,
}));

vi.mock("@mobile/observability/client", () => ({ captureHandledException: vi.fn() }));

vi.mock("@mobile/analytics/events", () => ({
  trackWithdrawBlocked: vi.fn(),
  trackWithdrawFailed: vi.fn(),
  trackWithdrawFormError: vi.fn(),
  trackWithdrawMethodSelected: vi.fn(),
  trackWithdrawStarted: vi.fn(),
}));

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({
    data: {
      fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 50 },
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 0,
    },
    status: "ready",
  }),
}));

vi.mock("@mobile/account/useProfileWalletAmount", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/useProfileWalletAmount")>();
  return { ...actual, useLinkedMyCashbackAvailableTHB: () => linked.mcb };
});

vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: vi.fn(),
    methods: payout.methods,
    saveMethod: vi.fn(),
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

let queryClient: QueryClient;

function tree() {
  return createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerMoneyActionScreen, { mode: "withdraw" }));
}

/** Moves the window across the desktop line, as a fold, a turn or a resize does. */
function resize(view: ReturnType<typeof render>, width: number) {
  screenSize.width = width;
  act(() => {
    view.rerender(tree());
  });
}

const phonePageShown = () => screen.queryByTestId("withdraw-guide-screen") !== null;
const myCashbackSwitch = () => screen.getByRole("switch", { name: "Withdraw from MyCashback" });
const desktopDestination = () => screen.getByTestId("withdraw-bank-select").getAttribute("aria-label");

/** On the phone page: fills 500 and takes Next; the check sheet is then open. */
function checkFiveHundred() {
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  return within(screen.getByTestId("withdraw-guide-check"));
}

async function confirmOnPhonePage() {
  await act(async () => {
    fireEvent.click(within(screen.getByTestId("withdraw-guide-check")).getByRole("button", { name: "Confirm and withdraw" }));
  });
  await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
}

function bankTransferBodies(): Array<Record<string, unknown>> {
  return backend.post.mock.calls.filter(([path]) => path === "/withdraw/bank-transfer").map(([, body]) => body as Record<string, unknown>);
}

/** On the desktop page: picks the saved crypto wallet in the method list. */
function pickCryptoOnDesktop() {
  fireEvent.click(screen.getByTestId("withdraw-bank-select"));
  fireEvent.click(screen.getByRole("button", { name: "Crypto Wallet" }));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideWithdraw";
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  screenSize.width = PHONE_PAGE;
  linked.mcb = null;
  payout.methods = [BANK, PROMPTPAY];
  auth.getSession.mockReset();
  auth.getSession.mockResolvedValue(auth.session);
  for (const spy of Object.values(backend)) spy.mockReset();
  backend.post.mockImplementation(async (path: string) =>
    path === "/withdraw/bank-transfer" ? { data: { _id: "wd-123", status: "pending" }, message: "ok", status: "success" } : {},
  );
  nav.push.mockReset();
  nav.replace.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Withdraw keeps one MyCashback value and one destination across the desktop line (D1 c)", () => {
  it("mycashback > given it added on the phone page > when the window crosses the line and back > then the desktop switch shows it on and the withdrawal still takes it", async () => {
    linked.mcb = 120.5;
    const view = render(tree());
    expect(phonePageShown()).toBe(true);

    resize(view, DESKTOP_PAGE);
    expect(phonePageShown()).toBe(false);
    expect(myCashbackSwitch().getAttribute("aria-checked")).toBe("true");

    resize(view, PHONE_PAGE);
    expect(checkFiveHundred().getByText("600.50")).toBeTruthy();
    await confirmOnPhonePage();
    expect(bankTransferBodies()).toEqual([expect.objectContaining({ amount_net: 500, include_mycashback: true })]);
  });

  it("mycashback > given the desktop page, whose switch starts off > when it folds to the phone page > then the phone page does not add MyCashback", async () => {
    linked.mcb = 120.5;
    screenSize.width = DESKTOP_PAGE;
    const view = render(tree());
    expect(myCashbackSwitch().getAttribute("aria-checked")).toBe("false");

    resize(view, PHONE_PAGE);
    const check = checkFiveHundred();
    expect(check.getByText("480.00")).toBeTruthy();
    expect(check.queryByText("From MyCashback")).toBeNull();
    await confirmOnPhonePage();
    expect(bankTransferBodies()).toEqual([expect.objectContaining({ amount_net: 500, include_mycashback: false })]);
  });

  it("mycashback > given the member turns it off on the desktop page > when it folds back to the phone page > then the phone page does not add it again", async () => {
    linked.mcb = 120.5;
    const view = render(tree());
    resize(view, DESKTOP_PAGE);
    fireEvent.click(myCashbackSwitch());
    expect(myCashbackSwitch().getAttribute("aria-checked")).toBe("false");

    resize(view, PHONE_PAGE);
    expect(checkFiveHundred().getByText("480.00")).toBeTruthy();
    await confirmOnPhonePage();
    expect(bankTransferBodies()).toEqual([expect.objectContaining({ include_mycashback: false })]);
  });

  it("mycashback > given the member turns it on on the desktop page > when it folds to the phone page and back > then it stays on both ways", () => {
    linked.mcb = 120.5;
    screenSize.width = DESKTOP_PAGE;
    const view = render(tree());
    fireEvent.click(myCashbackSwitch());

    resize(view, PHONE_PAGE);
    expect(checkFiveHundred().getByText("600.50")).toBeTruthy();

    resize(view, DESKTOP_PAGE);
    expect(myCashbackSwitch().getAttribute("aria-checked")).toBe("true");
  });

  it("mycashback > given the page opened as the phone page with MyCashback > then its rules say MyCashback is added", () => {
    linked.mcb = 120.5;
    render(tree());
    fireEvent.click(screen.getByRole("button", { name: "Withdrawal rules" }));
    expect(within(screen.getByTestId("withdraw-guide-rules")).getByText("MyCashback is added automatically")).toBeTruthy();
  });

  it("mycashback > given the desktop page's choice of none > when it folds to the phone page > then the rules there do not say MyCashback is added", () => {
    linked.mcb = 120.5;
    screenSize.width = DESKTOP_PAGE;
    const view = render(tree());

    resize(view, PHONE_PAGE);
    fireEvent.click(screen.getByRole("button", { name: "Withdrawal rules" }));
    const rules = within(screen.getByTestId("withdraw-guide-rules"));
    expect(rules.getByText("Our accountant checks every request")).toBeTruthy();
    expect(rules.queryByText("MyCashback is added automatically")).toBeNull();
  });

  it("destination > given a crypto wallet picked on the desktop page > when it folds to the phone page, which lists none > then it asks for a payout method instead of paying the default bank, and the pick is still there back on desktop", () => {
    payout.methods = [BANK, PROMPTPAY, CRYPTO];
    screenSize.width = DESKTOP_PAGE;
    const view = render(tree());
    expect(desktopDestination()).toBe("Select your bank: Bangkok Bank ****7890");
    pickCryptoOnDesktop();
    expect(desktopDestination()).toBe("Select your bank: Crypto Wallet 0xabc");

    resize(view, PHONE_PAGE);
    expect(screen.getByRole("button", { name: "Withdraw to account: Choose a payout method" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("withdraw-guide-check")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Select a payout method before confirming withdrawal.");

    resize(view, DESKTOP_PAGE);
    expect(desktopDestination()).toBe("Select your bank: Crypto Wallet 0xabc");
    expect(bankTransferBodies()).toEqual([]);
  });

  it("destination > given that crypto pick on the phone page > when the member picks the bank account there > then the bank account is the one paid", async () => {
    payout.methods = [BANK, PROMPTPAY, CRYPTO];
    screenSize.width = DESKTOP_PAGE;
    const view = render(tree());
    pickCryptoOnDesktop();

    resize(view, PHONE_PAGE);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw to account: Choose a payout method" }));
    fireEvent.click(screen.getByRole("option", { name: "Bangkok Bank ****7890" }));
    expect(checkFiveHundred().getByText("Bangkok Bank ****7890")).toBeTruthy();
    await confirmOnPhonePage();
    expect(bankTransferBodies()).toEqual([expect.objectContaining({ amount_net: 500, bank_name: "Bangkok Bank" })]);
  });
});
