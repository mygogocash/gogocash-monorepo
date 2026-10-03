import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #2998: what a member can see on a Solana dApp Store build. The withdraw and
 * Add Payout Method screens, the account-setup shortcut, the first-run payouts
 * card and the How-you-earn replay show no crypto payout rail there, and a
 * crypto-only market (VN, PH, LA) gets a plain "not in this version" state
 * instead of a form. Off those channels every surface is unchanged.
 *
 * The native expo-updates channel is mocked so each case can claim one.
 */
const h = vi.hoisted(() => ({
  channel: undefined as string | undefined,
  catalogCountry: "TH" as string | undefined,
  session: {
    _id: "customer-1",
    access_token: "private-backend-jwt",
    market: undefined as string | undefined,
  },
  trackWithdrawStarted: vi.fn(),
}));

vi.mock("@mobile/config/distributionChannel", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/distributionChannel")>();
  return { ...actual, readNativeUpdateChannel: () => h.channel };
});

vi.mock("@mobile/analytics/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/events")>();
  return { ...actual, trackWithdrawStarted: h.trackWithdrawStarted };
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-image", () => ({ Image: () => null }));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useLocalSearchParams: () => ({}) };
});

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: "backend",
      apiUrl: "https://api.example.com",
    }),
  };
});

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: vi.fn(),
    patch: vi.fn(),
    post: vi.fn(),
  }),
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => h.session }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => h.session,
}));

vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => h.catalogCountry,
}));

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({
    data: {
      fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 50,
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

import { legacyOnboardingCards } from "@mobile/onboarding/onboardingCards";
import { OnboardingScreen } from "@mobile/onboarding/OnboardingScreen";
import { CustomerAccountSetupScreen } from "@mobile/screens/CustomerAccountSetupScreen";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";
import { HowYouEarnSheet } from "@mobile/screens/v2/home/GuestWelcomeCards";

const DAPP_STORE = "production-dappstore";
const MINIPAY_ADDRESS = "0x… MiniPay wallet address";
const CRYPTO_TEXT = /crypto|USDT|USDC|cUSD|0x…/i;

function unavailable(market: string): string {
  return `Withdrawals for your country (${market}) aren't available in this version of GoGoCash.`;
}

function renderMoneyAction(mode: "methodCreate" | "withdraw") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode }),
    ),
  );
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

const bodyText = () => document.body.textContent ?? "";

beforeEach(() => {
  h.channel = undefined;
  h.catalogCountry = "TH";
  h.session.market = undefined;
  h.trackWithdrawStarted.mockClear();
  globalThis.localStorage.clear();
});

afterEach(() => {
  h.channel = undefined;
});

describe("Add Payout Method on a dApp Store build", () => {
  it.each([
    ["VN", "Vietnam"],
    ["PH", "Philippines"],
    ["LA", "Laos"],
  ])("given %s > then it shows the not-in-this-version state, with no tab and no form", async (market, name) => {
    h.channel = DAPP_STORE;
    h.session.market = market;
    renderMoneyAction("methodCreate");
    await flush();
    expect(screen.getByText(unavailable(name))).toBeTruthy();
    expect(screen.getByText("Withdrawals unavailable")).toBeTruthy();
    expect(screen.queryByText("Crypto")).toBeNull();
    expect(screen.queryByText("Crypto Wallet Address")).toBeNull();
    // The bank form must not stand in for a rail the market does not have.
    expect(screen.queryByText("Bank")).toBeNull();
    expect(screen.queryByText("PromptPay")).toBeNull();
    expect(bodyText()).not.toMatch(CRYPTO_TEXT);
  });

  it("given Thailand > then it offers Bank and PromptPay, and no Crypto tab", async () => {
    h.channel = DAPP_STORE;
    h.session.market = "TH";
    renderMoneyAction("methodCreate");
    await flush();
    expect(screen.getByText("Bank")).toBeTruthy();
    expect(screen.getByText("PromptPay")).toBeTruthy();
    expect(screen.queryByText("Crypto")).toBeNull();
    expect(bodyText()).not.toMatch(/Withdrawals unavailable/);
  });

  it("given VN off the dApp Store channels > then the Crypto tab and its form are unchanged", async () => {
    h.channel = "production";
    h.session.market = "VN";
    renderMoneyAction("methodCreate");
    await flush();
    expect(screen.getByText("Crypto")).toBeTruthy();
    expect(screen.getByText("Crypto Wallet Address")).toBeTruthy();
    expect(bodyText()).not.toMatch(/Withdrawals unavailable/);
  });
});

describe("Withdraw on a dApp Store build", () => {
  it("given Vietnam > then it shows the not-in-this-version state instead of the MiniPay address form", async () => {
    h.channel = "dappstore-devnet";
    h.session.market = "VN";
    renderMoneyAction("withdraw");
    await flush();
    expect(screen.getByText(unavailable("Vietnam"))).toBeTruthy();
    expect(screen.queryByPlaceholderText(MINIPAY_ADDRESS)).toBeNull();
    expect(screen.queryByPlaceholderText("0.00")).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(bodyText()).not.toMatch(CRYPTO_TEXT);
    // No form to start, so the D9 funnel must not open (withdraw_started).
    expect(h.trackWithdrawStarted).not.toHaveBeenCalled();
  });

  it("given Thailand > then the bank-transfer form is unchanged", async () => {
    h.channel = DAPP_STORE;
    h.session.market = "TH";
    renderMoneyAction("withdraw");
    await flush();
    expect(screen.getByPlaceholderText("0.00")).toBeTruthy();
    expect(screen.queryByPlaceholderText(MINIPAY_ADDRESS)).toBeNull();
    expect(bodyText()).not.toMatch(/Withdrawals unavailable/);
    expect(h.trackWithdrawStarted).toHaveBeenCalledTimes(1);
    expect(h.trackWithdrawStarted).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ entryPoint: "withdraw" }),
    );
  });

  it("given Vietnam off the dApp Store channels > then the manual stablecoin form is unchanged", async () => {
    h.channel = undefined;
    h.session.market = "VN";
    renderMoneyAction("withdraw");
    await flush();
    expect(screen.getByPlaceholderText(MINIPAY_ADDRESS)).toBeTruthy();
    expect(bodyText()).not.toMatch(/Withdrawals unavailable/);
  });
});

describe("account setup shortcut", () => {
  it("offers no Crypto Wallet shortcut on a dApp Store build", () => {
    h.channel = DAPP_STORE;
    render(createElement(CustomerAccountSetupScreen));
    expect(screen.getAllByText("Bank Account").length).toBeGreaterThan(0);
    expect(screen.queryByText("Crypto Wallet")).toBeNull();
  });

  it("keeps the Crypto Wallet shortcut everywhere else", () => {
    h.channel = "production";
    render(createElement(CustomerAccountSetupScreen));
    expect(screen.getAllByText("Crypto Wallet").length).toBeGreaterThan(0);
  });
});

describe("first-run payouts card", () => {
  it("given Thailand on a dApp Store build > then it names bank and PromptPay, and no crypto wallet", () => {
    const cards = legacyOnboardingCards("TH", { dappStore: true });
    const payouts = cards.find((card) => card.id === "payouts");
    expect(payouts?.body).toBe("Withdraw to a bank account or PromptPay.");
    expect(payouts?.rails).toEqual(["bank", "promptpay"]);

    render(<OnboardingScreen cards={cards} onFinish={vi.fn()} />);
    const card = screen.getByTestId("onboarding-card-payouts");
    expect(card.textContent).toContain("Withdraw to a bank account or PromptPay.");
    expect(card.textContent).toContain("Get paid your way");
    expect(screen.queryByTestId("onboarding-rail-crypto")).toBeNull();
    expect(screen.getByTestId("onboarding-rail-bank")).toBeTruthy();
    expect(screen.getByTestId("onboarding-rail-promptpay")).toBeTruthy();
    expect(bodyText()).not.toMatch(CRYPTO_TEXT);
  });

  it.each(["VN", "PH", "LA"])(
    "given %s on a dApp Store build > then the payouts card is left out",
    (market) => {
      const cards = legacyOnboardingCards(market, { dappStore: true });
      expect(cards.map((card) => card.id)).toEqual(["brands", "golink"]);
    },
  );

  it("is unchanged off the dApp Store channels", () => {
    const th = legacyOnboardingCards("TH", { dappStore: false });
    expect(th.find((card) => card.id === "payouts")?.body).toBe(
      "Withdraw to a bank account, PromptPay or a crypto wallet.",
    );
    expect(th.find((card) => card.id === "payouts")?.rails).toEqual([
      "bank",
      "promptpay",
      "crypto",
    ]);
    expect(
      legacyOnboardingCards("VN", { dappStore: false }).find((card) => card.id === "payouts")
        ?.body,
    ).toBe("Withdraw to a crypto wallet.");
  });
});

describe("How you earn replay", () => {
  it("given Thailand on a dApp Store build > then the rails line names no crypto wallet", async () => {
    h.channel = DAPP_STORE;
    h.catalogCountry = "TH";
    render(<HowYouEarnSheet onClose={vi.fn()} visible />);
    await flush();
    expect(screen.getByText("Withdraw to a bank account or PromptPay.")).toBeTruthy();
    expect(bodyText()).not.toMatch(CRYPTO_TEXT);
  });

  it("given Vietnam on a dApp Store build > then there is no rails line", async () => {
    h.channel = DAPP_STORE;
    h.catalogCountry = "VN";
    render(<HowYouEarnSheet onClose={vi.fn()} visible />);
    await flush();
    expect(screen.getByText("How you earn")).toBeTruthy();
    expect(bodyText()).not.toMatch(/Withdraw to/);
  });

  it("is unchanged off the dApp Store channels", async () => {
    h.channel = undefined;
    h.catalogCountry = "TH";
    render(<HowYouEarnSheet onClose={vi.fn()} visible />);
    await flush();
    expect(
      screen.getByText("Withdraw to a bank account, PromptPay or a crypto wallet."),
    ).toBeTruthy();
  });
});
