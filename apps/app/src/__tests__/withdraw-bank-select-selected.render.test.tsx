import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Founder call 2026-08-13: on the Withdraw page the bank bar must SHOW which account the
 * money is going to, not just which bank.
 *
 * It read "Kasikorn Bank" whether the member had one account there or three, so the last
 * screen before a payout could not answer "to which account?". The bar now carries the
 * bank plus the masked tail, and a green frame marks it as chosen — for a method the
 * member picked AND for the default one the screen auto-selects on load, which is the
 * case almost every member actually sees.
 */

// AccountPageShell's chrome reaches expo-localization; the native `expo` global is absent
// under happy-dom. Device locale is not under test — stub it at the seam.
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

const methodsMock = vi.hoisted(() => ({ current: [] as unknown[] }));

vi.mock("@mobile/withdraw/usePayoutMethods", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/withdraw/usePayoutMethods")>();
  return {
    ...actual,
    usePayoutMethods: () => ({
      methods: methodsMock.current,
      saveMethod: vi.fn(),
      findMethodById: (id: string) =>
        (methodsMock.current as { id: string }[]).find((m) => m.id === id) ??
        null,
      status: "ready" as const,
      error: null,
      retry: vi.fn(),
    }),
  };
});

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

type TestMethod = {
  id: string;
  type: "bank";
  bankName: string;
  accountNo: string;
  accountName: string;
  isDefault: boolean;
  maskedAccount?: string;
};

const KBANK: TestMethod = {
  accountName: "Somchai P.",
  accountNo: "1234567890",
  bankName: "Kasikorn Bank",
  id: "m-kbank",
  isDefault: true,
  type: "bank",
};

const SCB: TestMethod = {
  accountName: "Somchai P.",
  accountNo: "9876543210",
  bankName: "SCB Bank",
  id: "m-scb",
  isDefault: false,
  type: "bank",
};

function renderWithdraw(methods: TestMethod[]) {
  methodsMock.current = methods;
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

const bankBar = () => screen.getByTestId("withdraw-bank-select");

/**
 * react-native-web compiles each StyleSheet declaration to an atomic class, so the border
 * a bar is actually wearing is read off its class list rather than from a style object.
 * Two bars share this token only when they resolve to the same border colour.
 */
function borderColorClass(element: HTMLElement): string {
  const token = element.className
    .split(/\s+/)
    .find((name) => name.startsWith("r-borderColor-"));
  if (!token) {
    throw new Error(`no borderColor class on: ${element.className}`);
  }
  return token;
}

/** Border class of the bar with nothing chosen — the baseline "not green". */
function plainBorderClass(): string {
  const { unmount } = renderWithdraw([]);
  const plain = borderColorClass(bankBar());
  unmount();
  return plain;
}

describe("Withdraw bank bar — the chosen account is named", () => {
  it("auto-selected default > names the bank AND the masked account", () => {
    // The default is selected by an effect with no tap involved. This is what a member
    // with one saved method sees on every visit, so it is the case that matters most.
    renderWithdraw([KBANK, SCB]);

    expect(bankBar().textContent).toContain("Kasikorn Bank ****7890");
    expect(
      screen.getByRole("button", {
        name: "Select your bank: Kasikorn Bank ****7890",
      }),
    ).toBe(bankBar());
  });

  it("member picks a different account > the bar follows to that one", () => {
    renderWithdraw([KBANK, SCB]);
    fireEvent.click(bankBar());
    fireEvent.click(screen.getByRole("button", { name: "SCB Bank" }));

    expect(bankBar().textContent).toContain("SCB Bank ****3210");
    expect(bankBar().textContent).not.toContain("Kasikorn Bank");
    expect(
      screen.getByRole("button", {
        name: "Select your bank: SCB Bank ****3210",
      }),
    ).toBe(bankBar());
  });

  it("the full account number never reaches the bar", () => {
    // The point of the mask. Pinned separately because a fallback that rendered the raw
    // `accountNo` would still satisfy the "contains ****7890" assertion above.
    renderWithdraw([KBANK, SCB]);

    expect(bankBar().textContent).not.toContain("1234567890");
  });

  it("no method saved at all > the placeholder, not a masked nothing", () => {
    renderWithdraw([]);

    expect(bankBar().textContent).toContain("Select your bank");
    expect(bankBar().textContent).not.toContain("****");
  });
});

describe("Withdraw bank bar — the green frame tracks the selection", () => {
  it("auto-selected default > wears a different border from the empty bar", () => {
    const plain = plainBorderClass();
    renderWithdraw([KBANK, SCB]);

    expect(borderColorClass(bankBar())).not.toBe(plain);
  });

  it("member-picked > wears the same green as the auto-selected one", () => {
    // One selected look, not two. A member tapping their non-default account should not
    // get a different treatment from the member who never tapped anything.
    renderWithdraw([KBANK, SCB]);
    const autoSelected = borderColorClass(bankBar());
    fireEvent.click(bankBar());
    fireEvent.click(screen.getByRole("button", { name: "SCB Bank" }));

    expect(borderColorClass(bankBar())).toBe(autoSelected);
  });

  it("no DEFAULT among saved methods > stays plain", () => {
    // `isDefault: false` everywhere leaves selectedMethodId empty by design — the member
    // must choose. A green frame there would claim a destination nobody picked.
    const plain = plainBorderClass();
    renderWithdraw([{ ...KBANK, isDefault: false }, SCB]);

    expect(bankBar().textContent).toContain("Select your bank");
    expect(borderColorClass(bankBar())).toBe(plain);
  });
});

/*
 * Founder call 2026-08-13: the summary's "You will receive" row opens at 0.00 THB rather
 * than a dash.
 *
 * The dash it replaces was not a "we don't know yet" state — `localFeePreview` is computed
 * on the device from the entered amount, with no server round trip, so it is null only
 * when there is no usable amount to compute from. 0.00 is therefore the true answer, not a
 * placeholder standing in for one.
 */
describe("Withdraw summary — 'You will receive' before a valid amount", () => {
  const receiveRow = () =>
    screen.getByText("You will receive").parentElement?.textContent ?? "";

  it("empty form > reads 0.00 THB, not a dash", () => {
    renderWithdraw([KBANK]);

    expect(receiveRow()).toContain("0.00 THB");
    expect(receiveRow()).not.toContain("\u2014");
  });

  it("amount below the minimum > also 0.00 THB, since that is what you would receive", () => {
    // The other state the dash covered. The amount problem is reported separately, so the
    // row does not have to carry "unusable" as well as "how much".
    renderWithdraw([KBANK]);
    fireEvent.change(screen.getAllByPlaceholderText("0.00")[0], {
      target: { value: "1" },
    });

    expect(receiveRow()).toContain("0.00 THB");
    expect(receiveRow()).not.toContain("\u2014");
  });

  it("valid amount > still shows the real figure, not a zero", () => {
    // Guards the change from being implemented as a hardcoded 0.00.
    renderWithdraw([KBANK]);
    fireEvent.change(screen.getAllByPlaceholderText("0.00")[0], {
      target: { value: "500" },
    });

    expect(receiveRow()).toContain("480.00 THB");
  });
});

describe("Withdraw actions — Back to Wallet removed", () => {
  it("only the Withdraw button remains at the foot of the form", () => {
    renderWithdraw([KBANK]);

    expect(screen.queryByRole("link", { name: "Back to Wallet" })).toBeNull();
    expect(screen.queryByText("Back to Wallet")).toBeNull();
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
  });

  it("the back row is still there, so the page is not a dead end", () => {
    // Removing the only other exit is safe precisely because the frame supplies one.
    renderWithdraw([KBANK]);

    expect(screen.getByRole("button", { name: "Back: Withdraw" })).toBeTruthy();
  });
});

/*
 * Founder call 2026-08-13: the GoGoCash amount row is always in the summary.
 *
 * It only appeared once a valid amount was typed, so the summary changed shape as you
 * filled the form — a row materialising above the fee, pushing the total down. Holding it
 * at 0.00 THB keeps the block a fixed list you read top to bottom.
 */
describe("Withdraw summary — the GoGoCash amount row is always listed", () => {
  const amountRow = () =>
    screen.getByText("GoGoCash amount").parentElement?.textContent ?? "";

  it("empty form > the row is present, reading 0.00 THB", () => {
    renderWithdraw([KBANK]);

    expect(amountRow()).toContain("0.00 THB");
  });

  it("typing > the row tracks the field above it", () => {
    renderWithdraw([KBANK]);
    fireEvent.change(screen.getAllByPlaceholderText("0.00")[0], {
      target: { value: "100" },
    });

    expect(amountRow()).toContain("100.00 THB");
  });

  it("half-typed junk > falls back to 0.00 rather than NaN", () => {
    // parseWithdrawAmount returns NaN for anything non-numeric, and `NaN THB` is what an
    // unguarded formatter would render straight into the summary.
    renderWithdraw([KBANK]);
    fireEvent.change(screen.getAllByPlaceholderText("0.00")[0], {
      target: { value: "1.2.3" },
    });

    expect(amountRow()).toContain("0.00 THB");
    expect(amountRow()).not.toContain("NaN");
  });

  it("the summary keeps its row count as the form is filled", () => {
    // The actual complaint: the block should not grow a row mid-flow.
    renderWithdraw([KBANK]);
    const before = screen.getAllByText(/THB$/).length;
    fireEvent.change(screen.getAllByPlaceholderText("0.00")[0], {
      target: { value: "100" },
    });

    expect(screen.getAllByText(/THB$/).length).toBe(before);
  });
});
