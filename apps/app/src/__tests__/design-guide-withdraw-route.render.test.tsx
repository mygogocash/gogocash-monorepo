import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Withdraw, design B wired to the real page (owner approved 2026-10-14,
 * canvas "ถอนเงิน" WdrR3*): the same quote, checks and submit as today
 * through fill → check → request sent. MyCashback is added automatically
 * when the member has some (owner, 2026-10-14: no switch).
 */
const backend = vi.hoisted(() => ({ post: vi.fn() }));
const nav = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const linked = vi.hoisted(() => ({ mcb: null as number | null }));
const wallet = vi.hoisted(() => ({ fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 50 } as Record<string, unknown>, paidOnlyWithdrawFrom: undefined as string | undefined, status: "ready" }));
const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
const BANK = { accountName: "Ada Lovelace", accountNo: "1234567890", bankName: "Bangkok Bank", id: "bank-1", isDefault: true, type: "bank" };
const PROMPTPAY = { accountName: "Ada Lovelace", accountNo: "0812344321", bankName: "PromptPay (Phone)", id: "pp-1", isDefault: false, type: "promptpay" };
const payout = vi.hoisted(() => ({ methods: [] as Array<Record<string, unknown>> }));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: { _id: "customer-1", access_token: "private-backend-jwt" },
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => route.params,
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: nav.replace }),
  };
});

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "https://api.example.com" }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: vi.fn(), patch: vi.fn(), post: backend.post }),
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
      fee: wallet.fee,
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 0,
      ...(wallet.paidOnlyWithdrawFrom === undefined ? {} : { paidOnlyWithdrawFrom: wallet.paidOnlyWithdrawFrom }),
    },
    status: wallet.status,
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

function renderWithdraw() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerMoneyActionScreen, { mode: "withdraw" })));
}

/** The coupon page hands over GGCFREE3; the server waives today's 20 THB fee for it. */
const COUPON_PREVIEW = (amount: number) => ({
  available_balance: 3_000,
  base_fee: 20,
  coupon: { code: "GGCFREE3", id: "c-1", name: "Free withdrawal" },
  currency: "THB",
  discount: 20,
  final_fee: 0,
  min_withdraw: 50,
  remaining_cashback: 3_000 - amount,
  you_will_receive: amount,
});

function previewFeeBodies(): Array<Record<string, unknown>> {
  return backend.post.mock.calls.filter(([path]) => path === "/withdraw/preview-fee").map(([, body]) => body as Record<string, unknown>);
}

function pause(ms: number) {
  return act(() => new Promise<void>((done) => setTimeout(done, ms)));
}

function bankTransferBody(): Record<string, unknown> {
  const call = backend.post.mock.calls.find(([path]) => path === "/withdraw/bank-transfer");
  return (call?.[1] ?? {}) as Record<string, unknown>;
}

/** Fills 500, takes Next and confirms; the request-sent frame is then showing. */
async function sendFiveHundred() {
  renderWithdraw();
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await act(async () => {
    fireEvent.click(within(screen.getByTestId("withdraw-guide-check")).getByRole("button", { name: "Confirm and withdraw" }));
  });
  await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideWithdraw";
  screenSize.width = 390;
  linked.mcb = null;
  wallet.status = "ready";
  wallet.fee = { fee_withdraw_thb: 20, minimum_withdraw_thb: 50 };
  wallet.paidOnlyWithdrawFrom = undefined;
  route.params = {};
  payout.methods = [BANK, PROMPTPAY];
  auth.getSession.mockResolvedValue(auth.session);
  backend.post.mockReset();
  backend.post.mockImplementation(async (path: string, body?: { amount?: number }) =>
    path === "/withdraw/bank-transfer"
      ? { data: { _id: "wd-123", status: "pending" }, message: "ok", status: "success" }
      : path === "/withdraw/preview-fee"
        ? COUPON_PREVIEW(body?.amount ?? 0)
        : {},
  );
  nav.push.mockReset();
  nav.replace.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

/** #3107: the paid-only notice for a cut-over of 13 Nov 2026 00:00 in Bangkok. */
const PAID_ONLY_LINE =
  "From 13 November 2026, cashback becomes withdrawable once the shop has paid GoGoCash. Until then it shows as Pending. Cashback approved before 13 November 2026 is not affected.";

describe("Withdraw · design B on the real page", () => {
  it("page > given the mix on a phone > shows the new page instead of today's", () => {
    renderWithdraw();
    expect(screen.getByTestId("withdraw-guide-screen")).toBeTruthy();
    expect(screen.queryByText("Withdraw your Cashback")).toBeNull();
  });

  it("page > given the mix off > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
  });

  it("page > given a wide screen > keeps today's page", () => {
    screenSize.width = 1280;
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
  });

  it("page > given the wallet still loading > keeps today's loading frame (not drawn)", () => {
    wallet.status = "loading";
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
  });

  it("notice > given the server announces the paid-only cut-over > the drawn page says from which Bangkok day cashback waits for the shop's payment", () => {
    wallet.paidOnlyWithdrawFrom = "2026-11-12T17:00:00.000Z";
    renderWithdraw();
    expect(screen.getByTestId("withdraw-guide-screen")).toBeTruthy();
    expect(screen.getByTestId("withdraw-paid-only-notice").textContent).toBe(PAID_ONLY_LINE);
  });

  it("notice > given the mix off > today's page says it too", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    wallet.paidOnlyWithdrawFrom = "2026-11-12T17:00:00.000Z";
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
    expect(screen.getByTestId("withdraw-paid-only-notice").textContent).toBe(PAID_ONLY_LINE);
  });

  it("notice > given no cut-over from the server > no notice on the page", () => {
    renderWithdraw();
    expect(screen.getByTestId("withdraw-guide-screen")).toBeTruthy();
    expect(screen.queryByTestId("withdraw-paid-only-notice")).toBeNull();
  });

  it("page > given a crypto wallet saved as the default > the page it does not list cannot pay it", () => {
    payout.methods = [{ ...BANK, isDefault: false }, { accountName: "Ada", accountNo: "0xabc", bankName: "Crypto Wallet", id: "c-1", isDefault: true, type: "crypto" }];
    renderWithdraw();
    expect(screen.getByRole("button", { name: "Withdraw to account: Choose a payout method" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("withdraw-guide-check")).toBeNull();
  });

  it("page > given the saved methods > the dropdown starts on the default and adds go to the payout page", () => {
    renderWithdraw();
    const field = screen.getByRole("button", { name: "Withdraw to account: Bangkok Bank ****7890" });
    fireEvent.click(field);
    fireEvent.click(screen.getByRole("button", { name: "Add a withdrawal method" }));
    expect(nav.push).toHaveBeenCalledWith("/method/create");
  });

  it("fill > given 500 > the form shows no sum; Next's check takes today's 20 THB fee off", () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    expect(screen.queryByText(/Fee deducted/)).toBeNull();
    expect(screen.queryByText(/You will receive/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const sheet = within(screen.getByTestId("withdraw-guide-check"));
    expect(sheet.getByText("480.00")).toBeTruthy();
    expect(sheet.getByText("−20.00 THB")).toBeTruthy();
  });

  it("fill > given an amount above the balance > Next stays on the form and says why", () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("withdraw-guide-check")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Insufficient available balance.");
  });

  // Founder option B (2026-10-23): a quick amount counts up. Device review
  // (Android, 2026-10-23): a second figure laid over the box drew its digits
  // apart from the box's own, a typing caret stayed in the counting figure, and
  // the box and "THB" jumped to the final width first. The box now counts in
  // place and lets go of the keyboard.
  it("amount > given a quick amount chip > the box counts up to it in place, with no second figure over it", async () => {
    renderWithdraw();
    fireEvent.click(screen.getByRole("button", { name: "฿500" }));
    expect(screen.queryByTestId("withdraw-guide-amount-count")).toBeNull();
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).not.toBe("500.00");
    await waitFor(() => expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("500.00"), { timeout: 2000 });
  });

  it("amount > given Next straight after a chip > the check uses the final amount, not the counting figure", () => {
    renderWithdraw();
    fireEvent.click(screen.getByRole("button", { name: "฿500" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(screen.getByTestId("withdraw-guide-check")).getByText("480.00")).toBeTruthy();
  });

  it("amount > given a chip while typing > the box lets go of the keyboard, so no caret sits in the counting figure", () => {
    renderWithdraw();
    const input = screen.getByLabelText("Amount") as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "5000" } });
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByRole("button", { name: "฿500" }));
    expect(document.activeElement).not.toBe(input);
  });

  it("amount > given typing > nothing counts: the box shows each keystroke as typed", () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "250" } });
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("250");
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "2500" } });
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("2500");
  });

  it("confirm > given a good amount > sends today's bank transfer and shows the request with its reference", async () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const sheet = within(screen.getByTestId("withdraw-guide-check"));
    expect(sheet.getByText("Bangkok Bank ****7890")).toBeTruthy();
    await act(async () => {
      fireEvent.click(sheet.getByRole("button", { name: "Confirm and withdraw" }));
    });
    await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
    expect(bankTransferBody()).toMatchObject({ amount_net: 500, bank_name: "Bangkok Bank", include_mycashback: false });
    expect(screen.getByText("wd-123")).toBeTruthy();
    expect(screen.getByText("480.00")).toBeTruthy();
  });

  it("mycashback > given a linked balance > adds it on its own and sends it with the withdrawal", async () => {
    linked.mcb = 120.5;
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(screen.getByTestId("withdraw-guide-check")).getByText("600.50")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm and withdraw" }));
    });
    await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
    expect(bankTransferBody()).toMatchObject({ amount_net: 500, include_mycashback: true });
    expect(screen.getByText("600.50")).toBeTruthy();
  });

  it("sent > given the fee carries the processing days > the request says that business-day range", async () => {
    wallet.fee = { fee_withdraw_thb: 20, minimum_withdraw_thb: 50, withdraw_processing_days_max: 6, withdraw_processing_days_min: 4 };
    await sendFiveHundred();
    expect(screen.getByText("Within 4-6 business days")).toBeTruthy();
  });

  it("sent > given the fee has no processing days > the request says 3-5 business days", async () => {
    await sendFiveHundred();
    expect(screen.getByText("Within 3-5 business days")).toBeTruthy();
  });

  it("sent > given the wallet changes after the withdrawal > the request keeps the range the member was promised", async () => {
    wallet.fee = { fee_withdraw_thb: 20, minimum_withdraw_thb: 50, withdraw_processing_days_max: 6, withdraw_processing_days_min: 4 };
    const answer = backend.post.getMockImplementation();
    backend.post.mockImplementation(async (path: string, body?: { amount?: number }) => {
      // The wallet refetch that follows the withdrawal now reports a different range.
      if (path === "/withdraw/bank-transfer") {
        wallet.fee = { fee_withdraw_thb: 20, minimum_withdraw_thb: 50, withdraw_processing_days_max: 4, withdraw_processing_days_min: 2 };
      }
      return answer?.(path, body);
    });
    await sendFiveHundred();
    expect(screen.getByText("Within 4-6 business days")).toBeTruthy();
    expect(screen.queryByText("Within 2-4 business days")).toBeNull();
  });

  it("sent > given the history button > opens the withdrawals list", async () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm and withdraw" }));
    });
    await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "View withdrawal history" }));
    expect(nav.replace).toHaveBeenCalledWith({ params: { tab: "withdraw" }, pathname: "/wallet/transactions" });
    fireEvent.click(screen.getByRole("button", { name: "Back to my wallet" }));
    expect(nav.replace).toHaveBeenCalledWith("/wallet");
  });

  // Owner, 2026-10-14: a code from the coupon page uses itself once there is an amount (no Apply tap).
  it("coupon > given a code from the coupon page > it uses itself once an amount is typed", async () => {
    route.params = { coupon: "GGCFREE3" };
    renderWithdraw();
    expect(screen.getByLabelText("Enter coupon code")).toHaveProperty("value", "GGCFREE3");
    expect(previewFeeBodies()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    await waitFor(() => expect(screen.getByText("Coupon saves 20.00 THB")).toBeTruthy());
    expect(previewFeeBodies()).toEqual([expect.objectContaining({ amount: 500, coupon_code: "GGCFREE3" })]);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const sheet = within(screen.getByTestId("withdraw-guide-check"));
    expect(sheet.getByText("500.00")).toBeTruthy();
    expect(sheet.getByText("−0.00 THB")).toBeTruthy();
    expect(sheet.getByText("GGCFREE3")).toBeTruthy();
  });

  it("coupon > given the amount changes after the code was used > it uses itself again, no re-apply message", async () => {
    route.params = { coupon: "GGCFREE3" };
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    await waitFor(() => expect(screen.getByText("Coupon saves 20.00 THB")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1000" } });
    expect(screen.queryByText("Amount changed — re-apply your coupon code.")).toBeNull();
    expect(screen.queryByText("Coupon saves 20.00 THB")).toBeNull();
    await waitFor(() => expect(screen.getByText("Coupon saves 20.00 THB")).toBeTruthy());
    expect(previewFeeBodies().at(-1)).toMatchObject({ amount: 1000, coupon_code: "GGCFREE3" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(screen.getByTestId("withdraw-guide-check")).getByText("1,000.00")).toBeTruthy();
  });

  it("coupon > given the code does not work > it says so once and does not keep trying", async () => {
    route.params = { coupon: "GGCFREE3" };
    backend.post.mockImplementation(async (path: string) => {
      if (path === "/withdraw/preview-fee") throw new Error("used up");
      return {};
    });
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    await waitFor(() => expect(previewFeeBodies()).toHaveLength(1));
    await pause(900);
    expect(previewFeeBodies()).toHaveLength(1);
    expect(screen.queryByText("Coupon saves 20.00 THB")).toBeNull();
  });

  it("coupon > given a code the member typed themselves > it still waits for Apply, as today", async () => {
    renderWithdraw();
    fireEvent.click(screen.getByRole("button", { name: "Coupon code" }));
    fireEvent.change(screen.getByLabelText("Enter coupon code"), { target: { value: "GGCFREE3" } });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    await pause(900);
    expect(previewFeeBodies()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.getByText("Coupon saves 20.00 THB")).toBeTruthy());
  });
});
