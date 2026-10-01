import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({ post: vi.fn() }));
const searchParams = vi.hoisted(() => ({
  current: {} as Record<string, string | undefined>,
}));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: {
    _id: "customer-1",
    access_token: "private-backend-jwt",
  },
}));
const observability = vi.hoisted(() => ({ captureHandledException: vi.fn() }));
// The wallet resource the screen loads. `null` keeps the ready wallet below;
// a test sets this to drive the load path itself.
const walletResource = vi.hoisted(() => ({ current: null as unknown }));
const payoutMethods = vi.hoisted(() => ({
  methods: [
    {
      accountName: "Ada Lovelace",
      accountNo: "1234567890",
      bankName: "Bangkok Bank",
      id: "bank-1",
      isDefault: true,
      type: "bank" as const,
    },
  ],
  saveMethod: vi.fn(),
  findMethodById: vi.fn(),
}));
const analytics = vi.hoisted(() => ({
  trackWithdrawBlocked: vi.fn(),
  trackWithdrawFailed: vi.fn(),
  trackWithdrawFormError: vi.fn(),
  trackWithdrawMethodSelected: vi.fn(),
  trackWithdrawStarted: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => searchParams.current,
  };
});

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: vi.fn(),
    patch: vi.fn(),
    post: backend.post,
  }),
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: auth.getSession }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => auth.session,
}));

vi.mock("@mobile/observability/client", () => ({
  captureHandledException: observability.captureHandledException,
}));

vi.mock("@mobile/analytics/events", () => analytics);

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () =>
    walletResource.current ?? {
      data: {
        fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
        netAmount: 3_000,
        netAmountTHB: 3_000,
        totalPayoutTHB: 0,
        totalPayoutUSD: 0,
      },
      status: "ready",
    },
}));

vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: payoutMethods.findMethodById,
    methods: payoutMethods.methods,
    saveMethod: payoutMethods.saveMethod,
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

import { ApiError } from "@mobile/api/client";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";
import { withdrawCommandStorageKey } from "@mobile/withdraw/withdrawCommandStorage";
import {
  handOffWithdrawCoupon,
  takeWithdrawCouponHandoff,
  WITHDRAW_COUPON_HANDOFF_TTL_MS,
} from "@mobile/withdraw/withdrawCouponHandoff";

function renderWithdrawScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const renderTree = () =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
    );
  const rendered = render(renderTree());
  return {
    ...rendered,
    rerenderWithdraw: () => rendered.rerender(renderTree()),
  };
}

function renderMethodCreateScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "methodCreate" }),
    ),
  );
}

function enterValidBankMethod() {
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
}

function enterValidWithdrawal() {
  fireEvent.change(screen.getByPlaceholderText("0.00"), {
    target: { value: "1000" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Select your bank:/ }));
  fireEvent.click(screen.getByRole("button", { name: "Bangkok Bank" }));
}

describe("CustomerMoneyActionScreen withdraw fee coupon", () => {
  beforeEach(() => {
    searchParams.current = {};
    walletResource.current = null;
    takeWithdrawCouponHandoff();
    backend.post.mockReset();
    auth.getSession.mockReset();
    auth.getSession.mockResolvedValue(auth.session);
    observability.captureHandledException.mockReset();
    payoutMethods.methods = [
      {
        accountName: "Ada Lovelace",
        accountNo: "1234567890",
        bankName: "Bangkok Bank",
        id: "bank-1",
        isDefault: true,
        type: "bank",
      },
    ];
    payoutMethods.saveMethod.mockReset();
    payoutMethods.findMethodById.mockReset();
    analytics.trackWithdrawFormError.mockReset();
    analytics.trackWithdrawBlocked.mockReset();
    analytics.trackWithdrawFailed.mockReset();
    globalThis.localStorage.clear();
  });

  it("shows a duplicate payout method conflict inline without reporting it as an exception", async () => {
    payoutMethods.saveMethod.mockRejectedValue(
      new ApiError(
        "Account number already exists",
        409,
        "WITHDRAW_METHOD_DUPLICATE",
      ),
    );

    renderMethodCreateScreen();
    enterValidBankMethod();
    fireEvent.click(screen.getByText("Save"));

    expect(
      await screen.findByText(
        /This withdrawal method is already saved\. Edit the existing method or use a different account\./,
      ),
    ).toBeTruthy();
    expect(observability.captureHandledException).not.toHaveBeenCalled();
    expect(analytics.trackWithdrawFormError).toHaveBeenCalledWith(null, {
      attemptNumber: 1,
      errorType: "duplicate_method",
      fieldName: "payout_account",
    });
  });

  it("bank form > shows Owner English Name and saves Thai | English", async () => {
    payoutMethods.saveMethod.mockResolvedValue(undefined);

    renderMethodCreateScreen();

    expect(screen.getByText("Owner English Name")).toBeTruthy();
    enterValidBankMethod();
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(payoutMethods.saveMethod).toHaveBeenCalledWith(
        expect.objectContaining({
          accountName: "เอดา เลิฟเลซ | Ada Lovelace",
          type: "bank",
        }),
        undefined,
      ),
    );
  });

  it("treats the legacy 409 duplicate message as an expected conflict", async () => {
    payoutMethods.saveMethod.mockRejectedValue(
      new ApiError("Account number already exists", 409),
    );

    renderMethodCreateScreen();
    enterValidBankMethod();
    fireEvent.click(screen.getByText("Save"));

    expect(
      await screen.findByText(
        /This withdrawal method is already saved\. Edit the existing method or use a different account\./,
      ),
    ).toBeTruthy();
    expect(observability.captureHandledException).not.toHaveBeenCalled();
    expect(analytics.trackWithdrawFormError).toHaveBeenCalledWith(null, {
      attemptNumber: 1,
      errorType: "duplicate_method",
      fieldName: "payout_account",
    });
  });

  it("normalizes formatted account paste before saving", async () => {
    payoutMethods.saveMethod.mockResolvedValue(undefined);

    renderMethodCreateScreen();
    fireEvent.change(
      screen.getByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
      { target: { value: "Bangkok Bank" } },
    );
    fireEvent.change(screen.getByPlaceholderText("Account Number"), {
      target: { value: "123-456 7890" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full Name"), {
      target: { value: "เอดา เลิฟเลซ" },
    });
    fireEvent.change(screen.getByPlaceholderText("English Name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(payoutMethods.saveMethod).toHaveBeenCalledWith(
        expect.objectContaining({
          accountName: "เอดา เลิฟเลซ | Ada Lovelace",
          accountNo: "1234567890",
        }),
        undefined,
      ),
    );
  });

  it("shows non-digit account input inline with typed analytics and no exception", async () => {
    renderMethodCreateScreen();
    fireEvent.change(
      screen.getByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
      { target: { value: "Bangkok Bank" } },
    );
    fireEvent.change(screen.getByPlaceholderText("Account Number"), {
      target: { value: "123A456" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full Name"), {
      target: { value: "เอดา เลิฟเลซ" },
    });
    fireEvent.change(screen.getByPlaceholderText("English Name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.click(screen.getByText("Save"));

    expect(
      await screen.findByText(/Account number must contain digits only\./),
    ).toBeTruthy();
    expect(payoutMethods.saveMethod).not.toHaveBeenCalled();
    expect(observability.captureHandledException).not.toHaveBeenCalled();
    expect(analytics.trackWithdrawFormError).toHaveBeenCalledWith(null, {
      attemptNumber: 1,
      errorType: "invalid_format",
      fieldName: "payout_account",
    });
  });

  it("shows maintenance copy when saving a payout method is refused for maintenance (#3041)", async () => {
    payoutMethods.saveMethod.mockRejectedValue(
      new ApiError("Service is under maintenance.", 503, "MAINTENANCE", 120),
    );

    renderMethodCreateScreen();
    enterValidBankMethod();
    fireEvent.click(screen.getByText("Save"));

    expect(
      await screen.findByText(
        /GoGoCash is having a short maintenance break\. Please try again in a few minutes\./,
      ),
    ).toBeTruthy();
    expect(observability.captureHandledException).not.toHaveBeenCalled();
  });

  it("continues reporting unexpected payout method save failures", async () => {
    const unexpectedError = new ApiError("Service unavailable", 503);
    payoutMethods.saveMethod.mockRejectedValue(unexpectedError);

    renderMethodCreateScreen();
    enterValidBankMethod();
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() =>
      expect(observability.captureHandledException).toHaveBeenCalledWith(
        unexpectedError,
        { surface: "CustomerMoneyActionScreen.saveMethod" },
      ),
    );
  });

  it("hydrates the persisted default payout method before withdrawal", async () => {
    backend.post.mockImplementation((path: string) => {
      if (path === "/withdraw/bank-transfer") {
        return Promise.resolve({
          data: { _id: "withdraw-default", status: "pending" },
          message: "Withdraw request created",
          status: "success",
        });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderWithdrawScreen();

    await waitFor(() =>
      expect(screen.getByTestId("withdraw-bank-select").textContent).toContain(
        "Bangkok Bank",
      ),
    );
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "1000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() =>
      expect(backend.post).toHaveBeenCalledWith(
        "/withdraw/bank-transfer",
        expect.objectContaining({
          account_number: "1234567890",
          bank_name: "Bangkok Bank",
        }),
        expect.objectContaining({ "Idempotency-Key": expect.any(String) }),
        {
          expectedSessionIdentity: {
            accessToken: "private-backend-jwt",
            accountId: "customer-1",
          },
        },
      ),
    );
  });

  it("clears method validation when a persisted default hydrates after submit", async () => {
    payoutMethods.methods = [];
    const rendered = renderWithdrawScreen();

    const selector = screen.getByTestId("withdraw-bank-select");
    const initialClassName = selector.className;
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "1000" },
    });

    expect(selector.className).toBe(initialClassName);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() =>
      expect(screen.getByTestId("withdraw-bank-select").className).not.toBe(
        initialClassName,
      ),
    );
    const validationClassName = screen.getByTestId(
      "withdraw-bank-select",
    ).className;
    expect(backend.post).not.toHaveBeenCalled();

    payoutMethods.methods = [
      {
        accountName: "Ada Lovelace",
        accountNo: "1234567890",
        bankName: "Bangkok Bank",
        id: "bank-1",
        isDefault: true,
        type: "bank",
      },
    ];
    rendered.rerenderWithdraw();

    await waitFor(() =>
      expect(screen.getByTestId("withdraw-bank-select").textContent).toContain(
        "Bangkok Bank",
      ),
    );
    expect(screen.getByTestId("withdraw-bank-select").className).not.toBe(
      validationClassName,
    );
  });

  it("clears method validation after manually selecting a late non-default method", async () => {
    payoutMethods.methods = [];
    const rendered = renderWithdrawScreen();
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "1000" },
    });
    const selector = screen.getByTestId("withdraw-bank-select");
    const initialClassName = selector.className;
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() =>
      expect(screen.getByTestId("withdraw-bank-select").className).not.toBe(
        initialClassName,
      ),
    );
    const validationClassName = screen.getByTestId(
      "withdraw-bank-select",
    ).className;

    payoutMethods.methods = [
      {
        accountName: "Ada Lovelace",
        accountNo: "1234567890",
        bankName: "Bangkok Bank",
        id: "bank-1",
        isDefault: false,
        type: "bank",
      },
    ];
    rendered.rerenderWithdraw();
    fireEvent.click(screen.getByRole("button", { name: "Select your bank" }));
    fireEvent.click(screen.getByRole("button", { name: "Bangkok Bank" }));

    await waitFor(() =>
      expect(screen.getByTestId("withdraw-bank-select").className).not.toBe(
        validationClassName,
      ),
    );
    expect(backend.post).not.toHaveBeenCalled();
  });

  it("locks coupon input in flight, renders the authoritative quote, and submits its canonical code", async () => {
    let resolvePreview!: (value: unknown) => void;
    const pendingPreview = new Promise((resolve) => {
      resolvePreview = resolve;
    });
    backend.post.mockImplementation((path: string) => {
      if (path === "/withdraw/preview-fee") return pendingPreview;
      if (path === "/withdraw/bank-transfer") {
        return Promise.resolve({
          data: { _id: "withdraw-1", status: "pending" },
          message: "Withdraw request created",
          status: "success",
        });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderWithdrawScreen();
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "1000" },
    });
    const couponInput = screen.getByPlaceholderText("Enter coupon code");
    fireEvent.change(couponInput, { target: { value: "save10" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(backend.post).toHaveBeenCalledWith(
        "/withdraw/preview-fee",
        {
          amount: 1000,
          coupon_code: "SAVE10",
          currency: "THB",
          method: "bank_transfer",
        },
        undefined,
        {
          expectedSessionIdentity: {
            accessToken: "private-backend-jwt",
            accountId: "customer-1",
          },
        },
      ),
    );
    expect((couponInput as HTMLInputElement).readOnly).toBe(true);

    await act(async () => {
      resolvePreview({
        available_balance: 3_100,
        base_fee: 42,
        coupon: { code: "SAVE-CANON", name: "Canonical coupon" },
        currency: "THB",
        discount: 17,
        final_fee: 25,
        min_withdraw: 900,
        remaining_cashback: 2_100,
        you_will_receive: 975,
      });
      await pendingPreview;
    });

    expect(
      await screen.findByText("SAVE-CANON applied · You save 17.00 THB"),
    ).toBeTruthy();
    expect((couponInput as HTMLInputElement).value).toBe("SAVE-CANON");
    expect(screen.getByText("Minimum withdrawal: 900.00 THB")).toBeTruthy();
    expect(screen.getByText("42.00")).toBeTruthy();
    expect(screen.getByText("25.00 THB")).toBeTruthy();
    expect(screen.getByText("975.00 THB")).toBeTruthy();
    // 2,100.00 was the remaining-cashback row, which the summary no longer shows.
    expect(screen.queryByText("2,100.00 THB")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Select your bank:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Bangkok Bank" }));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() =>
      expect(backend.post).toHaveBeenCalledWith(
        "/withdraw/bank-transfer",
        expect.objectContaining({ coupon_code: "SAVE-CANON" }),
        expect.objectContaining({ "Idempotency-Key": expect.any(String) }),
        {
          expectedSessionIdentity: {
            accessToken: "private-backend-jwt",
            accountId: "customer-1",
          },
        },
      ),
    );
    await waitFor(() =>
      expect(
        globalThis.localStorage.getItem(withdrawCommandStorageKey),
      ).toBeNull(),
    );
  });

  it("uses the authoritative preview balance for client-side submit gating", async () => {
    backend.post.mockImplementation((path: string) => {
      if (path === "/withdraw/preview-fee") {
        return Promise.resolve({
          available_balance: 900,
          base_fee: 20,
          coupon: { code: "LIMITED", name: "Limited balance" },
          currency: "THB",
          discount: 5,
          final_fee: 15,
          min_withdraw: 300,
          remaining_cashback: 0,
          you_will_receive: 985,
        });
      }
      if (path === "/withdraw/bank-transfer") {
        return Promise.resolve({
          data: { _id: "withdraw-1", status: "pending" },
          message: "Withdraw request created",
          status: "success",
        });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderWithdrawScreen();
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "1000" },
    });
    fireEvent.change(screen.getByPlaceholderText("Enter coupon code"), {
      target: { value: "limited" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("LIMITED applied · You save 5.00 THB");

    fireEvent.click(screen.getByRole("button", { name: /^Select your bank:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Bangkok Bank" }));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    expect(
      await screen.findByText(/Insufficient available balance/),
    ).toBeTruthy();
    expect(backend.post).not.toHaveBeenCalledWith(
      "/withdraw/bank-transfer",
      expect.anything(),
      expect.anything(),
      {
        expectedSessionIdentity: {
          accessToken: "private-backend-jwt",
          accountId: "customer-1",
        },
      },
    );
  });

  it("does not report an expected 4xx withdraw rejection to error tracking", async () => {
    // A server-side business rejection (e.g. insufficient balance) is a handled
    // product outcome, not a crash — it must stay out of Error Tracking while
    // still surfacing to the user, mirroring the save path's classification.
    const rejection = new ApiError("Insufficient available balance.", 400);
    backend.post.mockImplementation((path: string) => {
      if (path !== "/withdraw/bank-transfer") {
        throw new Error(`Unexpected POST ${path}`);
      }
      return Promise.reject(rejection);
    });

    renderWithdrawScreen();
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    expect(
      await screen.findByText(/Insufficient available balance/),
    ).toBeTruthy();
    expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
    expect(analytics.trackWithdrawBlocked).toHaveBeenCalledWith(null, {
      blockReason: "risk",
      amount: 1000,
    });
    expect(analytics.trackWithdrawFailed).not.toHaveBeenCalled();
    expect(backend.post).toHaveBeenCalledWith(
      "/withdraw/bank-transfer",
      expect.anything(),
      expect.anything(),
      {
        expectedSessionIdentity: {
          accessToken: "private-backend-jwt",
          accountId: "customer-1",
        },
      },
    );
    expect(observability.captureHandledException).not.toHaveBeenCalledWith(
      rejection,
      { surface: "CustomerMoneyActionScreen.withdraw" },
    );
  });

  /*
   * #3041 — a maintenance window refuses the withdraw before anything is
   * written. The member is owed "try again in a few minutes" with the Withdraw
   * button still there to retry, and a planned window must not open one Error
   * Tracking issue per member who tried.
   */
  it("shows maintenance copy for a maintenance refusal and keeps it off error tracking", async () => {
    // The server's wording is not ours to rely on: a message that happens to
    // say "network" must not turn a definite refusal into the "we could not
    // confirm your withdrawal" copy.
    const rejection = new ApiError(
      "Payouts are paused while the network is under maintenance.",
      503,
      "MAINTENANCE",
      120,
    );
    backend.post.mockImplementation((path: string) => {
      if (path !== "/withdraw/bank-transfer") {
        throw new Error(`Unexpected POST ${path}`);
      }
      return Promise.reject(rejection);
    });

    renderWithdrawScreen();
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    expect(
      await screen.findByText(
        /GoGoCash is having a short maintenance break\. Please try again in a few minutes\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
    expect(observability.captureHandledException).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Withdraw" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });

  /*
   * #3041 — the wallet load is itself a POST (/withdraw/check), so a window
   * that refuses writes refuses it too. The screen then stops at the wallet
   * state before the form renders. That state must say "short break, try again
   * in a few minutes", never the server's fixed English sentence, and keep
   * Try again as the retry.
   */
  it("shows maintenance copy when the wallet load is refused for maintenance", () => {
    const retry = vi.fn();
    walletResource.current = {
      error: new ApiError(
        "Service is under maintenance.",
        503,
        "MAINTENANCE",
        120,
      ),
      retry,
      status: "error",
    };

    renderWithdrawScreen();

    expect(
      screen.getByText(
        "GoGoCash is having a short maintenance break. Please try again in a few minutes.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Service is under maintenance.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows frozen-wallet copy and emits block_reason=risk, not the generic swallow", async () => {
    const rejection = new ApiError(
      "Your wallet is frozen. Contact support before withdrawing.",
      403,
      "FORBIDDEN",
    );
    backend.post.mockImplementation((path: string) => {
      if (path !== "/withdraw/bank-transfer") {
        throw new Error(`Unexpected POST ${path}`);
      }
      return Promise.reject(rejection);
    });

    renderWithdrawScreen();
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    expect(
      await screen.findByText(
        /Your wallet is frozen\. Contact support before withdrawing/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
    expect(analytics.trackWithdrawBlocked).toHaveBeenCalledWith(null, {
      blockReason: "risk",
      amount: 1000,
    });
    expect(analytics.trackWithdrawFailed).not.toHaveBeenCalled();
    expect(observability.captureHandledException).not.toHaveBeenCalledWith(
      rejection,
      { surface: "CustomerMoneyActionScreen.withdraw" },
    );
  });

  it("prefills the coupon field from the coupon query param", () => {
    searchParams.current = { coupon: "freewd12" };
    renderWithdrawScreen();
    expect(
      (screen.getByTestId("withdraw-coupon-input") as HTMLInputElement).value,
    ).toBe("FREEWD12");
  });

  it("prefills the coupon field from the in-memory handoff, with no code in the URL", () => {
    // Daily Rewards hands a member-bound code off in memory and opens plain
    // /withdraw, so the bearer code never reaches window.location.
    handOffWithdrawCoupon("FREEWD-ABCD2345");
    renderWithdrawScreen();
    expect(
      (screen.getByTestId("withdraw-coupon-input") as HTMLInputElement).value,
    ).toBe("FREEWD-ABCD2345");
    // One-shot: a later visit to /withdraw starts empty.
    expect(takeWithdrawCouponHandoff()).toBeNull();
  });

  it("does not let an expired handoff prefill a later visit", () => {
    handOffWithdrawCoupon(
      "FREEWD-ABCD2345",
      Date.now() - WITHDRAW_COUPON_HANDOFF_TTL_MS - 1,
    );
    renderWithdrawScreen();
    expect(
      (screen.getByTestId("withdraw-coupon-input") as HTMLInputElement).value,
    ).toBe("");
  });

  it("surfaces the coupon 400 reason from Apply", async () => {
    backend.post.mockRejectedValue(
      new ApiError("This coupon has expired.", 400),
    );
    renderWithdrawScreen();
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "1000" },
    });
    fireEvent.change(screen.getByPlaceholderText("Enter coupon code"), {
      target: { value: "OLDCODE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText("This coupon has expired.")).toBeTruthy();
  });

  it("reuses a persisted command after remount and clears it only after confirmation", async () => {
    const firstError = new Error("network disconnected");
    let bankAttempt = 0;
    backend.post.mockImplementation((path: string) => {
      if (path !== "/withdraw/bank-transfer") {
        throw new Error(`Unexpected POST ${path}`);
      }
      bankAttempt += 1;
      return bankAttempt === 1
        ? Promise.reject(firstError)
        : Promise.resolve({
            data: { _id: "withdraw-1", status: "pending" },
            message: "Withdraw request created",
            status: "success",
          });
    });

    const firstRender = renderWithdrawScreen();
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() =>
      expect(observability.captureHandledException).toHaveBeenCalledWith(
        firstError,
        expect.objectContaining({
          surface: "CustomerMoneyActionScreen.withdraw",
          // A payout backend outage must stay separable from a member who
          // lost signal mid-submit; this is a plain Error, so it classifies
          // as unknown rather than being guessed.
          $exception_fingerprint: "withdraw_failed:unknown",
        }),
      ),
    );
    const firstBankCall = backend.post.mock.calls.find(
      ([path]) => path === "/withdraw/bank-transfer",
    );
    const firstKey = firstBankCall?.[2]?.["Idempotency-Key"];
    expect(firstKey).toEqual(expect.any(String));

    const pending = globalThis.localStorage.getItem(withdrawCommandStorageKey);
    expect(pending).toContain(firstKey);
    expect(pending).not.toContain(auth.session.access_token);
    expect(pending).not.toContain("Ada Lovelace");
    expect(pending).not.toContain("1234567890");

    firstRender.unmount();
    renderWithdrawScreen();
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() => expect(bankAttempt).toBe(2));
    const bankCalls = backend.post.mock.calls.filter(
      ([path]) => path === "/withdraw/bank-transfer",
    );
    expect(bankCalls[1]?.[2]?.["Idempotency-Key"]).toBe(firstKey);
    expect(await screen.findByText(/submitted successfully/)).toBeTruthy();
    await waitFor(() =>
      expect(
        globalThis.localStorage.getItem(withdrawCommandStorageKey),
      ).toBeNull(),
    );
  });
});

describe("CustomerMoneyActionScreen payout method tabs (#2758)", () => {
  beforeEach(() => {
    searchParams.current = {};
    payoutMethods.findMethodById.mockReset();
  });

  it("add > renders the shared section tabs with one selected tab that switches the form", () => {
    renderMethodCreateScreen();

    expect(screen.getByRole("tablist")).toBeTruthy();
    const bank = screen.getByRole("tab", { name: "Bank" });
    const promptPay = screen.getByRole("tab", { name: "PromptPay" });
    expect(bank.getAttribute("aria-selected")).toBe("true");
    expect(promptPay.getAttribute("aria-selected")).toBe("false");
    expect(promptPay.getAttribute("aria-disabled")).not.toBe("true");

    fireEvent.click(promptPay);

    expect(
      screen.getByRole("tab", { name: "PromptPay" }).getAttribute("aria-selected"),
    ).toBe("true");
    // The bank picker is the bank form's own field; PromptPay has no bank to choose.
    expect(
      screen.queryByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
    ).toBeNull();
  });

  it("edit > keeps the method's own type selected and the other types inert", () => {
    searchParams.current = { id: "bank-1" };
    payoutMethods.findMethodById.mockReturnValue(payoutMethods.methods[0]);

    renderMethodCreateScreen();

    const bank = screen.getByRole("tab", { name: "Bank" });
    const promptPay = screen.getByRole("tab", { name: "PromptPay" });
    expect(bank.getAttribute("aria-selected")).toBe("true");
    expect(promptPay.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(promptPay);

    expect(
      screen.getByRole("tab", { name: "Bank" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen.getByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
    ).toBeTruthy();
  });
});
