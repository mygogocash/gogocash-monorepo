import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4661 slice 2 and its follow-up #5155: the withdraw form has to DRAW the
 * "Confirm it's you" sheet. payout-wallet-step-up.render.test.tsx replaces the
 * whole hook with a spy whose `sheet` is null, so it cannot see the sheet go
 * missing: if `{stepUp.sheet}` moved out of the withdraw form, the proof
 * request would hang with nothing on screen and Withdraw would stay disabled
 * until the member left the page. This file keeps the REAL useAddSignInStepUp
 * and stubs only AddSignInStepUpSheet (the sheet has its own tests).
 */
const backend = vi.hoisted(() => ({ post: vi.fn() }));
const integrity = vi.hoisted(() => ({
  getPlayIntegrityHeaders: vi.fn(),
  maybeShowPlayIntegrityRemediation: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: {
    _id: "customer-1",
    access_token: "private-backend-jwt",
    // VN is stablecoin-only, so the manual (crypto) rail is the one offered.
    market: "VN",
  },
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
  return { ...actual, useLocalSearchParams: () => ({}) };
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
  captureHandledException: vi.fn(),
}));

vi.mock("@mobile/analytics/events", () => analytics);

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
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@mobile/withdraw/playIntegrity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/withdraw/playIntegrity")>()),
  getPlayIntegrityHeaders: integrity.getPlayIntegrityHeaders,
  maybeShowPlayIntegrityRemediation:
    integrity.maybeShowPlayIntegrityRemediation,
}));

// The real hook warms this on web when a proof is asked for.
vi.mock("@mobile/auth/firebaseSocialLinkAuth", () => ({
  requestFirebaseSocialLinkToken: vi.fn(async () => "fake-id-token"),
}));

// The ONLY stub: the sheet itself. It shows the purpose it was opened for, and
// its two buttons answer as the real sheet does (proven, or closed).
vi.mock("@mobile/screens/guide/profileInfo/AddSignInStepUpSheet", () => ({
  AddSignInStepUpSheet: (props: {
    onClose: () => void;
    onProven: (proof: string) => void;
    request: { purpose: string };
  }) =>
    createElement(
      "div",
      { "data-purpose": props.request.purpose, "data-testid": "step-up-sheet" },
      createElement(
        "button",
        {
          onClick: () => props.onProven("fake-payout-wallet-proof-1"),
          type: "button",
        },
        "Stub: prove it is me",
      ),
      createElement(
        "button",
        { onClick: props.onClose, type: "button" },
        "Stub: close the sheet",
      ),
    ),
  TelegramAgainSheet: () => null,
}));

import { ApiError } from "@mobile/api/client";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

const OTHER_WALLET = `0x${"b".repeat(40)}`;
// Obviously fake values; real tokens and proofs never belong in fixtures.
const FAKE_PROOF = "fake-payout-wallet-proof-1";
const INTEGRITY_RESULT = {
  handle: "fake-handle-1",
  headers: {
    "X-Play-Integrity-Nonce": "FAKEnonceFAKEnonceFAKEnonceFAKEnonceFAKEnon",
    "X-Play-Integrity-Token": "fake.integrity.token",
  },
};
const ACCEPTED = {
  data: { _id: "withdraw-manual-1", status: "pending" },
  success: true,
};

const proofRequired = () =>
  new ApiError(
    "To withdraw to a different wallet, first confirm it is you, then try again.",
    400,
    "PAYOUT_WALLET_PROOF_REQUIRED",
  );

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
    ),
  );
}

async function submitManualWithdrawal() {
  fireEvent.change(screen.getByPlaceholderText("0.00"), {
    target: { value: "25" },
  });
  fireEvent.change(screen.getByPlaceholderText("0x… MiniPay wallet address"), {
    target: { value: OTHER_WALLET },
  });
  // #2219: let the just-enabled Withdraw button settle before the click.
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
}

function manualCalls() {
  return backend.post.mock.calls.filter(
    ([path]) => path === "/withdraw/request-manual",
  );
}

/** Answers each manual POST in turn; the last answer repeats. */
function answerManual(...answers: Array<() => Promise<unknown>>) {
  let call = 0;
  backend.post.mockImplementation((path: string) => {
    if (path !== "/withdraw/request-manual") {
      return Promise.reject(new Error(`Unexpected POST ${path}`));
    }
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return answer();
  });
}

describe("manual MiniPay withdrawal > the Confirm it's you sheet is on the form (#5155)", () => {
  beforeEach(() => {
    backend.post.mockReset();
    auth.getSession.mockReset();
    auth.getSession.mockResolvedValue(auth.session);
    integrity.getPlayIntegrityHeaders.mockReset();
    integrity.getPlayIntegrityHeaders.mockResolvedValue(INTEGRITY_RESULT);
    integrity.maybeShowPlayIntegrityRemediation.mockReset();
    integrity.maybeShowPlayIntegrityRemediation.mockResolvedValue(false);
    for (const spy of Object.values(analytics)) spy.mockReset();
    globalThis.localStorage.clear();
  });

  it("#5155: PAYOUT_WALLET_PROOF_REQUIRED > the sheet appears on the form for purpose payout_wallet, and its proof goes on the one retry", async () => {
    answerManual(
      () => Promise.reject(proofRequired()),
      () => Promise.resolve(ACCEPTED),
    );

    renderScreen();
    // No sheet before the server asks for one.
    expect(screen.queryByTestId("step-up-sheet")).toBeNull();
    await submitManualWithdrawal();

    // The real hook opens it for the real page, with the purpose the server's
    // single-use proof is bound to.
    const sheet = await screen.findByTestId("step-up-sheet");
    expect(sheet.getAttribute("data-purpose")).toBe("payout_wallet");
    // The request is waiting on the member, not sent a second time.
    expect(manualCalls()).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByText("Stub: prove it is me"));
    });

    expect(
      await screen.findByText(/to MiniPay submitted successfully!/),
    ).toBeTruthy();
    expect(manualCalls()).toHaveLength(2);
    expect(manualCalls()[1][1]).toHaveProperty("reauth_proof", FAKE_PROOF);
  });

  it("#5155: the member closes the sheet > nothing more is sent, and the confirm-first words show", async () => {
    answerManual(() => Promise.reject(proofRequired()));

    renderScreen();
    await submitManualWithdrawal();
    await screen.findByTestId("step-up-sheet");

    await act(async () => {
      fireEvent.click(screen.getByText("Stub: close the sheet"));
    });

    expect(
      await screen.findByText(/confirm it's you first, then try again/),
    ).toBeTruthy();
    // The sheet slides out on its own animation, so its removal is not asserted.
    expect(manualCalls()).toHaveLength(1);
  });
});
