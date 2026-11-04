import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use: the phone Wallet is the guide page.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet";
});

// What the two wallet endpoints answer in each test.
const payloads = vi.hoisted(() => ({
  check: null as Record<string, unknown> | null,
  listCheck: null as Record<string, unknown> | null,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => false,
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: "backend",
    }),
  };
});
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "wallet-user",
    access_token: "wallet-token",
    username: "Wallet user",
  }),
}));
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: ({ resourceId }: { resourceId: string }) => {
    const shared = {
      endpoint: `/test/${resourceId}`,
      error: null,
      retry: vi.fn(),
      source: "backend",
    };
    if (resourceId === "wallet")
      return { ...shared, data: payloads.check, status: "ready" };
    if (resourceId === "walletTransactions")
      return { ...shared, data: payloads.listCheck, status: "ready" };
    return { ...shared, data: null, status: "empty" };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

/**
 * #3107 D3-B: a partner take-back shows as its own wallet row ("Lazada notice:
 * ...", "-50.00"), and the amount still owed shows when the balance is below 0,
 * on both Wallet designs.
 */
const GUIDE_MIX = "appTextRules,guideWallet";

const TAKE_BACK = {
  _id: "adj1",
  kind: "take_back",
  amount: 50,
  currency: "THB",
  brand: "Lazada",
  reason_type: "cancelled_or_returned",
  conversion_id: "9100",
  createdAt: "2026-10-29T03:00:00.000Z",
};
const NOTICE_TEXT = "Lazada notice: Order was cancelled or returned";
/** The guide page words the same line in the brand's name (owner 2026-11-04). */
const GUIDE_NOTICE_TEXT = "Lazada cancelled after confirming";
const OWED_LINE =
  "Amount still owed: ฿93.64. It comes off your next cashback. You do not need to do anything.";

const LIST_CHECK = {
  allConversions: [],
  totalsByStatusAndCurrency: [
    { status: "approved", totalTHB: 406.36, totalUSD: 11.34 },
  ],
  withdrawList: [],
  withdrawSumThbApproved: { netAmount: 0, count: 0 },
  withdrawSumThbPending: { netAmount: 0, count: 0 },
  withdrawFeeSumThbApproved: { feeAmount: 0, count: 0 },
  withdrawSumThbInProgress: { grossAmount: 0, count: 0 },
  walletAdjustmentSumThb: { netAmount: -50, count: 1 },
  partnerReversalLines: [TAKE_BACK],
};

const CHECK = {
  netAmount: 0,
  netAmountTHB: 0,
  totalPayoutTHB: -93.64,
  totalPayoutUSD: 0,
};

function renderWallet() {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 390,
    writable: true,
  });
  act(() => window.dispatchEvent(new Event("resize")));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, null, createElement(CustomerWalletScreen)),
    ),
  );
}

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = GUIDE_MIX;
});

describe("#3107 D3-B Wallet > the partner take-back line", () => {
  it('guide page > given a take-back line > then a row shows "Lazada notice", "Lazada cancelled after confirming", "Lazada took it back" and "-50.00"', async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    const rows = await screen.findAllByTestId("guide-wallet-row");
    const notice = rows.find((row) => row.textContent?.includes(GUIDE_NOTICE_TEXT));
    expect(notice).toBeDefined();
    expect(notice?.textContent).toContain("Lazada notice");
    expect(notice?.textContent).toContain("Lazada took it back");
    expect(notice?.textContent).toContain("-50.00");
  });

  it("guide page > given amountStillOwedTHB > then the owed notice", async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = { ...CHECK, amountStillOwedTHB: 93.64 };
    renderWallet();

    expect(
      (await screen.findByTestId("wallet-amount-still-owed")).textContent,
    ).toBe(OWED_LINE);
  });

  it("guide page > given no amountStillOwedTHB > then no owed notice", async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    await screen.findByTestId("guide-wallet-title");
    expect(screen.queryByTestId("wallet-amount-still-owed")).toBeNull();
  });

  it("guide page > tapping the take-back row > then the sheet says Balance adjustment, the brand and why it was taken back", async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    const rows = await screen.findAllByTestId("guide-wallet-row");
    const notice = rows.find((row) => row.textContent?.includes(GUIDE_NOTICE_TEXT));
    expect(notice).toBeDefined();
    fireEvent.click(notice as HTMLElement);

    const sheet = await screen.findByTestId("guide-wallet-detail");
    expect(sheet.textContent).toContain("Balance adjustment");
    expect(sheet.textContent).toContain("Lazada");
    const why = within(sheet).getByTestId("guide-wallet-partner-notice").textContent;
    expect(why).toContain("Why it was taken back");
    expect(why).toContain("If Lazada confirms again, the cashback comes back automatically.");
    expect(sheet.textContent).not.toContain("Product");
    // 18B (#4812): the take-back box is the sheet's only explanation; no bare "Reason" line.
    expect(within(sheet).queryAllByText("Reason")).toHaveLength(0);
  });

  it("today's page > given the design mix off, a take-back and the owed amount > then the row, its kind word and the owed notice show", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    payloads.listCheck = LIST_CHECK;
    payloads.check = { ...CHECK, amountStillOwedTHB: 93.64 };
    renderWallet();

    expect(
      (await screen.findByTestId("wallet-amount-still-owed")).textContent,
    ).toBe(OWED_LINE);
    expect(document.body.textContent).toContain("Balance adjustment");
    expect(document.body.textContent).toContain(NOTICE_TEXT);
    expect(document.body.textContent).toContain("-50.00 THB");
    expect(screen.queryByTestId("guide-wallet-title")).toBeNull();
  });

  // 18B (#4812) slice 3: the inviter's referral bonus line is worded as the bonus.
  const BONUS_LIST_CHECK = {
    ...LIST_CHECK,
    walletAdjustmentSumThb: { netAmount: -10.5, count: 1 },
    partnerReversalLines: [
      {
        _id: "adj9",
        kind: "take_back",
        amount: 10.5,
        currency: "THB",
        brand: "Referral bonus",
        subject: "referral_bonus",
        conversion_id: "701",
        createdAt: "2026-11-03T17:00:05.000Z",
      },
    ],
  };

  it("guide page > given a referral bonus taken back > then its row says Referral bonus taken back, and its sheet has no partner notice", async () => {
    payloads.listCheck = BONUS_LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    const rows = await screen.findAllByTestId("guide-wallet-row");
    const row = rows.find((r) =>
      r.textContent?.includes("Referral bonus taken back"),
    );
    expect(row).toBeDefined();
    expect(row?.textContent).toContain("-10.50");
    expect(document.body.textContent).not.toContain("notice:");
    fireEvent.click(row as HTMLElement);

    const sheet = await screen.findByTestId("guide-wallet-detail");
    expect(sheet.textContent).toContain("Referral bonus");
    expect(sheet.textContent).toContain("701");
    // 18B (#4812) slice 3b: the sheet says it too, under Reason.
    expect(sheet.textContent).toContain("Reason");
    expect(sheet.textContent).toContain("Referral bonus taken back");
    expect(
      within(sheet).queryByTestId("guide-wallet-partner-notice"),
    ).toBeNull();
  });

  it("today's page > given a referral bonus taken back > then the row says Referral bonus taken back, never a notice", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    payloads.listCheck = BONUS_LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    await screen.findByText("Referral bonus taken back");
    expect(document.body.textContent).toContain("-10.50 THB");
    expect(document.body.textContent).not.toContain("notice:");
  });
});
