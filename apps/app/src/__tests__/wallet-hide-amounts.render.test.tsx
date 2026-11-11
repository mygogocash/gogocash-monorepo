import { createElement, forwardRef, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The money card's eye (founder request 9 Nov 2026, wallet show/hide eye,
 * option A, after the Plasma One app). A round eye right after "Withdrawable
 * cashback" hides every money amount on the Wallet page as "*****" with the
 * unit kept; the same choice hides Profile's money card and Home's
 * Withdrawable card, survives a restart on this device, and never touches the
 * Withdraw button.
 */

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet,guideProfile,guideHome";
});

const seams = vi.hoisted(() => ({ push: vi.fn() }));

// react-native-web drops `hitSlop` and `accessibilityState` on Pressable (only
// the phone builds read them), so this probe writes both onto the element.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  const Pressable = forwardRef<unknown, Record<string, unknown>>(function SlopProbe(props, ref) {
    const dataSet = { a11yState: JSON.stringify(props.accessibilityState ?? null), hitSlop: JSON.stringify(props.hitSlop ?? null) };
    return createElement(actual.Pressable as never, { ...props, dataSet, ref });
  });
  return { ...actual, Pressable };
});
// The render suite stubs every phosphor glyph as the same View; name the two eyes so a test can tell them apart.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  const glyph = (name: string) =>
    function NamedGlyph() {
      return createElement(View, { testID: `glyph-${name}` });
    };
  return { ...actual, Eye: glyph("Eye"), EyeSlash: glyph("EyeSlash") };
});
// Home's day clock reads useFocusEffect, which needs a navigator; none is mounted here.
vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  usePathname: () => "/",
  useRouter: () => ({ back: vi.fn(), canGoBack: () => false, navigate: seams.push, push: seams.push, replace: vi.fn(), setParams: vi.fn() }),
}));
// A fixture build: Profile and Home read the wallet's own fixture figures (฿3,504.60 earned, 633.60 THB withdrawable).
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: "fixtures" as const }) };
});
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("@mobile/components/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

import { ToastProvider } from "@mobile/components/Toast";
import { HomeGuideSheet } from "@mobile/screens/guide/home/HomeGuide";
import { ProfileGuidePage } from "@mobile/screens/guide/profile/ProfileGuide";
import { WalletGuidePage } from "@mobile/screens/guide/wallet/WalletGuide";
import { guideWalletSampleRows, WALLET_GUIDE_PREVIEW_ROWS } from "@mobile/screens/guide/wallet/walletGuideModel";
import { WithdrawGuide, type WithdrawGuideProps } from "@mobile/screens/guide/withdraw/WithdrawGuide";
import { HIDE_AMOUNTS_STORAGE_NAME, resetHideAmountsForTests } from "@mobile/wallet/hideAmounts";

const MASK = "*****";

/** The withdraw page's fill step with ฿3,180.24 withdrawable, as design-guide-withdraw.render.test.tsx draws it. */
function withdrawProps(): WithdrawGuideProps {
  const bank = { accountName: "Test", accountNo: "1234567890", bankName: "Kasikorn Bank", id: "m-kbank", isDefault: true, type: "bank" as const };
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
    methods: [bank],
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
    selectedMethodId: bank.id,
    withdrawing: false,
  };
}

const MONEY = {
  adjustments: "-฿6.36",
  amount: "633.60",
  currency: "THB",
  fees: "฿20.00",
  inProgress: "฿50.00",
  myCashback: "฿12.34",
  pending: "฿45.00",
  rejected: "฿7.00",
  total: "฿3,504.60",
  withdrawn: "฿2,800.00",
};

/** Every status tile the page draws for MONEY, with the figure it shows. */
const TILES: ReadonlyArray<[string, string]> = [
  ["pending", MONEY.pending],
  ["rejected", MONEY.rejected],
  ["withdrawn", MONEY.withdrawn],
  ["fees", MONEY.fees],
  ["in-progress", MONEY.inProgress],
  ["adjustments", MONEY.adjustments],
  ["mycashback", MONEY.myCashback],
];

const ROWS = guideWalletSampleRows(new Date(2026, 9, 8, 12));

function phoneWidth() {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390, writable: true });
  act(() => window.dispatchEvent(new Event("resize")));
}

function renderWallet(extra: { stillOwedTHB?: number } = {}) {
  phoneWidth();
  return render(createElement(WalletGuidePage, { money: MONEY, rows: ROWS, ...extra }));
}

function renderProfile() {
  const identity = { amount: "633.60", currency: "THB", maskedId: "***41d4", name: "Somchai", userId: "507f1f77bcf86cd7994341d4" };
  return render(createElement(ToastProvider, {}, createElement(ProfileGuidePage, { identity, items: [], onLogout: () => {} })));
}

function renderHome() {
  return render(createElement(ToastProvider, {}, createElement(HomeGuideSheet, { brandCatalogData: null })));
}

/** Elements whose own words hold a hidden figure. */
function maskedFigures(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter((el) =>
    Array.from(el.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").includes(MASK)),
  );
}

async function hideWith(name = "Hide balance") {
  fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByRole("button", { name: "Show balance" });
}

beforeAll(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 8, 12));
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  globalThis.localStorage.removeItem(HIDE_AMOUNTS_STORAGE_NAME);
  resetHideAmountsForTests();
  seams.push.mockReset();
});
afterEach(() => {
  resetHideAmountsForTests();
  globalThis.localStorage.removeItem(HIDE_AMOUNTS_STORAGE_NAME);
});

describe("Wallet eye > placement and control", () => {
  it("given the Wallet page > then a round eye sits right after the label Withdrawable cashback, on the money card", async () => {
    renderWallet();
    const eye = await screen.findByRole("button", { name: "Hide balance" });
    const label = screen.getByText("Withdrawable cashback");
    expect(label.nextElementSibling).toBe(eye);
    expect(within(screen.getByTestId("guide-money-card")).getByRole("button", { name: "Hide balance" })).toBe(eye);
  });

  it("given amounts shown > then the eye is EyeSlash named Hide balance; hidden > Eye named Show balance; the name alone tells the state", async () => {
    // As MaskedUserIdRow: the name flips and no pressed or checked state rides along, so no screen
    // reader hears "Show balance, pressed" while amounts are hidden (review L3 on #5929).
    const noToggleState = (el: HTMLElement) => {
      expect(el.hasAttribute("aria-pressed")).toBe(false);
      expect(el.hasAttribute("aria-checked")).toBe(false);
      expect(el.getAttribute("data-a11y-state")).toBe("null");
    };
    renderWallet();
    const eye = await screen.findByRole("button", { name: "Hide balance" });
    expect(within(eye).getByTestId("glyph-EyeSlash")).toBeTruthy();
    expect(within(eye).queryByTestId("glyph-Eye")).toBeNull();
    noToggleState(eye);

    fireEvent.click(eye);
    const show = await screen.findByRole("button", { name: "Show balance" });
    expect(within(show).getByTestId("glyph-Eye")).toBeTruthy();
    expect(within(show).queryByTestId("glyph-EyeSlash")).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide balance" })).toBeNull();
    noToggleState(show);
  });

  it("given phone-width web, where hitSlop does nothing > then the eye's own box is a 44 x 44 target, pulled in 6 each side so the row lays out the 32 circle drawn inside it", async () => {
    renderWallet();
    const eye = await screen.findByRole("button", { name: "Hide balance" });
    const box = getComputedStyle(eye);
    expect([box.width, box.height]).toEqual(["44px", "44px"]);
    expect([box.marginTop, box.marginRight, box.marginBottom, box.marginLeft]).toEqual(["-6px", "-6px", "-6px", "-6px"]);
    // Phones get the same 44 box, so no slop reaches further over the label and the amount.
    expect(eye.getAttribute("data-hit-slop")).toBe("null");
    const circle = getComputedStyle(within(eye).getByTestId("guide-money-eye-circle"));
    expect([circle.width, circle.height]).toEqual(["32px", "32px"]);
    // The circle is the translucent white (onBandButton); the 44 box around it draws nothing.
    expect((circle.backgroundColor.match(/[\d.]+/g) ?? []).map(Number)).toEqual([255, 255, 255, 0.2]);
    expect(box.backgroundColor).not.toContain("255");
  });

  it("given phone-width web, where a later sibling paints over an earlier one > then the eye's row sits above the amount row, so the box's bottom 6 takes taps too (#5929 review R2-L1)", async () => {
    renderWallet();
    const eye = await screen.findByRole("button", { name: "Hide balance" });
    // The eye's -6 margins hang its 44 box 6 below the label row, into the
    // amount row drawn after it; without a raised row that strip hit the amount.
    const row = eye.parentElement as HTMLElement;
    expect(within(row).getByText(/Withdrawable cashback/i)).toBeTruthy();
    expect(getComputedStyle(row).zIndex).toBe("1");
  });
});

describe("Wallet eye > what hides", () => {
  it("given a tap on the eye > then every amount on the Wallet page shows as ***** with its unit, and a second tap brings them back", async () => {
    renderWallet();
    const card = screen.getByTestId("guide-money-card");
    const shownRows = screen.getAllByTestId("guide-wallet-row-amount").map((el) => el.textContent ?? "");
    expect(shownRows).toHaveLength(WALLET_GUIDE_PREVIEW_ROWS);
    expect(shownRows.every((amount) => /\d/.test(amount))).toBe(true);
    expect(screen.getByTestId("guide-money-amount").textContent).toBe("633.60");
    expect(screen.getByTestId("guide-money-sub-amount").textContent).toBe("฿3,504.60");

    await hideWith();

    // The hero keeps THB; Total cashback earned keeps ฿.
    expect(screen.getByTestId("guide-money-amount").textContent).toBe(MASK);
    expect(within(card).getByText("THB")).toBeTruthy();
    expect(screen.getByTestId("guide-money-sub-amount").textContent).toBe(`฿${MASK}`);
    for (const [key] of TILES) {
      expect(within(screen.getByTestId(`guide-wallet-tile-${key}`)).getByText(`฿${MASK}`)).toBeTruthy();
    }
    const hiddenRows = screen.getAllByTestId("guide-wallet-row-amount");
    expect(hiddenRows).toHaveLength(WALLET_GUIDE_PREVIEW_ROWS);
    for (const amount of hiddenRows) expect(amount.textContent).toBe(MASK);
    const page = document.body.textContent ?? "";
    for (const figure of [MONEY.amount, MONEY.total, ...TILES.map(([, value]) => value), ...shownRows]) {
      expect(page).not.toContain(figure);
    }

    fireEvent.click(screen.getByRole("button", { name: "Show balance" }));
    await screen.findByRole("button", { name: "Hide balance" });
    expect(screen.getByTestId("guide-money-amount").textContent).toBe("633.60");
    expect(screen.getByTestId("guide-money-sub-amount").textContent).toBe("฿3,504.60");
    for (const [key, value] of TILES) {
      expect(within(screen.getByTestId(`guide-wallet-tile-${key}`)).getByText(value)).toBeTruthy();
    }
    expect(screen.getAllByTestId("guide-wallet-row-amount").map((el) => el.textContent)).toEqual(shownRows);
  });

  it("given amounts hidden > then a transaction's detail sheet hides its amount too, keeping THB", async () => {
    renderWallet();
    await hideWith();
    fireEvent.click(screen.getAllByTestId("guide-wallet-row")[0]);
    const detail = await screen.findByTestId("guide-wallet-detail");
    expect(within(detail).getByTestId("guide-wallet-detail-amount").textContent).toBe(MASK);
    expect(within(detail).getByText("THB")).toBeTruthy();
    expect(detail.textContent).not.toContain(ROWS[0].amount);
  });

  it("given a partner take-back still owed > then the notice hides its figure with the rest", async () => {
    renderWallet({ stillOwedTHB: 123.45 });
    expect(screen.getByTestId("wallet-amount-still-owed").textContent).toContain("฿123.45");
    await hideWith();
    const notice = screen.getByTestId("wallet-amount-still-owed");
    expect(notice.textContent).toContain(`฿${MASK}`);
    expect(notice.textContent).not.toContain("123.45");
  });
});

describe("Wallet eye > screen readers", () => {
  it("given amounts hidden > then every hidden figure is spoken as Amount hidden and no spoken name carries asterisks", async () => {
    renderWallet({ stillOwedTHB: 123.45 });
    await hideWith();
    const figures = maskedFigures();
    // Hero, total, seven tiles, five rows and the still-owed notice's figure.
    expect(figures).toHaveLength(2 + TILES.length + WALLET_GUIDE_PREVIEW_ROWS + 1);
    for (const figure of figures) {
      expect(figure.getAttribute("aria-label")).toBe("Amount hidden");
      expect(figure.getAttribute("role")).toBe("img");
    }
    expect(screen.getAllByRole("img", { name: "Amount hidden" })).toHaveLength(figures.length);
    // A row is a button: its name is built from its words, the figure's label included.
    expect(screen.getAllByRole("button", { name: /Amount hidden/ })).toHaveLength(WALLET_GUIDE_PREVIEW_ROWS);
    expect(screen.queryAllByRole("button", { name: /\*{5}/ })).toEqual([]);
    for (const named of Array.from(document.body.querySelectorAll("[aria-label]"))) {
      expect(named.getAttribute("aria-label")).not.toContain(MASK);
    }
  });

  it("given the still-owed notice hidden > then its whole line is spoken with Amount hidden in the figure's place", async () => {
    renderWallet({ stillOwedTHB: 123.45 });
    await hideWith();
    const notice = screen.getByTestId("wallet-amount-still-owed");
    const spokenLine = Array.from(notice.querySelectorAll<HTMLElement>("[aria-label]")).map((el) => el.getAttribute("aria-label"));
    expect(spokenLine).toContain("Amount still owed: Amount hidden. It comes off your next cashback. You do not need to do anything.");
  });
});

/*
 * Thai and Vietnamese for the eye and the hidden figure are pinned with
 * translateCopy in wallet-hide-amounts.test.ts: this render harness stubs
 * useCopy to an English passthrough (test-support/useCopyStub.ts).
 */

describe("Wallet eye > Withdraw stays", () => {
  it("given amounts hidden > then the Withdraw button stays enabled and still opens /withdraw", async () => {
    renderWallet();
    await hideWith();
    const withdraw = screen.getByRole("button", { name: "Withdraw" });
    expect(withdraw.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(withdraw);
    expect(seams.push).toHaveBeenCalledWith("/withdraw");
  });

  it("given amounts hidden > then the withdraw page still shows its real figures, nothing masked (rule 5)", async () => {
    // Hidden the member's way, then the page /withdraw draws (CustomerMoneyActionScreen hands it these props).
    const wallet = renderWallet();
    await hideWith();
    wallet.unmount();

    render(createElement(WithdrawGuide, withdrawProps()));
    expect(screen.getByTestId("withdraw-guide-screen")).toBeTruthy();
    expect(screen.getByText("Withdrawable ฿3,180.24")).toBeTruthy();
    expect(document.body.textContent).not.toContain(MASK);
    expect(screen.queryAllByRole("img", { name: "Amount hidden" })).toEqual([]);
  });
});

describe("Wallet eye > one choice everywhere", () => {
  it("given amounts hidden on the Wallet > then Profile's money card is hidden too, with its own eye to show them", async () => {
    const wallet = renderWallet();
    await hideWith();
    wallet.unmount();

    renderProfile();
    const card = await screen.findByTestId("guide-money-card");
    expect(screen.getByTestId("guide-money-amount").textContent).toBe(MASK);
    expect(within(card).getByText("THB")).toBeTruthy();
    expect(screen.getByTestId("guide-money-sub-amount").textContent).toBe(`฿${MASK}`);
    expect(card.textContent).not.toContain("3,504.60");
    fireEvent.click(within(card).getByRole("button", { name: "Show balance" }));
    await waitFor(() => expect(screen.getByTestId("guide-money-sub-amount").textContent).toBe("฿3,504.60"));
  });

  it("given amounts hidden on Profile > then Home's Withdrawable card shows ***** THB and is spoken as Amount hidden", async () => {
    const home = renderHome();
    const card = await screen.findByTestId("guide-home-withdrawable");
    expect(card.textContent).toContain("633.60 THB");
    home.unmount();

    const profile = renderProfile();
    await hideWith();
    profile.unmount();

    renderHome();
    const hidden = await screen.findByTestId("guide-home-withdrawable");
    expect(hidden.textContent).toContain(`${MASK} THB`);
    expect(hidden.textContent).not.toContain("633.60");
    expect(hidden.getAttribute("aria-label")).toBe("Withdrawable Amount hidden");
  });

  it("given amounts shown > then Home's Withdrawable card keeps its figure and spoken name", async () => {
    renderHome();
    const card = await screen.findByTestId("guide-home-withdrawable");
    expect(card.textContent).toContain("633.60 THB");
    expect(card.getAttribute("aria-label")).toBe("Withdrawable 633.60 THB");
  });
});

describe("Wallet eye > remembered on this device", () => {
  it("given the member hid amounts and the app restarts > then the Wallet opens hidden", async () => {
    const first = renderWallet();
    await hideWith();
    await waitFor(() => expect(globalThis.localStorage.getItem(HIDE_AMOUNTS_STORAGE_NAME)).toBe("hidden"));
    first.unmount();
    // A cold start: the in-memory choice is gone, only the device store remains.
    resetHideAmountsForTests();

    renderWallet();
    expect(await screen.findByRole("button", { name: "Show balance" })).toBeTruthy();
    expect(screen.getByTestId("guide-money-amount").textContent).toBe(MASK);
  });

  it("given nothing stored > then the Wallet opens with amounts shown", async () => {
    renderWallet();
    expect(await screen.findByRole("button", { name: "Hide balance" })).toBeTruthy();
    expect(screen.getByTestId("guide-money-amount").textContent).toBe("633.60");
  });
});
