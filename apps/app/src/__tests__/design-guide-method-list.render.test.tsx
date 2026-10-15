import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Payout methods, design C (owner picked 2026-10-14, canvas "วิธีการถอนเงิน"
 * PayPickC): the saved methods split into Bank account and PromptPay, the
 * default tagged, a tap opens the method, Add at the bottom; the empty page
 * keeps today's two lines.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// The icon stub drops colour; this probe writes the bank icon's colour onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  function Landmark({ color }: { color?: string }) {
    return createElement(View as never, { dataSet: { color, icon: "Landmark" } });
  }
  return { ...actual, Landmark };
});

import { MethodListGuide, type MethodListGuideProps } from "@mobile/screens/guide/method/MethodListGuide";
import type { PayoutMethod } from "@mobile/withdraw/payoutMethodModel";

const KBANK: PayoutMethod = {
  accountName: "E2E Customer",
  accountNo: "1234567890",
  bankName: "Kasikorn Bank",
  id: "m-kbank",
  isDefault: true,
  type: "bank",
};
const SCB: PayoutMethod = { ...KBANK, accountNo: "5550001234", bankName: "Siam Commercial Bank", id: "m-scb", isDefault: false };
const PROMPTPAY: PayoutMethod = {
  accountName: "E2E Customer",
  accountNo: "0812344321",
  bankName: "PromptPay (Phone)",
  id: "m-pp",
  isDefault: false,
  type: "promptpay",
};

function renderList(overrides: Partial<MethodListGuideProps> = {}) {
  const value: MethodListGuideProps = {
    methods: [KBANK, SCB, PROMPTPAY],
    onAdd: vi.fn(),
    onBack: vi.fn(),
    onOpen: vi.fn(),
    status: "ready",
    ...overrides,
  };
  render(createElement(MethodListGuide, value));
  return value;
}

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

describe("Payout methods · design C", () => {
  it("page > given the page > the back bar names the section and the heading sits beneath", () => {
    const value = renderList();
    expect(screen.getByTestId("method-list-guide-screen")).toBeTruthy();
    // As on the add page beside it: the bar names the section, the heading is the page's own name.
    expect(screen.getByText("Withdraw Methods")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "My withdrawal methods" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(value.onBack).toHaveBeenCalledTimes(1);
  });

  it("list > given bank and PromptPay methods > groups them under Bank account and PromptPay", () => {
    renderList();
    const banks = within(screen.getByTestId("method-list-bank"));
    expect(banks.getByText("Bank account")).toBeTruthy();
    expect(banks.getByText("Kasikorn Bank")).toBeTruthy();
    expect(banks.getByText("Siam Commercial Bank")).toBeTruthy();
    const promptpay = within(screen.getByTestId("method-list-promptpay"));
    expect(promptpay.getAllByText("PromptPay").length).toBeGreaterThan(0);
    expect(promptpay.queryByText("Kasikorn Bank")).toBeNull();
  });

  it("list > given a saved method > shows where it pays and the owner's name", () => {
    renderList();
    expect(screen.getByText("To account ****7890 · E2E CUSTOMER")).toBeTruthy();
    expect(screen.getByText("****4321 · E2E CUSTOMER")).toBeTruthy();
  });

  it("list > given the default method > tags only that one Default", () => {
    renderList();
    const kbank = screen.getByRole("button", { name: /Kasikorn Bank, 7890/ });
    expect(within(kbank).getByText("Default")).toBeTruthy();
    expect(screen.getAllByText("Default")).toHaveLength(1);
  });

  it("list > given the Default tag on its mint fill > its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderList();
    expect(channels(getComputedStyle(screen.getByText("Default")).color)).toBe(rgb("#00AA80"));
  });

  it("list > given a tap on a method > opens that method", () => {
    const value = renderList();
    fireEvent.click(screen.getByRole("button", { name: /PromptPay, 4321/ }));
    expect(value.onOpen).toHaveBeenCalledWith("m-pp");
  });

  it("list > given a name saved in Thai and English > shows one name, the English one, in capitals", () => {
    renderList({ methods: [{ ...KBANK, accountName: "เอดา เลิฟเลซ | Ada Lovelace" }] });
    expect(screen.getByText("To account ****7890 · ADA LOVELACE")).toBeTruthy();
    expect(screen.queryByText(/\|/)).toBeNull();
  });

  it("list > given a name saved only in Thai > shows the Thai name", () => {
    renderList({ methods: [{ ...KBANK, accountName: "เอดา เลิฟเลซ" }] });
    expect(screen.getByText("To account ****7890 · เอดา เลิฟเลซ")).toBeTruthy();
  });

  it("a11y > given the default method > a screen reader hears the owner, the bank, the last digits and Default", () => {
    renderList();
    expect(screen.getByRole("button", { name: "Edit, E2E CUSTOMER, Kasikorn Bank, 7890, Default" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /\*\*\*\*/ })).toBeNull();
  });

  it("a11y > given the groups > their titles are headings", () => {
    renderList();
    expect(screen.getByRole("heading", { name: "Bank account" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "PromptPay" })).toBeTruthy();
  });

  it("list > given only bank methods > leaves the PromptPay group out", () => {
    renderList({ methods: [KBANK] });
    expect(screen.getByTestId("method-list-bank")).toBeTruthy();
    expect(screen.queryByTestId("method-list-promptpay")).toBeNull();
  });

  it("add > given Add Methods at the bottom > adds a method", () => {
    const value = renderList();
    fireEvent.click(screen.getByRole("button", { name: "Add Methods" }));
    expect(value.onAdd).toHaveBeenCalledTimes(1);
  });

  it("empty > given nothing saved > shows today's two lines and Add, no groups", () => {
    const value = renderList({ methods: [], status: "empty" });
    expect(screen.getByTestId("method-list-empty")).toBeTruthy();
    expect(screen.getByText("Choose how you'd like to get paid.")).toBeTruthy();
    expect(screen.getByText("Add your preferred payout method below.")).toBeTruthy();
    expect(screen.queryByTestId("method-list-bank")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add Methods" }));
    expect(value.onAdd).toHaveBeenCalledTimes(1);
  });

  it("empty > given nothing saved > the bank icon on the soft disc is the Home menu icon green #00AA80", () => {
    renderList({ methods: [], status: "empty" });
    const icon = screen.getByTestId("method-list-empty").querySelector('[data-icon="Landmark"]');
    expect(icon?.getAttribute("data-color")).toBe("#00AA80");
  });

  it("loading > given the methods still loading > shows no groups and no empty page yet", () => {
    renderList({ methods: [], status: "loading" });
    expect(screen.queryByTestId("method-list-empty")).toBeNull();
    expect(screen.queryByTestId("method-list-bank")).toBeNull();
  });
});
