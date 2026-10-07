import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AccessibilityInfo } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  authed: true,
  params: {} as Record<string, string | undefined>,
  missingOrder: "live" as "live" | "hidden",
  supportChat: "hidden" as "live" | "hidden",
  post: vi.fn(),
  push: vi.fn(),
  dismissTo: vi.fn(),
  copy: vi.fn(async (_value: string) => true),
  haptic: vi.fn(),
  openUrl: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "https://api.test" }),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: state.post, post: state.post }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "user-a",
    access_token: "user-a-token",
    region: "TH",
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: state.authed }),
}));
vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ locale: "en", region: "TH" }),
  useRegion: () => ({ region: "TH", regionSource: "default", setRegion: () => {} }),
}));
vi.mock("@mobile/navigation/appChrome", () => ({
  useSessionAppChrome: () => ({
    features: { missing_order: state.missingOrder, support_chat: state.supportChat },
  }),
}));
vi.mock("@mobile/lib/clipboard", () => ({
  copyToClipboard: (value: string) => state.copy(value),
}));
vi.mock("@mobile/lib/hapticMoment", () => ({
  playHaptic: (moment: string) => state.haptic(moment),
}));
vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: (url: string) => state.openUrl(url),
}));
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: ({ href }: { href: unknown }) => (
    <span data-href={String(href)} data-testid="redirect" />
  ),
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => false,
    dismissTo: state.dismissTo,
    navigate: state.push,
    push: state.push,
    replace: state.push,
  }),
  usePathname: () => "/wallet",
  useLocalSearchParams: () => state.params,
}));
vi.mock("@mobile/navigation/CustomerMenuScreen", () => ({
  CustomerMenuScreen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@mobile/screens/CustomerWalletScreen", () => ({
  CustomerWalletScreen: () => <span data-testid="legacy-wallet-screen">legacy</span>,
}));

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerActivityV2Screen } from "@mobile/screens/v2/activity/CustomerActivityV2Screen";
import WalletRoute from "../../app/wallet";

const NOW_ISO = new Date().toISOString();

type Payloads = {
  wallet?: unknown;
  history?: unknown;
  myCashback?: unknown;
};

const walletPayload = (netAmountTHB: number) => ({ netAmountTHB, totalPayoutTHB: netAmountTHB });

const fullHistory = (pendingTHB = 88) => ({
  allConversions: [
    {
      conversion_id: 771733281,
      conversion_status: "pending",
      currency: "THB",
      datetime_conversion: NOW_ISO,
      offer_name_display: "Orbit Airways",
      payoutNew: 88,
    },
    {
      conversion_id: 799865501,
      conversion_status: "approved",
      currency: "THB",
      datetime_conversion: NOW_ISO,
      offer_name_display: "Glow Theory",
      payoutNew: 120,
    },
    {
      conversion_id: 769382022,
      conversion_status: "quarantined",
      original_conversion_status: "pending",
      currency: "THB",
      datetime_conversion: NOW_ISO,
      offer_name_display: "Quick Cart",
      payoutNew: 15,
    },
  ],
  withdrawList: [
    {
      _id: "w-paid",
      status: "paid",
      method: "promptpay",
      account_number: "0812345678",
      account_name: "Somchai Jaidee",
      amount_net: 1000,
      currency: "THB",
      createdAt: NOW_ISO,
    },
  ],
  totalsByStatusAndCurrency: [
    { status: "pending", totalTHB: pendingTHB },
    { status: "approved", totalTHB: 1200 },
    { status: "quarantined", totalTHB: 15 },
  ],
  withdrawSumThbApproved: { netAmount: 1000 },
});

function serve({ history = fullHistory(), myCashback, wallet = walletPayload(125.5) }: Payloads) {
  state.post.mockImplementation(async (path: string) => {
    if (path.includes("list-check")) return history;
    if (path.includes("check-my-cashback")) {
      return myCashback ?? { availableTHB: 0, totalMyCashbackTHB: 0, myCashbackUserUnlinked: true };
    }
    if (path.includes("/withdraw/check")) return wallet;
    return {};
  });
}

function mount(node: ReactNode = <CustomerActivityV2Screen />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  resetSessionEntrances();
  state.authed = true;
  state.params = {};
  state.missingOrder = "live";
  state.supportChat = "hidden";
  state.post.mockReset();
  state.push.mockReset();
  state.dismissTo.mockReset();
  state.copy.mockReset();
  state.copy.mockImplementation(async () => true);
  state.haptic.mockClear();
  state.openUrl.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Activity v2 — money states", () => {
  it("shows a labelled skeleton while balances load, never a zero balance", () => {
    state.post.mockImplementation(() => new Promise(() => {}));
    mount();
    expect(screen.getByRole("heading", { name: "Activity" })).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Loading your activity" })).toBeTruthy();
    expect(screen.queryByText(/0\.00/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });

  it("turns a partial failure into retry, not money, and recovers", async () => {
    state.post.mockImplementation(async (path: string) =>
      path.includes("list-check") ? Promise.reject(new Error("offline")) : walletPayload(125),
    );
    mount();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("We couldn't load your activity")).toBeTruthy();
    expect(screen.queryByText(/125\.00/)).toBeNull();
    serve({});
    fireEvent.click(retry);
    expect(await screen.findByTestId("activity-balance-available")).toBeTruthy();
  });

  it("renders the withdrawable hero alone, labelled secondaries, and the Withdraw gate", async () => {
    serve({});
    mount();
    const hero = await screen.findByTestId("activity-balance-available");
    expect(hero.textContent).toBe("125.50 THB");
    const card = screen.getByTestId("wallet-dashboard");
    expect(within(card).getByText("Pending")).toBeTruthy();
    expect(within(card).getByText("88.00")).toBeTruthy();
    expect(within(card).getByText("Total withdrawn")).toBeTruthy();
    expect(within(card).getByText("1,000.00")).toBeTruthy();
    expect(within(card).getByText("Total earned")).toBeTruthy();
    expect(within(card).getByText("1,200.00")).toBeTruthy();
    // Never summed: available + pending would read 213.50.
    expect(screen.queryByText(/213\.50/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(state.push).toHaveBeenCalledWith("/withdraw");
    fireEvent.click(screen.getByTestId("wallet-redeem-coupon"));
    expect(state.push).toHaveBeenCalledWith("/wallet/coupons");
  });

  it("hides Withdraw when the backend balance is zero", async () => {
    serve({ wallet: walletPayload(0) });
    mount();
    expect((await screen.findByTestId("activity-balance-available")).textContent).toBe("0.00 THB");
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });

  it("shows the MyCashback balance only for a linked account", async () => {
    serve({ myCashback: { availableTHB: 42, totalMyCashbackTHB: 42 } });
    mount();
    const row = await screen.findByTestId("wallet-metric-mycashback");
    expect(row.textContent).toContain("42.00");
  });
});

describe("Activity v2 — pending strip, tabs and rows", () => {
  it("filters to pending cashback from the strip", async () => {
    serve({});
    mount();
    const strip = await screen.findByRole("button", {
      name: "Show pending cashback, 88.00 THB",
    });
    expect(screen.getByText("Glow Theory")).toBeTruthy();
    fireEvent.click(strip);
    expect(screen.getByText("Orbit Airways")).toBeTruthy();
    expect(screen.queryByText("Glow Theory")).toBeNull();
    // Cashback tab: the withdrawal row is filtered out too.
    expect(screen.queryByTestId("activity-row-wd-w-paid")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Glow Theory")).toBeTruthy();
  });

  it("hides the pending strip when nothing is pending", async () => {
    serve({ history: fullHistory(0) });
    mount();
    await screen.findByTestId("activity-balance-available");
    expect(screen.queryByTestId("activity-pending-strip")).toBeNull();
  });

  it("names every real status on its chip and groups rows by day", async () => {
    serve({});
    mount();
    const list = await screen.findByTestId("activity-list");
    expect(within(list).getByText("Today")).toBeTruthy();
    expect(within(screen.getByTestId("activity-row-conv-771733281")).getByText("Pending")).toBeTruthy();
    expect(within(screen.getByTestId("activity-row-conv-799865501")).getByText("Confirmed")).toBeTruthy();
    expect(
      within(screen.getByTestId("activity-row-conv-769382022")).getByText("Pending review"),
    ).toBeTruthy();
    expect(within(screen.getByTestId("activity-row-wd-w-paid")).getByText("-1,000.00 THB")).toBeTruthy();
  });

  it("uses the legacy tab ids: Withdrawals shows only withdrawals", async () => {
    serve({});
    mount();
    await screen.findByText("Glow Theory");
    fireEvent.click(screen.getByRole("tab", { name: "Withdrawals" }));
    expect(screen.queryByText("Glow Theory")).toBeNull();
    expect(screen.getByTestId("activity-row-wd-w-paid")).toBeTruthy();
  });

  it("pages long histories with Show more", async () => {
    const conversions = Array.from({ length: 17 }, (_, index) => ({
      conversion_id: 500000 + index,
      conversion_status: "approved",
      currency: "THB",
      datetime_conversion: new Date(Date.now() - index * 60_000).toISOString(),
      offer_name_display: `Shop ${index + 1}`,
      payoutNew: 10,
    }));
    serve({ history: { ...fullHistory(0), allConversions: conversions, withdrawList: [] } });
    mount();
    expect(await screen.findByText("Shop 15")).toBeTruthy();
    expect(screen.queryByText("Shop 16")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Shop 17")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("offers Shop on an empty cashback history", async () => {
    serve({
      history: { ...fullHistory(0), allConversions: [], withdrawList: [] },
    });
    mount();
    expect(await screen.findByText("No cashback yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Browse shops" }));
    expect(state.dismissTo).toHaveBeenCalledWith("/shops");
    expect(state.push).not.toHaveBeenCalledWith("/shops");
  });

  it("shows a brand-new member (real API list-check with data: {}) the zero state, never a load error", async () => {
    // The API always sends `data: groupedByStatus`; for no conversions it is {}.
    serve({ history: { data: {}, allConversions: [], withdrawList: [] }, wallet: walletPayload(0) });
    mount();
    expect(await screen.findByText("No cashback yet")).toBeTruthy();
    expect(screen.queryByText("We couldn't load your activity")).toBeNull();
  });

  it("offers Withdraw on empty withdrawals only when the gate passes", async () => {
    serve({ history: { ...fullHistory(0), withdrawList: [] }, wallet: walletPayload(0) });
    mount();
    await screen.findByText("Glow Theory");
    fireEvent.click(screen.getByRole("tab", { name: "Withdrawals" }));
    expect(screen.getByText("No withdrawals yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });
});

describe("Activity v2 — detail sheet", () => {
  it("opens a truthful timeline with copyable IDs and help entries", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    serve({});
    mount();
    fireEvent.click(await screen.findByTestId("activity-row-conv-771733281"));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(state.haptic).toHaveBeenCalledWith("sheetOpen");
    expect(within(sheet).getByText("Purchase tracked")).toBeTruthy();
    expect(within(sheet).getByText("Waiting for approval")).toBeTruthy();
    // The step that has not happened is named, never claimed.
    expect(within(sheet).getByText("Cashback approval")).toBeTruthy();
    expect(within(sheet).queryByText("Cashback approved")).toBeNull();
    // Only the first step carries a date.
    expect(within(screen.getByTestId("activity-step-awaiting")).queryByText(/\d/)).toBeNull();

    const copied = within(sheet).getByTestId("activity-copied-layer");
    expect(copied.getAttribute("aria-hidden")).toBe("true");
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Copy Conversion ID" }));
    });
    expect(state.copy).toHaveBeenCalledWith("771733281");
    expect(state.haptic).toHaveBeenCalledWith("valueCopied");
    await waitFor(() =>
      expect(within(sheet).getByTestId("activity-copied-layer").getAttribute("aria-hidden")).not.toBe(
        "true",
      ),
    );
    // Screen readers hear the result: the control is renamed and it is announced.
    expect(within(sheet).getByRole("button", { name: "Copied" })).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "Copy Conversion ID" })).toBeNull();
    expect(announce).toHaveBeenCalledWith("Copied");

    fireEvent.click(within(sheet).getByTestId("activity-detail-missing-orders"));
    expect(state.push).toHaveBeenCalledWith("/missing-orders");
    expect(screen.queryByTestId("activity-detail-sheet")).toBeNull();
  });

  it("reads each timeline step as one element that says its state", async () => {
    serve({});
    mount();
    fireEvent.click(await screen.findByTestId("activity-row-conv-771733281"));
    await screen.findByTestId("activity-detail-sheet");
    const label = (id: string) => screen.getByTestId(`activity-step-${id}`).getAttribute("aria-label");
    // The first step keeps its date after the state.
    expect(label("tracked")).toMatch(/^Purchase tracked, Complete, \S/);
    expect(label("awaiting")).toBe("Waiting for approval, In progress");
    expect(label("approved")).toBe("Cashback approval, Not yet");
  });

  it("says so when a copy fails and never claims Copied", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    state.copy.mockImplementation(async () => false);
    serve({});
    mount();
    fireEvent.click(await screen.findByTestId("activity-row-conv-771733281"));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Copy Conversion ID" }));
    });
    const toast = await screen.findByText("Could not copy. Please try again.");
    // Shown inside the sheet's modal, so it is not hidden behind the sheet on a phone.
    expect(toast.closest('[aria-modal="true"]')).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "Copied" })).toBeNull();
    expect(within(sheet).getByTestId("activity-copied-layer").getAttribute("aria-hidden")).toBe("true");
    expect(state.haptic).not.toHaveBeenCalledWith("valueCopied");
    expect(announce).not.toHaveBeenCalledWith("Copied");
  });

  it("says why a failed order was not paid, in the row and the sheet, never the partner's note (#3052)", async () => {
    const reason =
      "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)";
    serve({
      history: {
        ...fullHistory(0),
        allConversions: [
          {
            conversion_id: 763322654,
            conversion_status: "rejected",
            affiliate_remarks: "Not match with advertiser report",
            currency: "THB",
            datetime_conversion: NOW_ISO,
            offer_name_display: "Shopee",
            payoutNew: 170.13,
          },
        ],
        withdrawList: [],
      },
    });
    mount();
    const listRow = await screen.findByTestId("activity-row-conv-763322654");
    // The row carries the short form so its time still fits beside it, and
    // screen readers hear the reason without opening the sheet.
    expect(within(listRow).getByText(/^The store did not confirm this order · \d/)).toBeTruthy();
    expect(listRow.getAttribute("aria-label")).toMatch(
      /^Shopee, Failed, The store did not confirm this order, \+170\.13 THB, \S/,
    );
    expect(screen.queryByText(/advertiser report/i)).toBeNull();

    fireEvent.click(listRow);
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(within(screen.getByTestId("activity-step-not-approved")).getByText(reason)).toBeTruthy();
    expect(within(sheet).queryByText(/advertiser report/i)).toBeNull();
    // What the member can do next stays on the sheet.
    expect(within(sheet).getByTestId("activity-detail-missing-orders")).toBeTruthy();
    expect(within(sheet).getByTestId("activity-detail-support")).toBeTruthy();
  });

  it("gives a minted reward a Reward added step, never Purchase tracked", async () => {
    serve({
      history: {
        ...fullHistory(0),
        allConversions: [
          {
            conversion_id: 555001,
            conversion_status: "approved",
            currency: "THB",
            datetime_conversion: NOW_ISO,
            offer_name: "reward_conversion_quest",
            quest_synthetic_reward: true,
            payoutNew: 1200,
          },
        ],
        withdrawList: [],
      },
    });
    mount();
    fireEvent.click(await screen.findByTestId("activity-row-conv-555001"));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(within(sheet).getByText("Reward added")).toBeTruthy();
    expect(within(sheet).queryByText("Purchase tracked")).toBeNull();
    expect(screen.getByTestId("activity-step-reward").getAttribute("aria-label")).toMatch(
      /^Reward added, Complete, \S/,
    );
  });

  // #3113: the bank sent a paid-out transfer back. The server refunded it in
  // full; the row says so and its sheet leads to the existing correction panel.
  const returnedTransfer = (overrides: Record<string, unknown> = {}) => ({
    _id: "w-ret",
    status: "returned",
    method: "bank_transfer",
    bank_name: "KBank",
    account_number: "1234567890",
    account_name: "Somchai Jaidee",
    amount_net: 480,
    currency: "THB",
    createdAt: NOW_ISO,
    payout_correction_fields: ["account_number"],
    ...overrides,
  });

  it("shows a returned transfer as Returned and its sheet opens the bank-details fix (#3113)", async () => {
    serve({
      history: { ...fullHistory(0), allConversions: [], withdrawList: [returnedTransfer()] },
    });
    mount();
    const listRow = await screen.findByTestId("activity-row-wd-w-ret");
    expect(within(listRow).getByText("Returned")).toBeTruthy();
    // Never a pending or paid chip for money that is back in the balance.
    expect(within(listRow).queryByText("Pending")).toBeNull();
    expect(within(listRow).queryByText("Confirmed")).toBeNull();
    // The correction panel is offered with the refund copy, not the hold's.
    const panel = screen.getByTestId("payout-detail-correction-panel");
    expect(
      within(panel).getByText(
        "Your bank sent back a withdrawal. The full amount, including the fee, is back in your balance. Update your bank details before you withdraw again.",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText(/Your cash stays reserved/)).toBeNull();

    fireEvent.click(listRow);
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(within(sheet).getByText("Paid out")).toBeTruthy();
    expect(
      within(screen.getByTestId("activity-step-returned")).getByText(
        "The full amount, including the fee, is back in your balance.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(sheet).getByTestId("activity-detail-update-bank"));
    expect(screen.queryByTestId("activity-detail-sheet")).toBeNull();
  });

  it("offers no bank-details fix for a returned transfer the member already fixed (#3113)", async () => {
    serve({
      history: {
        ...fullHistory(0),
        allConversions: [],
        withdrawList: [returnedTransfer({ return_fixed_at: NOW_ISO })],
      },
    });
    mount();
    fireEvent.click(await screen.findByTestId("activity-row-wd-w-ret"));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(within(sheet).getByText("Returned by your bank")).toBeTruthy();
    expect(within(sheet).queryByTestId("activity-detail-update-bank")).toBeNull();
    expect(screen.queryByTestId("payout-detail-correction-panel")).toBeNull();
  });

  it("hides the missing-orders entry when the route is off, keeps support", async () => {
    state.missingOrder = "hidden";
    serve({});
    mount();
    await screen.findByText("Orbit Airways");
    expect(screen.queryByTestId("activity-missing-orders")).toBeNull();
    fireEvent.click(screen.getByTestId("activity-row-conv-771733281"));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(within(sheet).queryByTestId("activity-detail-missing-orders")).toBeNull();
    fireEvent.click(within(sheet).getByTestId("activity-detail-support"));
    expect(state.openUrl).toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close", hidden: false }));
  });

  it("closes from the close button", async () => {
    serve({});
    mount();
    fireEvent.click(await screen.findByTestId("activity-row-wd-w-paid"));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(within(sheet).getByText("Paid out")).toBeTruthy();
    expect(screen.getByTestId("activity-step-paid").getAttribute("aria-label")).toMatch(
      /^Paid out, Complete, \S/,
    );
    expect(within(sheet).getByText("Somchai Jaidee")).toBeTruthy();
    fireEvent.click(within(sheet).getByTestId("activity-detail-close"));
    expect(screen.queryByTestId("activity-detail-sheet")).toBeNull();
  });
});

describe("/wallet route branch", () => {
  it("sends a guest asking for v2 /wallet?tab=promos to public /coupons, not to sign-in", () => {
    state.authed = false;
    state.params = { tab: "promos" };
    const v2 = mount(
      <CustomerShellContext.Provider value="v2">
        <WalletRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/coupons");
    v2.unmount();

    // Every other tab still signs the guest in first, and comes back to it.
    state.params = { tab: "messages" };
    const messages = mount(
      <CustomerShellContext.Provider value="v2">
        <WalletRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe(
      "/login?callbackUrl=%2Fwallet%3Ftab%3Dmessages",
    );
    messages.unmount();

    // Legacy is unchanged: the wallet has no Promos tab, so it is a sign-in.
    state.params = { tab: "promos" };
    mount(
      <CustomerShellContext.Provider value="legacy">
        <WalletRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe(
      "/login?callbackUrl=%2Fwallet",
    );
  });

  it("renders Activity v2 under the v2 shell and keeps legacy otherwise", async () => {
    serve({});
    const v2 = mount(
      <CustomerShellContext.Provider value="v2">
        <WalletRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("activity-v2-screen")).toBeTruthy();
    expect(screen.queryByTestId("legacy-wallet-screen")).toBeNull();
    v2.unmount();

    mount(
      <CustomerShellContext.Provider value="legacy">
        <WalletRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("legacy-wallet-screen")).toBeTruthy();
    expect(screen.queryByTestId("activity-v2-screen")).toBeNull();
  });
});

describe("Activity v2 — support chat entry on a withdrawal (S13)", () => {
  const WITHDRAWAL = "7a12a1b2c3d4e5f6a7b8c9d1";
  const history = () => {
    const base = fullHistory();
    return { ...base, withdrawList: [{ ...base.withdrawList[0], _id: WITHDRAWAL }] };
  };

  it("support chat on: the withdrawal's help card opens the thread with it attached, not LINE", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    state.supportChat = "live";
    serve({ history: history() });
    mount();
    fireEvent.click(await screen.findByTestId(`activity-row-wd-${WITHDRAWAL}`));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    const card = within(sheet).getByTestId("activity-detail-support-chat");
    expect(within(card).getByText("Need a hand?")).toBeTruthy();
    expect(within(sheet).queryByTestId("activity-detail-support")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Chat with us about this withdrawal" }));
    expect(state.push).toHaveBeenCalledWith(
      `/wallet/support?src=withdraw_detail&context=withdrawal:${WITHDRAWAL}`,
    );
    expect(screen.queryByTestId("activity-detail-sheet")).toBeNull();
    expect(state.openUrl).not.toHaveBeenCalled();
  });

  it("flag off or market slot hidden: the LINE help row stays, no chat card", async () => {
    for (const [flag, slot] of [
      ["0", "live"],
      ["1", "hidden"],
    ] as const) {
      vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", flag);
      state.supportChat = slot;
      serve({ history: history() });
      const view = mount();
      fireEvent.click(await screen.findByTestId(`activity-row-wd-${WITHDRAWAL}`));
      const sheet = await screen.findByTestId("activity-detail-sheet");
      expect(within(sheet).queryByTestId("activity-detail-support-chat")).toBeNull();
      expect(within(sheet).getByTestId("activity-detail-support")).toBeTruthy();
      view.unmount();
    }
  });

  it("a cashback row keeps its own help card even with support chat on", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    state.supportChat = "live";
    serve({ history: history() });
    mount();
    fireEvent.click(await screen.findByTestId("activity-row-conv-771733281"));
    const sheet = await screen.findByTestId("activity-detail-sheet");
    expect(within(sheet).queryByTestId("activity-detail-support-chat")).toBeNull();
    expect(within(sheet).getByTestId("activity-detail-support")).toBeTruthy();
  });
});
