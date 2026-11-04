import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Withdraw, design B (owner approved 2026-10-14, canvas "ถอนเงิน" WdrR3*):
 * fill (amount, quick amounts, the account as a normal dropdown above the
 * coupon code, the summary) → check sheet → request sent with its 3 steps.
 * MyCashback has no switch: an included amount simply shows in the summary.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { WithdrawGuide, type WithdrawGuideProps } from "@mobile/screens/guide/withdraw/WithdrawGuide";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";
import type { PayoutMethod } from "@mobile/withdraw/payoutMethodModel";

const KBANK: PayoutMethod = {
  accountName: "ทดสอบ | Test",
  accountNo: "1234567890",
  bankName: "Kasikorn Bank",
  id: "m-kbank",
  isDefault: true,
  type: "bank",
};
const PROMPTPAY: PayoutMethod = {
  accountName: "ทดสอบ | Test",
  accountNo: "0812344321",
  bankName: "PromptPay (Phone)",
  id: "m-pp",
  isDefault: false,
  type: "promptpay",
};

function props(overrides: Partial<WithdrawGuideProps> = {}): WithdrawGuideProps {
  return {
    amount: "500.00",
    amountProblem: null,
    available: 3180.24,
    baseFee: 20,
    coupon: { applied: null, applying: false, discount: 0, error: null, input: "", onApply: vi.fn(), onChange: vi.fn(), onRemove: vi.fn() },
    errors: [],
    fee: 20,
    hasMyCashback: false,
    mcbFloor: 50,
    methods: [KBANK, PROMPTPAY],
    minimum: 50,
    myCashback: 0,
    onAddMethod: vi.fn(),
    onBack: vi.fn(),
    onBackToWallet: vi.fn(),
    onChangeAmount: vi.fn(),
    onConfirm: vi.fn(),
    onHistory: vi.fn(),
    onManageMethods: vi.fn(),
    onNext: vi.fn(() => true),
    onSelectMethod: vi.fn(),
    processingDays: "3-5",
    receipt: null,
    receive: 480,
    selectedMethodId: KBANK.id,
    withdrawing: false,
    ...overrides,
  };
}

function renderGuide(overrides: Partial<WithdrawGuideProps> = {}) {
  const value = props(overrides);
  const view = render(createElement(WithdrawGuide, value));
  return { value, view };
}

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

describe("Withdraw · design B · fill", () => {
  it("fill > given the page > shows back, the title, the rules button and no bottom bar", () => {
    const { value } = renderGuide();
    expect(screen.getByTestId("withdraw-guide-screen")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Withdraw" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(value.onBack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Withdrawal rules" })).toBeTruthy();
  });

  it("fill > given an amount > shows it in the box with what can be withdrawn under it", () => {
    const { value } = renderGuide();
    const box = screen.getByLabelText("Amount") as HTMLInputElement;
    expect(box.value).toBe("500.00");
    fireEvent.change(box, { target: { value: "750" } });
    expect(value.onChangeAmount).toHaveBeenCalledWith("750");
    expect(screen.getByText("Withdrawable ฿3,180.24")).toBeTruthy();
  });

  it("fill > given the quick amounts > writes the picked one, and All writes the whole balance", () => {
    const { value } = renderGuide({ amount: "" });
    fireEvent.click(screen.getByRole("button", { name: "฿1,000" }));
    expect(value.onChangeAmount).toHaveBeenLastCalledWith("1000.00");
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(value.onChangeAmount).toHaveBeenLastCalledWith("3180.24");
  });

  it("fill > given 500.00 in the box > marks the ฿500 quick amount as picked", () => {
    renderGuide();
    expect(screen.getByRole("button", { name: "฿500" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "฿100" }).getAttribute("aria-selected")).toBe("false");
  });

  it("fill > given the picked quick amount on its mint fill > its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderGuide();
    const picked = within(screen.getByRole("button", { name: "฿500" })).getByText("฿500");
    expect(channels(getComputedStyle(picked).color)).toBe(rgb("#00AA80"));
  });

  it("fill > given an amount above the balance > says so under the box", () => {
    renderGuide({ amountProblem: { available: 3180.24, kind: "above_balance" } });
    expect(screen.getByText("Only 3,180.24 THB can be withdrawn")).toBeTruthy();
  });

  it("fill > given the account box > is a dropdown that lists the saved methods under it, not a sheet", () => {
    const { value } = renderGuide();
    const field = screen.getByRole("button", { name: "Withdraw to account: Kasikorn Bank ****7890" });
    expect(field.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(field);
    expect(field.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("listbox");
    expect(screen.queryByTestId("guide-sheet-panel")).toBeNull();
    fireEvent.click(within(list).getByRole("option", { name: /PromptPay/ }));
    expect(value.onSelectMethod).toHaveBeenCalledWith(PROMPTPAY.id);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("fill > given a method is picked > the list folds away smoothly instead of vanishing (founder option B, 2026-10-23)", () => {
    const { value } = renderGuide();
    const field = screen.getByRole("button", { name: /Withdraw to account/ });
    fireEvent.click(field);
    const list = screen.getByRole("listbox");
    const flush = holdAnimationCallbacks();
    fireEvent.click(within(list).getByRole("option", { name: /PromptPay/ }));
    expect(value.onSelectMethod).toHaveBeenCalledWith(PROMPTPAY.id);
    expect(field.getAttribute("aria-expanded")).toBe("false");
    // Still folding: the rows stay on screen until the fold ends.
    expect(screen.getByRole("listbox")).toBeTruthy();
    act(() => flush());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("fill > given the open dropdown > offers adding and managing methods", () => {
    const { value } = renderGuide();
    fireEvent.click(screen.getByRole("button", { name: /Withdraw to account/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add a withdrawal method" }));
    expect(value.onAddMethod).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Withdraw to account/ }));
    fireEvent.click(screen.getByRole("button", { name: "Manage Method" }));
    expect(value.onManageMethods).toHaveBeenCalledTimes(1);
  });

  it("fill > given the open dropdown > the page grows by its height, so a phone can scroll to its last rows", () => {
    renderGuide();
    expect(screen.queryByTestId("withdraw-guide-menu-room")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Withdraw to account/ }));
    // 8 gap + 2 border + 2 methods × 61 + Add 53 + Manage 52.
    expect(getComputedStyle(screen.getByTestId("withdraw-guide-menu-room")).height).toBe("237px");
  });

  it("fill > given no saved method > asks the member to choose one", () => {
    renderGuide({ methods: [], selectedMethodId: "" });
    expect(screen.getByRole("button", { name: "Withdraw to account: Choose a payout method" })).toBeTruthy();
  });

  it("fill > given the coupon row > sits under the account and opens the code box", () => {
    const { value } = renderGuide();
    const account = screen.getByRole("button", { name: /Withdraw to account/ });
    const coupon = screen.getByRole("button", { name: "Coupon code" });
    expect(account.compareDocumentPosition(coupon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(coupon);
    fireEvent.change(screen.getByLabelText("Enter coupon code"), { target: { value: "save20" } });
    expect(value.coupon.onChange).toHaveBeenCalledWith("save20");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(value.coupon.onApply).toHaveBeenCalledTimes(1);
  });

  it("fill > given a code that arrives after the page opened (Daily Rewards) > the code box opens with it", () => {
    const { value, view } = renderGuide();
    expect(screen.queryByLabelText("Enter coupon code")).toBeNull();
    view.rerender(createElement(WithdrawGuide, { ...value, coupon: { ...value.coupon, input: "DAY7" } }));
    expect((screen.getByLabelText("Enter coupon code") as HTMLInputElement).value).toBe("DAY7");
  });

  it("fill > given an applied coupon > tapping the coupon row cannot hide it", () => {
    renderGuide({
      coupon: { applied: "SAVE20", applying: false, discount: 20, error: null, input: "SAVE20", onApply: vi.fn(), onChange: vi.fn(), onRemove: vi.fn() },
    });
    fireEvent.click(screen.getByRole("button", { name: "Coupon code" }));
    expect(screen.getByText("SAVE20")).toBeTruthy();
  });

  it("fill > given a coupon message after the box was closed > shows it", () => {
    const { value, view } = renderGuide();
    const head = screen.getByRole("button", { name: "Coupon code" });
    fireEvent.click(head);
    fireEvent.click(head);
    view.rerender(createElement(WithdrawGuide, { ...value, coupon: { ...value.coupon, error: "Amount changed — re-apply your coupon code." } }));
    expect(screen.getByText("Amount changed — re-apply your coupon code.")).toBeTruthy();
  });

  it("fill > given an applied coupon > shows its code and what it saves, with a way to remove it", () => {
    const { value } = renderGuide({
      coupon: { applied: "SAVE20", applying: false, discount: 20, error: null, input: "SAVE20", onApply: vi.fn(), onChange: vi.fn(), onRemove: vi.fn() },
    });
    expect(screen.getByText("SAVE20")).toBeTruthy();
    expect(screen.getByText("Coupon saves 20.00 THB")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove coupon" }));
    expect(value.coupon.onRemove).toHaveBeenCalledTimes(1);
  });

  // Owner, 2026-10-14: no sum under the coupon box; Next's check sheet shows the calculation.
  it("fill > given an amount > shows no fee or 'you will receive' lines", () => {
    renderGuide();
    expect(screen.queryByText(/Fee deducted/)).toBeNull();
    expect(screen.queryByText(/You will receive/)).toBeNull();
    expect(screen.queryByText(/MyCashback/)).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("fill > given an included MyCashback amount > no line or switch on the form (the check sheet lists it)", () => {
    renderGuide({ hasMyCashback: true, myCashback: 120.5, receive: 600.5 });
    expect(screen.queryByText(/MyCashback added automatically/)).toBeNull();
    expect(screen.queryByText(/You will receive/)).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("fill > given errors > shows them before the button", () => {
    renderGuide({ errors: ["Insufficient available balance."] });
    expect(screen.getByRole("alert").textContent).toContain("Insufficient available balance.");
  });
});

describe("Withdraw · design B · check and confirm", () => {
  it("check > given Next is accepted > opens the check sheet with what the member gets and where it goes", () => {
    const { value } = renderGuide();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(value.onNext).toHaveBeenCalledTimes(1);
    const sheet = within(screen.getByTestId("withdraw-guide-check"));
    expect(sheet.getByText("Confirm your withdrawal")).toBeTruthy();
    expect(sheet.getByText("480.00")).toBeTruthy();
    expect(sheet.getByText("Kasikorn Bank ****7890")).toBeTruthy();
    expect(sheet.getByText("Withdrawal total")).toBeTruthy();
    expect(sheet.getByText("500.00 THB")).toBeTruthy();
    expect(sheet.getByText("−20.00 THB")).toBeTruthy();
  });

  // Owner, 2026-10-14: the check names the coupon that took the fee off.
  it("check > given an applied coupon > lists its code under the fee", () => {
    renderGuide({
      coupon: { applied: "GGCFREE3", applying: false, discount: 20, error: null, input: "GGCFREE3", onApply: vi.fn(), onChange: vi.fn(), onRemove: vi.fn() },
      fee: 0,
      receive: 500,
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const sheet = within(screen.getByTestId("withdraw-guide-check"));
    expect(sheet.getByText("Coupon code")).toBeTruthy();
    expect(sheet.getByText("GGCFREE3")).toBeTruthy();
    expect(sheet.getByText("−0.00 THB")).toBeTruthy();
  });

  it("check > given no coupon > has no coupon line", () => {
    renderGuide();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(screen.getByTestId("withdraw-guide-check")).queryByText("Coupon code")).toBeNull();
  });

  it("check > given Next is refused > stays on the form", () => {
    renderGuide({ onNext: vi.fn(() => false) });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("withdraw-guide-check")).toBeNull();
  });

  it("check > given MyCashback is included > lists the GoGoCash and MyCashback amounts apart", () => {
    renderGuide({ hasMyCashback: true, myCashback: 120.5, receive: 600.5 });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const sheet = within(screen.getByTestId("withdraw-guide-check"));
    expect(sheet.getByText("600.50")).toBeTruthy();
    expect(sheet.getByText("GoGoCash amount")).toBeTruthy();
    expect(sheet.getByText("From MyCashback")).toBeTruthy();
    expect(sheet.getByText("120.50 THB")).toBeTruthy();
  });

  it("check > given Confirm > sends the withdrawal, and Edit goes back to the form", () => {
    const { value } = renderGuide();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and withdraw" }));
    expect(value.onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByTestId("withdraw-guide-check")).toBeNull();
  });

  it("check > given the withdrawal is sending > the confirm button shows it is busy", () => {
    renderGuide({ withdrawing: true });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByTestId("withdraw-guide-confirm-spinner")).toBeTruthy();
  });

  it("check > given the withdrawal is sending > Close, the dim and Edit cannot back out of it", () => {
    renderGuide({ withdrawing: true });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByTestId("guide-sheet-dim"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByTestId("withdraw-guide-check")).toBeTruthy();
  });
});

describe("Withdraw · design B · rules", () => {
  it("rules > given ? > lists the real minimum and fee, the accountant check and the 3-5 business days", () => {
    renderGuide();
    fireEvent.click(screen.getByRole("button", { name: "Withdrawal rules" }));
    expect(screen.getByText("Minimum withdrawal 50.00 THB")).toBeTruthy();
    expect(screen.getByText("Fee 20.00 THB per withdrawal")).toBeTruthy();
    expect(screen.getByText("Our accountant checks every request")).toBeTruthy();
    expect(screen.getByText("Paid into your account within 3-5 business days")).toBeTruthy();
    expect(screen.queryByText("MyCashback is added automatically")).toBeNull();
  });

  it("rules > given a linked MyCashback > adds the automatic MyCashback rule and when it applies", () => {
    renderGuide({ hasMyCashback: true });
    fireEvent.click(screen.getByRole("button", { name: "Withdrawal rules" }));
    expect(screen.getByText("MyCashback is added automatically")).toBeTruthy();
    expect(screen.getByText("You have at least 50.00 THB withdrawable in GoGoCash")).toBeTruthy();
  });
});

describe("Withdraw · design B · request sent", () => {
  const receipt = { amount: 500, at: new Date(2026, 9, 14, 15, 20).getTime(), fee: 20, id: "6a7b8c9d0e1f", method: KBANK, myCashback: 120.5, processingDays: "3-5", receive: 600.5 };

  it("sent > given a receipt > shows the amount, where it goes and the 3 steps, the first done", () => {
    renderGuide({ receipt });
    expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Withdrawal requested" })).toBeTruthy();
    expect(screen.getByText("600.50")).toBeTruthy();
    expect(screen.getByText("To Kasikorn Bank ****7890")).toBeTruthy();
    expect(screen.getByText("Processing your withdrawal")).toBeTruthy();
    expect(screen.getByText("Paid out")).toBeTruthy();
    expect(screen.getByText("Within 3-5 business days")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("sent > given a receipt > shows its reference with copy and the money lines", () => {
    renderGuide({ receipt });
    expect(screen.getByText("6a7b8c9d0e1f")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy 6a7b8c9d0e1f" })).toBeTruthy();
    expect(screen.getByText("From MyCashback")).toBeTruthy();
  });

  it("sent > given a receipt promised 4-6 while the page now says 3-5 > the step keeps the receipt's range", () => {
    renderGuide({ processingDays: "3-5", receipt: { ...receipt, processingDays: "4-6" } });
    expect(screen.getByText("Within 4-6 business days")).toBeTruthy();
    expect(screen.queryByText("Within 3-5 business days")).toBeNull();
  });

  it("sent > given no server id (a sample build) > leaves the reference line out", () => {
    renderGuide({ receipt: { ...receipt, id: null } });
    expect(screen.queryByText("Reference no.")).toBeNull();
  });

  it("sent > given the buttons > goes back to the wallet or to the withdrawal history", () => {
    const { value } = renderGuide({ receipt });
    fireEvent.click(screen.getByRole("button", { name: "Back to my wallet" }));
    expect(value.onBackToWallet).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "View withdrawal history" }));
    expect(value.onHistory).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(value.onBackToWallet).toHaveBeenCalledTimes(2);
  });
});

describe("Withdraw · design B · a non-default range on every line", () => {
  const receipt = { amount: 500, at: new Date(2026, 9, 14, 15, 20).getTime(), fee: 20, id: "6a7b8c9d0e1f", method: KBANK, myCashback: 0, processingDays: "4-6", receive: 480 };

  it("range > given 4-6 > the check sheet's note quotes it, with no literal {days}", () => {
    renderGuide({ processingDays: "4-6" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(screen.getByTestId("withdraw-guide-check")).getByText("Our accountant checks every request, then pays into your account within 4-6 business days")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toContain("{days}");
  });

  it("range > given 4-6 > the rules sheet's title quotes it, with no literal {days}", () => {
    renderGuide({ processingDays: "4-6" });
    fireEvent.click(screen.getByRole("button", { name: "Withdrawal rules" }));
    expect(screen.getByText("Paid into your account within 4-6 business days")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toContain("{days}");
  });

  it("range > given 4-6 on the receipt > the sent step quotes it, with no literal {days}", () => {
    renderGuide({ processingDays: "4-6", receipt });
    expect(screen.getByText("Within 4-6 business days")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toContain("{days}");
  });
});
