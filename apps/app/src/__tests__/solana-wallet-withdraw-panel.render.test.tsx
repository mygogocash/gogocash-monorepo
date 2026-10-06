import { createElement } from "react";
import { Linking } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clipboard = vi.hoisted(() => ({ copyToClipboard: vi.fn() }));
const auth = vi.hoisted(() => ({
  session: {
    _id: "64b000000000000000000001",
    access_token: "private-backend-jwt",
  } as Record<string, string> | null,
}));
const observability = vi.hoisted(() => ({ captureHandledException: vi.fn() }));

vi.mock("@mobile/lib/clipboard", () => clipboard);
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => auth.session,
}));
vi.mock("@mobile/observability/client", () => observability);

import { ApiError } from "@mobile/api/client";
import {
  SolanaWalletWithdrawPanel,
  SolanaWalletWithdrawView,
  type SolanaWithdrawActions,
} from "@mobile/screens/customerMoneyAction/SolanaWalletWithdrawPanel";
import {
  MobileWalletError,
  type MobileWalletConnection,
  type MobileWalletPlatformClient,
} from "@mobile/solana/mobileWallet.types";
import {
  SolanaWithdrawResponseError,
  type SolanaChallenge,
  type SolanaWithdrawalStatus,
  type SolanaWithdrawApi,
  type SolanaWithdrawConfig,
} from "@mobile/withdraw/solana/solanaWithdrawApi";
import {
  solanaWithdrawCopy,
  solanaWithdrawErrorCopy,
} from "@mobile/withdraw/solana/solanaWithdrawCopy";
import type {
  SolanaWithdrawErrorKind,
  SolanaWithdrawRecovery,
  SolanaWithdrawState,
} from "@mobile/withdraw/solana/solanaWithdrawMachine";
import { withdrawCommandStorageKey } from "@mobile/withdraw/withdrawCommandStorage";

/*
 * #2997 "Done when": a render test for each state of the Solana withdraw
 * panel, plus the wired flow against a fake MWA client and API.
 */

const ADDRESS = "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4";
const CHALLENGE_ID = "bc01b9050c0f77c14430cea2";
const WITHDRAWAL_ID = "cddbbad6db231771bc0060be";
const OTHER_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
const SIGNATURE =
  "5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru";
const EXPLORER = `https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`;

const CONFIG: SolanaWithdrawConfig = {
  enabled: true,
  unavailable_reason: null,
  cluster: "devnet",
  program_id: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
  usdc_mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  siws_domain: "app-staging.gogocash.co",
  siws_uri: "https://app-staging.gogocash.co",
  ledger_currency: "THB",
  min_payout_atomic: "1000000",
  max_payout_atomic: "5000000",
  active_withdrawal_id: null,
};

const connection: MobileWalletConnection = {
  address: ADDRESS,
  addressBase64: "q83vEjRWeJA=",
  walletLabel: "Phantom",
  authToken: "token-a",
  authorizedChain: "solana:devnet",
  walletUriBase: "https://phantom.app/ul/v1",
};

const challenge: SolanaChallenge = {
  challenge_id: CHALLENGE_ID,
  withdrawal_id: WITHDRAWAL_ID,
  payout_id: "c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021",
  cluster: "devnet",
  program_id: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
  usdc_mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  recipient: ADDRESS,
  recipient_token_account: "8ozizdVK9uxjW7HSYXVyquw3Yn2BfNLkPTPLByfieR62",
  ata_sponsored: true,
  quote: {
    ledger_currency: "THB",
    requested_minor: "10000",
    fee_minor: "1000",
    net_minor: "9000",
    value_minor: "9000",
    deducted_minor: "10000",
    remainder_minor: "0",
    dust_policy: "member_keeps_remainder",
    payout_amount_atomic: "2673002",
    fx: {
      source: "exchangerate-api.com/v4/latest/USD",
      raw: "33.67",
      thb_per_usd_e8: "3367000000",
      spread_bps: 0,
      as_of: "2026-10-02T00:00:01.000Z",
    },
  },
  message: "bWVzc2FnZQ==",
  ttl_seconds: 300,
  issued_at: "2026-10-02T06:20:00.000Z",
  expiration_time: "2026-10-02T06:25:00.000Z",
};

function status(
  overrides: Partial<SolanaWithdrawalStatus> = {},
): SolanaWithdrawalStatus {
  return {
    withdrawal_id: WITHDRAWAL_ID,
    status: "pending",
    claim_state: "submitted",
    display_state: "processing",
    cluster: "devnet",
    recipient: ADDRESS,
    payout_amount_atomic: "2673002",
    ledger_currency: "THB",
    deducted_minor: "10000",
    fee_minor: "1000",
    receipt_address: null,
    signature: null,
    explorer_url: null,
    created_at: "2026-10-02T06:21:10.000Z",
    finalized_at: null,
    next_poll_ms: 3000,
    ...overrides,
  };
}

const PAID = status({
  status: "paid",
  claim_state: "finalized",
  display_state: "paid",
  signature: SIGNATURE,
  receipt_address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  explorer_url: EXPLORER,
  next_poll_ms: null,
});

const submission = {
  idempotencyKey: `solana-${CHALLENGE_ID}`,
  withdrawalId: WITHDRAWAL_ID,
  body: {
    challenge_id: CHALLENGE_ID,
    address: ADDRESS,
    signed_message: "",
    signature: SIGNATURE,
  },
  notFoundUntilMs: 360_000,
};

function actions(): SolanaWithdrawActions {
  return {
    connect: vi.fn(),
    confirm: vi.fn(),
    continueInWallet: vi.fn(),
    retry: vi.fn(),
    reset: vi.fn(),
  };
}

function renderView(
  state: SolanaWithdrawState,
  options: {
    nowMs?: number;
    config?: SolanaWithdrawConfig;
    acceptingNew?: boolean;
  } = {},
) {
  const handlers = actions();
  render(
    createElement(SolanaWalletWithdrawView, {
      actions: handlers,
      config: options.config ?? CONFIG,
      nowMs: options.nowMs ?? 0,
      state,
      ...(options.acceptingNew === undefined
        ? {}
        : { acceptingNew: options.acceptingNew }),
    }),
  );
  return handlers;
}

function errorState(
  error: SolanaWithdrawErrorKind,
  recovery: SolanaWithdrawRecovery,
  extra: Partial<Extract<SolanaWithdrawState, { step: "error" }>> = {},
): SolanaWithdrawState {
  return {
    step: "error",
    seq: 1,
    error,
    recovery,
    connection,
    submission: null,
    minPayoutAtomic: null,
    maxPayoutAtomic: null,
    retryAtMs: null,
    ...extra,
  };
}

describe("SolanaWalletWithdrawView: one render per state", () => {
  beforeEach(() => {
    clipboard.copyToClipboard.mockReset();
    clipboard.copyToClipboard.mockResolvedValue(true);
  });

  it("connect: CTA, different wallet, bounds and the devnet badge", () => {
    const handlers = renderView({ step: "connect", seq: 0 });
    expect(screen.getByTestId("solana-withdraw-step-connect")).toBeTruthy();
    expect(screen.getByText(solanaWithdrawCopy.connectTitle)).toBeTruthy();
    expect(screen.getByTestId("solana-withdraw-bounds").textContent).toBe(
      "Between 1.00 and 5.00 USDC per withdrawal",
    );
    expect(screen.getByTestId("solana-withdraw-devnet-badge")).toBeTruthy();
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    expect(handlers.connect).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByTestId("solana-withdraw-different-wallet"));
    expect(handlers.connect).toHaveBeenCalledWith(true);
  });

  it("hides the devnet badge on mainnet", () => {
    renderView(
      { step: "connect", seq: 0 },
      { config: { ...CONFIG, cluster: "mainnet" } },
    );
    expect(screen.queryByTestId("solana-withdraw-devnet-badge")).toBeNull();
  });

  it.each([
    [{ step: "connecting", seq: 1, useDifferentWallet: false }, solanaWithdrawCopy.connecting],
    [{ step: "quoting", seq: 1, connection }, solanaWithdrawCopy.quoting],
    [
      {
        step: "signing",
        seq: 1,
        connection,
        challenge,
        challengeReceivedAtMs: 0,
        mode: "two_session",
      },
      solanaWithdrawCopy.signing,
    ],
    [
      { step: "submitting", seq: 1, connection, submission, attempt: 1 },
      solanaWithdrawCopy.submitting,
    ],
    [{ step: "recovering", seq: 1, connection, submission }, solanaWithdrawCopy.recovering],
    [{ step: "locating", seq: 1 }, solanaWithdrawCopy.locating],
  ] as [SolanaWithdrawState, string][])("%#: busy state %o", (state, label) => {
    renderView(state);
    expect(screen.getByTestId(`solana-withdraw-step-${state.step}`)).toBeTruthy();
    expect(screen.getByText(label)).toBeTruthy();
  });

  it("confirm: full address, wallet label, USDC amount, fee, rate, countdown, devnet badge", () => {
    const handlers = renderView(
      {
        step: "confirm",
        seq: 3,
        connection,
        challenge,
        receivedAtMs: 0,
        deadlineMs: 290_000,
      },
      { nowMs: 10_000 },
    );
    expect(screen.getByTestId("solana-withdraw-address").textContent).toContain(
      ADDRESS,
    );
    expect(
      screen.getByTestId("solana-withdraw-wallet-label").textContent,
    ).toContain("Phantom");
    expect(screen.getByTestId("solana-withdraw-receive").textContent).toContain(
      "2.673002 USDC",
    );
    expect(screen.getByTestId("solana-withdraw-fee").textContent).toContain(
      "10.00 THB",
    );
    expect(
      screen.getByTestId("solana-withdraw-deducted").textContent,
    ).toContain("100.00 THB");
    expect(screen.getByTestId("solana-withdraw-rate").textContent).toContain(
      "1 USDC = 33.67 THB",
    );
    expect(screen.getByTestId("solana-withdraw-countdown").textContent).toBe(
      "Quote expires in 280s",
    );
    expect(screen.getByTestId("solana-withdraw-devnet-badge")).toBeTruthy();
    fireEvent.click(screen.getByTestId("solana-withdraw-confirm"));
    expect(handlers.confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("solana-withdraw-cancel"));
    expect(handlers.reset).toHaveBeenCalledTimes(1);
  });

  it("confirm: an unnamed wallet falls back to 'Solana wallet'", () => {
    renderView({
      step: "confirm",
      seq: 3,
      connection: { ...connection, walletLabel: null },
      challenge,
      receivedAtMs: 0,
      deadlineMs: 290_000,
    });
    expect(
      screen.getByTestId("solana-withdraw-wallet-label").textContent,
    ).toContain("Solana wallet");
  });

  it("tap_again: one more tap continues in the wallet (§10.4)", () => {
    const handlers = renderView({ step: "tap_again", seq: 4, connection });
    expect(screen.getByText(solanaWithdrawCopy.tapAgainBody)).toBeTruthy();
    fireEvent.click(screen.getByTestId("solana-withdraw-continue"));
    expect(handlers.continueInWallet).toHaveBeenCalledTimes(1);
  });

  const pending = (
    overrides: Partial<Extract<SolanaWithdrawState, { step: "pending" }>> = {},
  ): SolanaWithdrawState => ({
    step: "pending",
    seq: 6,
    withdrawalId: WITHDRAWAL_ID,
    status: status(),
    pollAttempt: 0,
    nextDelayMs: 3000,
    pendingSinceMs: 0,
    stillProcessing: false,
    resumed: false,
    notFoundUntilMs: null,
    submission: null,
    ...overrides,
  });

  it("pending: processing with the USDC amount", () => {
    renderView(pending());
    expect(screen.getByText(solanaWithdrawCopy.pendingTitle)).toBeTruthy();
    expect(
      screen.getByText("We're sending 2.673002 USDC to your wallet."),
    ).toBeTruthy();
    expect(screen.queryByTestId("solana-withdraw-still-processing")).toBeNull();
    expect(screen.queryByTestId("solana-withdraw-resumed")).toBeNull();
  });

  it("pending: 'still processing' after 10 minutes", () => {
    renderView(pending({ stillProcessing: true }));
    expect(
      screen.getByTestId("solana-withdraw-still-processing").textContent,
    ).toBe(solanaWithdrawCopy.stillProcessing);
  });

  it("pending: a jumped-to active claim says so", () => {
    renderView(pending({ resumed: true, status: null }));
    expect(screen.getByTestId("solana-withdraw-resumed").textContent).toBe(
      solanaWithdrawCopy.pendingResumed,
    );
  });

  it("paid: amount, View on Solana Explorer and copy transaction ID", async () => {
    const open = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    const handlers = renderView({ step: "paid", seq: 7, status: PAID });
    expect(
      screen.getByTestId("solana-withdraw-paid-amount").textContent,
    ).toBe("2.673002 USDC is in your wallet.");
    fireEvent.click(screen.getByTestId("solana-withdraw-explorer"));
    expect(open).toHaveBeenCalledWith(EXPLORER);
    fireEvent.click(screen.getByTestId("solana-withdraw-copy-tx"));
    expect(clipboard.copyToClipboard).toHaveBeenCalledWith(SIGNATURE);
    await waitFor(() =>
      expect(screen.getByText(solanaWithdrawCopy.copied)).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId("solana-withdraw-done"));
    expect(handlers.reset).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it("paid by a foreign transaction: no copy button, receipt link only", () => {
    renderView({
      step: "paid",
      seq: 7,
      status: {
        ...PAID,
        signature: null,
        explorer_url:
          "https://explorer.solana.com/address/9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin?cluster=devnet",
      },
    });
    expect(screen.getByTestId("solana-withdraw-explorer")).toBeTruthy();
    expect(screen.queryByTestId("solana-withdraw-copy-tx")).toBeNull();
  });

  it("released: balance returned", () => {
    renderView({
      step: "released",
      seq: 7,
      status: status({
        status: "rejected",
        claim_state: "released",
        display_state: "cancelled",
        next_poll_ms: null,
      }),
    });
    expect(screen.getByText(solanaWithdrawCopy.releasedTitle)).toBeTruthy();
    expect(screen.getByText(solanaWithdrawCopy.releasedBody)).toBeTruthy();
  });

  const ERRORS: [SolanaWithdrawErrorKind, SolanaWithdrawRecovery, string | null][] = [
    ["no_wallet", "connect", solanaWithdrawCopy.tryAgain],
    ["declined", "connect", solanaWithdrawCopy.tryAgain],
    ["not_signed", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["timeout", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["identity_unverified", "connect", solanaWithdrawCopy.tryAgain],
    ["wallet_not_supported", "connect", solanaWithdrawCopy.tryAgain],
    ["cancelled", "connect", solanaWithdrawCopy.tryAgain],
    ["address_changed", "connect", solanaWithdrawCopy.connectAgain],
    ["reconnect", "connect", solanaWithdrawCopy.connectAgain],
    ["wallet_error", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["expired", "new_challenge", solanaWithdrawCopy.newQuote],
    ["quote_changed", "new_challenge", solanaWithdrawCopy.newQuote],
    ["recipient_invalid", "different_wallet", solanaWithdrawCopy.differentWallet],
    ["recipient_in_use", "different_wallet", solanaWithdrawCopy.differentWallet],
    ["paused", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["unavailable", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["insufficient_balance", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["below_minimum", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["above_maximum", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["amount_invalid", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["fee_exceeds_amount", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["quote_unavailable", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["daily_limit", "none", null],
    ["wallet_frozen", "none", null],
    ["rate_limited", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["terms_required", "none", null],
    ["session_expired", "none", null],
    ["play_integrity", "retry_submit", solanaWithdrawCopy.retry],
    ["network", "new_challenge", solanaWithdrawCopy.tryAgain],
    ["network_uncertain", "retry_submit", solanaWithdrawCopy.retry],
    ["generic", "none", null],
  ];

  it.each(ERRORS)("error %s: copy and the %s action", (error, recovery, cta) => {
    const handlers = renderView(errorState(error, recovery));
    expect(
      screen.getByTestId(`solana-withdraw-error-${error}`).textContent,
    ).toBe(solanaWithdrawErrorCopy[error]);
    const retry = screen.queryByTestId("solana-withdraw-retry");
    if (cta === null) {
      expect(retry).toBeNull();
      return;
    }
    expect(retry?.textContent).toBe(cta);
    fireEvent.click(retry as HTMLElement);
    expect(handlers.retry).toHaveBeenCalledTimes(1);
  });

  it("below minimum never claims the USDC bound caused it (FeeRate THB minimum, §6.4)", () => {
    renderView(
      errorState("below_minimum", "new_challenge", {
        minPayoutAtomic: "1000000",
        maxPayoutAtomic: "5000000",
      }),
    );
    expect(
      screen.getByTestId("solana-withdraw-error-below_minimum").textContent,
    ).toBe(solanaWithdrawErrorCopy.below_minimum);
    // The USDC range is shown beside it, not named as the cause.
    expect(screen.getByTestId("solana-withdraw-bounds").textContent).toBe(
      "Between 1.00 and 5.00 USDC per withdrawal",
    );
  });

  it("fee_exceeds_amount says the amount must cover the fee", () => {
    renderView(errorState("fee_exceeds_amount", "new_challenge"));
    expect(
      screen.getByTestId("solana-withdraw-error-fee_exceeds_amount").textContent,
    ).toBe(
      "This amount doesn't cover the withdrawal fee. Enter a larger amount.",
    );
  });

  it("holds Retry, with a countdown, until the §7.2 delay has passed", () => {
    const handlers = renderView(
      errorState("paused", "new_challenge", { retryAtMs: 30_000 }),
      { nowMs: 1_500 },
    );
    const retry = screen.getByTestId("solana-withdraw-retry");
    expect(retry.textContent).toBe("Try again in 29s");
    fireEvent.click(retry);
    expect(handlers.retry).not.toHaveBeenCalled();
  });

  it("Retry is live again once the delay has passed", () => {
    const handlers = renderView(
      errorState("rate_limited", "new_challenge", { retryAtMs: 30_000 }),
      { nowMs: 30_000 },
    );
    const retry = screen.getByTestId("solana-withdraw-retry");
    expect(retry.textContent).toBe(solanaWithdrawCopy.tryAgain);
    fireEvent.click(retry);
    expect(handlers.retry).toHaveBeenCalledTimes(1);
  });

  it("while config does not offer the rail, connect shows why and offers no wallet", () => {
    renderView(
      { step: "connect", seq: 0 },
      {
        acceptingNew: false,
        config: { ...CONFIG, enabled: false, unavailable_reason: "paused" },
      },
    );
    expect(screen.getByTestId("solana-withdraw-unavailable").textContent).toBe(
      solanaWithdrawErrorCopy.paused,
    );
    expect(screen.queryByTestId("solana-withdraw-connect")).toBeNull();
    expect(screen.queryByTestId("solana-withdraw-different-wallet")).toBeNull();
  });

  it.each(["new_challenge", "connect", "different_wallet"] as const)(
    "while config does not offer the rail, a %s retry is hidden",
    (recovery) => {
      renderView(errorState("paused", recovery), { acceptingNew: false });
      expect(screen.queryByTestId("solana-withdraw-retry")).toBeNull();
      expect(screen.getByTestId("solana-withdraw-cancel").textContent).toBe(
        solanaWithdrawCopy.done,
      );
    },
  );

  it("while config does not offer the rail, the same-key retry stays (§7.4 replay)", () => {
    renderView(
      errorState("network_uncertain", "retry_submit", { submission }),
      { acceptingNew: false },
    );
    expect(screen.getByTestId("solana-withdraw-retry").textContent).toBe(
      solanaWithdrawCopy.retry,
    );
  });

  it("above maximum names the bound from the refusal", () => {
    renderView(
      errorState("above_maximum", "new_challenge", {
        maxPayoutAtomic: "5000000",
      }),
    );
    expect(
      screen.getByTestId("solana-withdraw-error-above_maximum").textContent,
    ).toBe("The maximum is 5.00 USDC. Enter a smaller amount.");
  });
});

function fakeWallet(
  overrides: Partial<MobileWalletPlatformClient> = {},
): MobileWalletPlatformClient {
  return {
    supportsMobileWallet: true,
    isAvailable: () => true,
    connect: vi.fn(async () => connection),
    signConsent: vi.fn(async () => ({
      address: ADDRESS,
      signedMessage: "",
      signature: SIGNATURE,
      connection: { ...connection, authToken: "token-b" },
    })),
    requiresSingleSession: () => false,
    signConsentSingleSession: vi.fn(),
    ...overrides,
  };
}

function fakeApi(overrides: Partial<SolanaWithdrawApi> = {}): SolanaWithdrawApi {
  return {
    getConfig: vi.fn(async () => CONFIG),
    createChallenge: vi.fn(async () => challenge),
    submitWithdrawal: vi.fn(async () => ({ ...PAID, reused: false })),
    getWithdrawal: vi.fn(async () => PAID),
    ...overrides,
  };
}

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    store,
    getItem: vi.fn(async (key: string) => store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
}

function renderPanel(
  api: SolanaWithdrawApi,
  wallet: MobileWalletPlatformClient,
  options: {
    amount?: string;
    config?: SolanaWithdrawConfig;
    storage?: ReturnType<typeof memoryStorage>;
    report?: (code: string | null) => void;
    acceptingNew?: boolean;
    onActiveChange?: (active: boolean) => void;
    onRefresh?: (target: "balance" | "config") => void;
  } = {},
) {
  let clock = 1_000;
  const rendered = render(
    createElement(SolanaWalletWithdrawPanel, {
      amount: options.amount ?? "100",
      config: options.config ?? CONFIG,
      deps: {
        api,
        wallet,
        now: () => clock,
        report: options.report ?? vi.fn(),
        commandStorage: options.storage ?? memoryStorage(),
      },
      ...(options.acceptingNew === undefined
        ? {}
        : { acceptingNew: options.acceptingNew }),
      ...(options.onActiveChange
        ? { onActiveChange: options.onActiveChange }
        : {}),
      ...(options.onRefresh ? { onRefresh: options.onRefresh } : {}),
    }),
  );
  return { advance: (ms: number) => (clock += ms), unmount: rendered.unmount };
}

describe("SolanaWalletWithdrawPanel: the wired flow", () => {
  beforeEach(() => {
    auth.session = {
      _id: "64b000000000000000000001",
      access_token: "private-backend-jwt",
    };
    observability.captureHandledException.mockReset();
  });

  it("connect -> confirm -> sign -> submit -> paid, with the exact contract calls", async () => {
    const api = fakeApi();
    const wallet = fakeWallet();
    const storage = memoryStorage();
    renderPanel(api, wallet, { amount: "1,000.5", storage });

    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    await screen.findByTestId("solana-withdraw-step-confirm");
    expect(wallet.connect).toHaveBeenCalledWith(
      {
        userId: "64b000000000000000000001",
        cluster: "devnet",
        siwsUri: "https://app-staging.gogocash.co",
      },
      { useDifferentWallet: false },
    );
    expect(api.createChallenge).toHaveBeenCalledWith({
      amount: "1000.5",
      currency: "THB",
      recipient: ADDRESS,
    });

    fireEvent.click(screen.getByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-step-paid");
    expect(wallet.signConsent).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "64b000000000000000000001" }),
      { connection, message: challenge.message },
    );
    expect(api.submitWithdrawal).toHaveBeenCalledWith(
      {
        challenge_id: CHALLENGE_ID,
        address: ADDRESS,
        signed_message: "",
        signature: SIGNATURE,
      },
      `solana-${CHALLENGE_ID}`,
    );
    // The durable key was written before the send and cleared after it.
    expect(storage.setItem).toHaveBeenCalledWith(
      withdrawCommandStorageKey,
      expect.stringContaining(`solana-${CHALLENGE_ID}`),
    );
    expect(storage.store.size).toBe(0);
    // The address never reaches storage, not even inside the command.
    for (const [, value] of storage.setItem.mock.calls) {
      expect(value).not.toContain(ADDRESS);
    }
  });

  it("network uncertain -> Retry looks up, then re-submits with the SAME key and body", async () => {
    const submitWithdrawal = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError("Network request failed", 0, "NETWORK_ERROR"),
      )
      .mockResolvedValueOnce({ ...PAID, reused: true });
    const getWithdrawal = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError("not found", 404, "SOLANA_WITHDRAWAL_NOT_FOUND"),
      );
    const api = fakeApi({ submitWithdrawal, getWithdrawal });
    const storage = memoryStorage();
    renderPanel(api, fakeWallet(), { storage });

    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-error-network_uncertain");
    // The key survives the uncertain outcome.
    expect(storage.store.get(withdrawCommandStorageKey)).toContain(
      `solana-${CHALLENGE_ID}`,
    );

    fireEvent.click(screen.getByTestId("solana-withdraw-retry"));
    await screen.findByTestId("solana-withdraw-step-paid");
    expect(getWithdrawal).toHaveBeenCalledWith(WITHDRAWAL_ID);
    expect(submitWithdrawal).toHaveBeenCalledTimes(2);
    expect(submitWithdrawal.mock.calls[1]).toEqual(submitWithdrawal.mock.calls[0]);
    expect(storage.store.size).toBe(0);
  });

  it("claim already active -> jumps to it and polls that withdrawal", async () => {
    const api = fakeApi({
      createChallenge: vi.fn(async () => {
        throw new ApiError("active", 409, "SOLANA_ACTIVE_CLAIM", undefined, undefined, {
          details: { active_withdrawal_id: OTHER_ID },
        });
      }),
      getWithdrawal: vi.fn(async () => status({ withdrawal_id: OTHER_ID })),
    });
    renderPanel(api, fakeWallet());
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    expect(
      (await screen.findByTestId("solana-withdraw-resumed")).textContent,
    ).toBe(solanaWithdrawCopy.pendingResumed);
  });

  it("an active withdrawal in GET config opens straight on pending", async () => {
    const api = fakeApi();
    renderPanel(api, fakeWallet(), {
      config: { ...CONFIG, active_withdrawal_id: OTHER_ID },
    });
    await screen.findByTestId("solana-withdraw-step-pending");
    expect(screen.getByTestId("solana-withdraw-resumed")).toBeTruthy();
  });

  it("a declined signature returns to an error whose retry asks for a new challenge", async () => {
    const wallet = fakeWallet({
      signConsent: vi.fn(async () => {
        throw new MobileWalletError("not_signed", "not_signed", false, -3);
      }),
    });
    const api = fakeApi();
    renderPanel(api, wallet);
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-error-not_signed");
    expect(api.submitWithdrawal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("solana-withdraw-retry"));
    await waitFor(() => expect(api.createChallenge).toHaveBeenCalledTimes(2));
  });

  it("the single-session fallback signs with the challenge it requested itself", async () => {
    const other = { ...challenge, challenge_id: OTHER_ID };
    const wallet = fakeWallet({
      signConsent: vi.fn(async () => {
        throw new MobileWalletError(
          "single_session_required",
          "tap_again",
          false,
          -1,
        );
      }),
      signConsentSingleSession: vi.fn(async (_context, input) => {
        const fresh = await input.requestChallenge(
          ADDRESS,
          new AbortController().signal,
        );
        return {
          challenge: fresh,
          signature: {
            address: ADDRESS,
            signedMessage: "",
            signature: SIGNATURE,
            connection,
          },
        };
      }) as MobileWalletPlatformClient["signConsentSingleSession"],
    });
    const api = fakeApi({
      createChallenge: vi
        .fn()
        .mockResolvedValueOnce(challenge)
        .mockResolvedValueOnce(other),
    });
    renderPanel(api, wallet);
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-continue"));
    await screen.findByTestId("solana-withdraw-step-paid");
    expect(api.submitWithdrawal).toHaveBeenCalledWith(
      expect.objectContaining({ challenge_id: OTHER_ID }),
      `solana-${OTHER_ID}`,
    );
  });

  it("an amount outside the §6.4 grammar never reaches the API", async () => {
    const api = fakeApi();
    renderPanel(api, fakeWallet(), { amount: "12.345" });
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    await screen.findByTestId("solana-withdraw-error-amount_invalid");
    expect(api.createChallenge).not.toHaveBeenCalled();
  });

  it("reports a bug-class refusal by code only", async () => {
    const report = vi.fn();
    const api = fakeApi({
      submitWithdrawal: vi.fn(async () => {
        throw new ApiError("bad", 400, "SOLANA_SIGNED_MESSAGE_MISMATCH");
      }),
    });
    renderPanel(api, fakeWallet(), { report });
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-step-error");
    expect(report).toHaveBeenCalledWith("SOLANA_SIGNED_MESSAGE_MISMATCH");
    expect(JSON.stringify(report.mock.calls)).not.toContain(ADDRESS);
  });

  it("editing the amount on confirm abandons the quote", async () => {
    const api = fakeApi();
    const wallet = fakeWallet();
    const deps = {
      api,
      wallet,
      now: () => 1_000,
      report: vi.fn(),
      commandStorage: memoryStorage(),
    };
    const view = (amount: string) =>
      createElement(SolanaWalletWithdrawPanel, { amount, config: CONFIG, deps });
    const { rerender } = render(view("100"));
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    await screen.findByTestId("solana-withdraw-step-confirm");
    rerender(view("200"));
    await screen.findByTestId("solana-withdraw-error-quote_changed");
    fireEvent.click(screen.getByTestId("solana-withdraw-retry"));
    await waitFor(() =>
      expect(api.createChallenge).toHaveBeenLastCalledWith({
        amount: "200",
        currency: "THB",
        recipient: ADDRESS,
      }),
    );
  });

  it("the confirm countdown expires the quote", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeApi();
      const { advance } = renderPanel(api, fakeWallet());
      fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
      await screen.findByTestId("solana-withdraw-step-confirm");
      advance(290_000);
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      await screen.findByTestId("solana-withdraw-error-expired");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes balance, history and config once a submit reserves the balance", async () => {
    const onRefresh = vi.fn();
    const api = fakeApi({
      submitWithdrawal: vi.fn(async () => ({ ...status(), reused: false })),
    });
    renderPanel(api, fakeWallet(), { onRefresh });
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-step-pending");
    expect(onRefresh).toHaveBeenCalledWith("balance");
  });

  it("refreshes again on the final outcome", async () => {
    const onRefresh = vi.fn();
    renderPanel(fakeApi(), fakeWallet(), { onRefresh });
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-step-paid");
    expect(onRefresh).toHaveBeenCalledWith("balance");
  });

  it("a 2xx submit the parser refuses is uncertain: key kept, bug reported, Retry looks it up", async () => {
    const report = vi.fn();
    const submitWithdrawal = vi
      .fn()
      .mockRejectedValueOnce(new SolanaWithdrawResponseError("withdrawals"));
    const getWithdrawal = vi.fn(async () => PAID);
    const api = fakeApi({ submitWithdrawal, getWithdrawal });
    const storage = memoryStorage();
    renderPanel(api, fakeWallet(), { storage, report });

    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-error-network_uncertain");
    expect(report).toHaveBeenCalledWith("INVALID_RESPONSE");
    expect(storage.store.get(withdrawCommandStorageKey)).toContain(
      `solana-${CHALLENGE_ID}`,
    );

    fireEvent.click(screen.getByTestId("solana-withdraw-retry"));
    await screen.findByTestId("solana-withdraw-step-paid");
    expect(getWithdrawal).toHaveBeenCalledWith(WITHDRAWAL_ID);
    expect(submitWithdrawal).toHaveBeenCalledTimes(1);
    expect(storage.store.size).toBe(0);
  });

  it("Cancel after an uncertain submit drops the stored key, which no retry could use", async () => {
    const api = fakeApi({
      submitWithdrawal: vi.fn(async () => {
        throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
      }),
    });
    const storage = memoryStorage();
    renderPanel(api, fakeWallet(), { storage });
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-error-network_uncertain");
    expect(storage.store.size).toBe(1);

    fireEvent.click(screen.getByTestId("solana-withdraw-cancel"));
    await screen.findByTestId("solana-withdraw-step-connect");
    await waitFor(() => expect(storage.store.size).toBe(0));
  });

  it("leaving the screen after an uncertain submit drops the stored key too", async () => {
    const api = fakeApi({
      submitWithdrawal: vi.fn(async () => {
        throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
      }),
    });
    const storage = memoryStorage();
    const { unmount } = renderPanel(api, fakeWallet(), { storage });
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-confirm"));
    await screen.findByTestId("solana-withdraw-error-network_uncertain");
    expect(storage.store.size).toBe(1);

    unmount();
    await waitFor(() => expect(storage.store.size).toBe(0));
  });

  it("a wallet already known to need one session goes straight to one more tap (§10.4)", async () => {
    const other = { ...challenge, challenge_id: OTHER_ID };
    const createChallenge = vi.fn(async () => other);
    const wallet = fakeWallet({
      requiresSingleSession: () => true,
      signConsentSingleSession: vi.fn(async (_context, input) => {
        const fresh = await input.requestChallenge(
          ADDRESS,
          new AbortController().signal,
        );
        return {
          challenge: fresh,
          signature: {
            address: ADDRESS,
            signedMessage: "",
            signature: SIGNATURE,
            connection,
          },
        };
      }) as MobileWalletPlatformClient["signConsentSingleSession"],
    });
    const api = fakeApi({ createChallenge });
    renderPanel(api, wallet);

    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    await screen.findByTestId("solana-withdraw-step-tap_again");
    // No challenge outside the session and no in-app quote to compare.
    expect(createChallenge).not.toHaveBeenCalled();
    expect(screen.queryByTestId("solana-withdraw-step-confirm")).toBeNull();

    fireEvent.click(screen.getByTestId("solana-withdraw-continue"));
    await screen.findByTestId("solana-withdraw-step-paid");
    expect(createChallenge).toHaveBeenCalledTimes(1);
    expect(api.submitWithdrawal).toHaveBeenCalledWith(
      expect.objectContaining({ challenge_id: OTHER_ID }),
      `solana-${OTHER_ID}`,
    );
  });

  it("a paused rail holds Retry for 30 s and re-reads config before quoting again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onRefresh = vi.fn();
      const createChallenge = vi
        .fn()
        .mockRejectedValueOnce(
          new ApiError("paused", 503, "SOLANA_RAIL_UNAVAILABLE", undefined, undefined, {
            details: { unavailable_reason: "paused" },
          }),
        )
        .mockResolvedValueOnce(challenge);
      const api = fakeApi({ createChallenge });
      const { advance } = renderPanel(api, fakeWallet(), { onRefresh });

      fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
      await screen.findByTestId("solana-withdraw-error-paused");
      await waitFor(() => expect(onRefresh).toHaveBeenCalledWith("config"));
      const retry = screen.getByTestId("solana-withdraw-retry");
      expect(retry.textContent).toBe("Try again in 30s");
      fireEvent.click(retry);
      expect(createChallenge).toHaveBeenCalledTimes(1);

      advance(30_000);
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      await waitFor(() =>
        expect(screen.getByTestId("solana-withdraw-retry").textContent).toBe(
          solanaWithdrawCopy.tryAgain,
        ),
      );
      onRefresh.mockClear();
      fireEvent.click(screen.getByTestId("solana-withdraw-retry"));
      expect(onRefresh).toHaveBeenCalledWith("config");
      await screen.findByTestId("solana-withdraw-step-confirm");
      expect(createChallenge).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports itself active past the first step, and inactive after Done and on unmount", async () => {
    const onActiveChange = vi.fn();
    const { unmount } = renderPanel(fakeApi(), fakeWallet(), { onActiveChange });
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    await screen.findByTestId("solana-withdraw-step-confirm");
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByTestId("solana-withdraw-confirm"));
    fireEvent.click(await screen.findByTestId("solana-withdraw-done"));
    await screen.findByTestId("solana-withdraw-step-connect");
    expect(onActiveChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    await screen.findByTestId("solana-withdraw-step-confirm");
    unmount();
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("while the rail is paused, an active withdrawal from GET config is followed read-only", async () => {
    const onRefresh = vi.fn();
    const wallet = fakeWallet();
    renderPanel(fakeApi(), wallet, {
      acceptingNew: false,
      onRefresh,
      config: {
        ...CONFIG,
        enabled: false,
        unavailable_reason: "paused",
        active_withdrawal_id: OTHER_ID,
      },
    });
    await screen.findByTestId("solana-withdraw-step-pending");
    expect(screen.getByTestId("solana-withdraw-resumed")).toBeTruthy();
    expect(onRefresh).toHaveBeenCalledWith("balance");
    expect(wallet.connect).not.toHaveBeenCalled();
  });
});
