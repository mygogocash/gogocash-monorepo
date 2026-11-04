import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The withdraw mode now renders inside AccountPageShell, whose chrome reaches
// expo-localization (the native `expo` global is absent under happy-dom). Device locale is
// not under test — stub it at the seam (same pattern as customer-wallet.render.test.tsx).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@mobile/account/customerAccountResource")
    >();
  return {
    ...actual,
    useCustomerAccountResource: () => ({
      data: {
        fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
        netAmount: 3180.24,
        netAmountTHB: 3180.24,
        totalPayoutTHB: 0,
        totalPayoutUSD: 0,
      },
      endpoint: "/withdraw/check",
      error: null,
      retry: vi.fn(),
      source: "backend" as const,
      status: "ready" as const,
    }),
  };
});

import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import { haptics } from "@mobile/lib/haptics";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";
import {
  CustomerMoneyActionScreen,
  evaluateWithdraw,
  formatThb,
  formatWithdrawAmountText,
  parseWithdrawAmount,
  resolveWithdrawAvailableBalance,
  shouldStackWithdrawMyCashbackToggle,
} from "@mobile/screens/CustomerMoneyActionScreen";
import { scannableAnalyticsPayload } from "../test-support/analyticsPayloadScan";

// Bug-hunt fixes for CustomerMoneyActionScreen:
//  #2 — withdrawal amount was parsed with raw parseFloat ("1,500.00" -> 1, "500abc" -> 500).
//  #1 — Confirm action had no guard after a successful submit -> a second tap deducted again.

// Wave B (B3) per-screen UX adoption for the withdraw/money-action form. This file keeps the
// existing pure-logic + source-guard tests above, and ADDS: (a) a render mount proving the
// withdraw form still mounts after being wrapped in KeyboardAwareScreen (react-native ->
// react-native-web, happy-dom), and (b) source-signal assertions for the applied Wave A
// foundations — KeyboardAwareScreen around the amount form and haptics fired on the existing
// evaluateWithdraw decision branches (success on ok:true, error on an invalid attempt).
// Skeleton/RefreshControl are intentionally NOT adopted: this is a form/action surface, not a
// data list. The screen has no Animated timelines and no icon-only sub-44px button (the back
// control is a full-width >=44px text action), so reduce-motion + hitSlop have no target here.
const moneyActionSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerMoneyActionScreen.tsx",
  ),
  "utf8",
);

function renderWithdrawScreen() {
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

// #3106: every figure on the withdraw screen is cut to 2 decimals, never
// rounded. The balance gate (`evaluateWithdraw`) is unchanged.
describe("withdraw screen money figures (#3106)", () => {
  it("formatThb > cuts balances, fees and limits, never rounding", () => {
    expect(formatThb(24.958)).toBe("24.95");
    expect(formatThb(0.1 + 0.2)).toBe("0.30");
    expect(formatThb(97.87000000000012)).toBe("97.87");
    expect(formatThb(1234.999)).toBe("1,234.99");
  });

  it("formatWithdrawAmountText > cuts the amount in the withdrawal copy", () => {
    expect(formatWithdrawAmountText(10.559)).toBe("10.55");
    expect(formatWithdrawAmountText(0.1 + 0.2)).toBe("0.30");
    expect(formatWithdrawAmountText(500)).toBe("500.00");
  });
});

describe("parseWithdrawAmount", () => {
  it("parses a plain decimal", () => {
    expect(parseWithdrawAmount("500.00")).toBe(500);
  });

  it("strips thousands separators instead of truncating at the comma", () => {
    expect(parseWithdrawAmount("1,500.00")).toBe(1500);
  });

  it("rejects trailing junk rather than silently truncating", () => {
    expect(Number.isNaN(parseWithdrawAmount("500abc"))).toBe(true);
  });

  it("rejects empty / non-numeric input", () => {
    expect(Number.isNaN(parseWithdrawAmount(""))).toBe(true);
    expect(Number.isNaN(parseWithdrawAmount("abc"))).toBe(true);
  });

  it("accepts integers and small decimals", () => {
    expect(parseWithdrawAmount("12")).toBe(12);
    expect(parseWithdrawAmount("12.5")).toBe(12.5);
  });
});

describe("resolveWithdrawAvailableBalance", () => {
  it("backend mode > given wallet query netAmountTHB > then returns that balance (not a hardcoded seed)", () => {
    expect(
      resolveWithdrawAvailableBalance("backend", {
        netAmount: 1250.5,
        netAmountTHB: 1250.5,
        totalPayoutTHB: 0,
        totalPayoutUSD: 0,
      }),
    ).toBe(1250.5);
  });

  it("backend mode > given wallet query not ready > then returns null instead of a fake zero", () => {
    expect(resolveWithdrawAvailableBalance("backend", null)).toBeNull();
  });

  it("fixtures mode > given no local deduction > then returns fixture net amount", () => {
    expect(resolveWithdrawAvailableBalance("fixtures", null, 0, 3180.24)).toBe(
      3180.24,
    );
  });

  it("fixtures mode > given local deduction after submit > then subtracts from fixture only", () => {
    expect(
      resolveWithdrawAvailableBalance("fixtures", null, 500, 3180.24),
    ).toBe(2680.24);
  });
});

describe("shouldStackWithdrawMyCashbackToggle (#1207)", () => {
  it("stacks the label and switch on a 320px phone so Thai copy keeps the full row width", () => {
    expect(shouldStackWithdrawMyCashbackToggle(320)).toBe(true);
    expect(shouldStackWithdrawMyCashbackToggle(359)).toBe(true);
  });

  it("keeps the aligned row layout at the 360px breakpoint and above", () => {
    expect(shouldStackWithdrawMyCashbackToggle(360)).toBe(false);
    expect(shouldStackWithdrawMyCashbackToggle(390)).toBe(false);
  });
});

describe("evaluateWithdraw", () => {
  it("approves a valid amount within balance with a selected method", () => {
    expect(evaluateWithdraw("500.00", 3180.24, true, false)).toEqual({
      ok: true,
      amount: 500,
    });
  });

  it("rejects an amount over the available balance", () => {
    const d = evaluateWithdraw("5000", 3180.24, true, false);
    expect(d.ok).toBe(false);
  });

  it("rejects a comma-formatted amount that exceeds balance (no parse truncation bypass)", () => {
    // "5,000.00" must NOT parse to 5 and slip past the balance check.
    const d = evaluateWithdraw("5,000.00", 3180.24, true, false);
    expect(d.ok).toBe(false);
  });

  it("rejects when no payout method is selected", () => {
    expect(evaluateWithdraw("100", 3180.24, false, false).ok).toBe(false);
  });

  it("blocks a second submission once already submitted (no double-deduct)", () => {
    expect(evaluateWithdraw("500.00", 3180.24, true, true)).toEqual({
      ok: false,
      error: null,
    });
  });

  it("rejects an amount below the minimum withdrawal (web parity: 300 THB floor)", () => {
    // Assert the specific min-floor error so the test fails if the `amount < min` branch is
    // removed (a bare `ok:false` could pass via another guard and false-green). The error is a
    // parameterized template ({min} placeholder) so tc() can reverse-resolve it to Thai; the screen
    // interpolates the amount AFTER translation.
    expect(evaluateWithdraw("100", 3180.24, true, false, 300)).toEqual({
      ok: false,
      error: "Minimum withdrawal is {min} THB.",
    });
  });

  it("approves an amount at the minimum withdrawal", () => {
    expect(evaluateWithdraw("300", 3180.24, true, false, 300)).toEqual({
      ok: true,
      amount: 300,
    });
  });

  it("approves the displayed full THB balance when raw balance contains fractional satang", () => {
    // #3106: 88.386 is displayed cut, as 88.38, and that is the full balance.
    expect(evaluateWithdraw("88.38", 88.386, true, false, 50)).toEqual({
      ok: true,
      amount: 88.38,
    });
  });

  it("rejects the rounded-up satang of a balance with fractional satang (#3106)", () => {
    expect(evaluateWithdraw("88.39", 88.386, true, false, 50)).toEqual({
      ok: false,
      error: "Insufficient available balance.",
    });
    expect(evaluateWithdraw("10.56", 10.555, true, false, 0)).toEqual({
      ok: false,
      error: "Insufficient available balance.",
    });
    expect(evaluateWithdraw("10.55", 10.555, true, false, 0)).toEqual({
      ok: true,
      amount: 10.55,
    });
  });

  it("still rejects a withdrawal one satang above the available THB balance", () => {
    expect(evaluateWithdraw("88.40", 88.39, true, false, 50)).toEqual({
      ok: false,
      error: "Insufficient available balance.",
    });
  });

  it("preserves sub-cent precision for non-THB token withdrawals", () => {
    expect(evaluateWithdraw("1.000001", 1, true, false, 0.01, "USDC")).toEqual({
      ok: false,
      error: "Insufficient available balance.",
    });
  });

  it("rejects a THB request with unsupported fractional-satang precision", () => {
    expect(evaluateWithdraw("88.394", 88.39, true, false, 50)).toEqual({
      ok: false,
      error: "Please enter a valid withdrawal amount.",
    });
  });

  it("refuses silently when the balance is unknown (null) — NEVER a false insufficient verdict", () => {
    // P0 (2026-07-30): an unusable /withdraw/check payload used to collapse to a fake ฿0, so
    // evaluateWithdraw told funded members "Insufficient available balance." A null balance means
    // "not resolved yet" (the form is gated by blockWithdrawForm) and must decline WITHOUT the
    // insufficient copy — no error banner, no withdraw_form_error telemetry.
    expect(evaluateWithdraw("100", null, true, false, 50)).toEqual({
      ok: false,
      error: null,
    });
    // Even for a large amount, unknown balance must not surface "insufficient".
    expect(evaluateWithdraw("999999", null, true, false)).toEqual({
      ok: false,
      error: null,
    });
  });

  it("still reports a real insufficient balance when the balance IS known and too low", () => {
    // The null guard must not mask a genuine over-withdrawal on a resolved wallet.
    expect(evaluateWithdraw("100", 50, true, false)).toEqual({
      ok: false,
      error: "Insufficient available balance.",
    });
  });
});

describe("withdraw confirm button is guarded after success (source)", () => {
  it("disables the Confirm & Dispatch action once a withdrawal has succeeded", () => {
    expect(moneyActionSource).toContain(
      "disabled={!!successMsg || withdrawing}",
    );
  });
});

describe("withdraw success refreshes shared wallet cache (source)", () => {
  it("invalidates wallet queries after a successful backend bank transfer", () => {
    expect(moneyActionSource).toContain("invalidateCustomerWalletQueries");
  });

  it("does not keep a parallel balance useState seeded at 3180.24", () => {
    expect(moneyActionSource).not.toContain("useState(3180.24)");
    expect(moneyActionSource).toContain("resolveWithdrawAvailableBalance");
    expect(moneyActionSource).not.toMatch(/setBalance\(\s*walletResource/);
  });

  it("backend withdraw success does not locally decrement balance (wallet query is source of truth)", () => {
    expect(moneyActionSource).not.toContain(
      "setBalance((current) => Math.max(0, current - decision.amount))",
    );
  });
});

describe("CustomerMoneyActionScreen (render)", () => {
  it("mounts the withdraw form without throwing", () => {
    expect(() => renderWithdrawScreen()).not.toThrow();
    // The web-parity "Withdraw" CTA proves the withdraw surface rendered.
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
  });

  it("renders the withdrawal amount field so the keyboard-avoidance wrapper has a target", () => {
    renderWithdrawScreen();
    expect(screen.getAllByPlaceholderText("0.00").length).toBeGreaterThan(0);
  });

  it("interpolates the minimum-withdrawal amount into the error AFTER translation (no bare {min})", () => {
    // tc() is a passthrough in the render harness, so the localized template still carries {min};
    // the screen must substitute the real floor so the banner never shows the raw placeholder.
    renderWithdrawScreen();
    const amountInput = screen.getAllByPlaceholderText("0.00")[0];
    // Below the 50 THB floor. 100 used to be under it, back when the fallback
    // minimum was a wrong 300.
    fireEvent.change(amountInput, { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    expect(
      screen.getByText(/Minimum withdrawal is 50\.00 THB\./),
    ).toBeTruthy();
    expect(screen.queryByText(/\{min\}/)).toBeNull();
  });
});

describe("CustomerMoneyActionScreen withdraw haptics (haptic language, 2026-10-24)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function attempt(amount: string) {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    renderWithdrawScreen();
    fireEvent.change(screen.getAllByPlaceholderText("0.00")[0], { target: { value: amount } });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    return moment;
  }

  it("below the minimum > refused with the Warning feel, once, and nothing is sent", () => {
    const moment = attempt("25");

    expect(screen.getByText(/Minimum withdrawal is 50\.00 THB\./)).toBeTruthy();
    expect(moment.mock.calls).toEqual([["attention"]]);
  });

  it("over the balance > the inline message says it, silently (only the minimum is refused out loud)", () => {
    const moment = attempt("999999");

    expect(screen.getByText(/Insufficient available balance/)).toBeTruthy();
    expect(moment).not.toHaveBeenCalled();
  });

  it("a valid withdrawal > the commit knock on the tap, then the reward when it is confirmed", async () => {
    const moment = attempt("100");

    await waitFor(() => {
      expect(moment.mock.calls).toEqual([["commit"], ["success"]]);
    });
  });
});

describe("CustomerMoneyActionScreen D9 withdraw analytics", () => {
  const capture = vi.fn();

  beforeEach(async () => {
    capture.mockReset();
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capture(event, props);
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.unstubAllGlobals();
  });

  it("mount > emits withdraw_started with balance_band (no raw amount)", async () => {
    renderWithdrawScreen();
    await waitFor(() => {
      expect(
        capture.mock.calls.some((call) => call[0] === "withdraw_started"),
      ).toBe(true);
    });
    const started = capture.mock.calls.find(
      (call) => call[0] === "withdraw_started",
    );
    expect(started?.[1]).toMatchObject({
      balance_band: expect.any(String),
      entry_point: "withdraw",
    });
    expect(started?.[1]).not.toHaveProperty("balance");
    // #1847 — same random-id lottery as the brand-detail guard: "3180" is a
    // four-digit run that a base36 session or journey id can contain by chance.
    expect(scannableAnalyticsPayload(started?.[1])).not.toContain("3180");
  });

  it("min-amount reject > withdraw_form_error + withdraw_blocked, no account PII", async () => {
    renderWithdrawScreen();
    await waitFor(() => {
      expect(
        capture.mock.calls.some((call) => call[0] === "withdraw_started"),
      ).toBe(true);
    });
    capture.mockClear();

    const amountInput = screen.getAllByPlaceholderText("0.00")[0];
    // Below the 50 THB floor, so the min-amount reject actually fires.
    fireEvent.change(amountInput, { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() => {
      expect(
        capture.mock.calls.some((call) => call[0] === "withdraw_form_error"),
      ).toBe(true);
      expect(
        capture.mock.calls.some((call) => call[0] === "withdraw_blocked"),
      ).toBe(true);
    });

    const formError = capture.mock.calls.find(
      (call) => call[0] === "withdraw_form_error",
    );
    const blocked = capture.mock.calls.find(
      (call) => call[0] === "withdraw_blocked",
    );
    expect(formError?.[1]).toMatchObject({
      field_name: "amount",
      error_type: "min_amount",
    });
    expect(blocked?.[1]).toMatchObject({
      block_reason: "min_amount",
      // 25 THB now sits below the 50 floor; it used to take 100 to be
      // rejected, which banded differently.
      amount_band: "0-100",
    });
    expect(formError?.[1]).not.toHaveProperty("amount");
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/account/i);
  });
});

describe("CustomerMoneyActionScreen — Wave B foundations adopted (source signals)", () => {
  it("wraps the amount form in KeyboardAwareScreen so the numeric keyboard never covers the field", () => {
    expect(moneyActionSource).toContain(
      'from "@mobile/components/KeyboardAwareScreen"',
    );
    expect(moneyActionSource).toContain("<KeyboardAwareScreen");
  });

  it("plays its moments through the policy table: rewardLanded on a confirmed withdrawal, saveFailed on a refused one; only the minimum is refused out loud", () => {
    // evaluateWithdraw runs on the device before any request, so an invalid
    // amount, an insufficient balance or a missing method is silent (haptic
    // language, 2026-10-22); an amount under the minimum is `refused`
    // (2026-10-24). The submit's catch, after the server answered, still buzzes.
    expect(moneyActionSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(moneyActionSource).not.toContain('from "@mobile/lib/haptics"');
    expect(moneyActionSource).toContain('playHaptic("rewardLanded")');
    expect(moneyActionSource).toContain('playHaptic("saveFailed")');
    const rejectedAttempt = moneyActionSource.match(/if \(!decision\.ok\) \{[\s\S]*?withdrawFormAttemptRef\.current \+= 1;/)?.[0];
    expect(rejectedAttempt).toBeTruthy();
    expect(rejectedAttempt?.match(/playHaptic\(/g)).toHaveLength(1);
    expect(rejectedAttempt).toMatch(/if \(decision\.error === WITHDRAW_BELOW_MINIMUM_MESSAGE\) \{\s*playHaptic\("refused"\);\s*\}/);
  });

  it("a saved payout method answers back with saveLanded, as its failure always did", () => {
    expect(moneyActionSource).toMatch(/setErrors\(\[\]\);[\s\S]{0,200}playHaptic\("saveLanded"\);\s*setPpCode\(""\);/);
  });

  it("formats the available balance with thousands separators (web parity: 3,180.24 not 3180.24)", () => {
    // Web money display is comma-grouped via formatCashDisplay; the withdraw hero must
    // group too — guard against a regression back to a bare balance.toFixed(2).
    expect(moneyActionSource).toContain('toLocaleString("en-US"');
    expect(moneyActionSource).toContain("minimumFractionDigits: 2");
  });

  it("backend mode > submits bank transfer through createWithdrawApi (not local-only deduction)", () => {
    expect(moneyActionSource).toContain('from "@mobile/withdraw/api"');
    expect(moneyActionSource).toContain("createWithdrawApi");
    expect(moneyActionSource).toContain("submitBankTransfer");
    expect(moneyActionSource).toContain('resourceId: "wallet"');
  });
});
