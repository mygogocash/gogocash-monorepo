import { createElement, forwardRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet";
});

// Each test picks where the member's rows come from: the fixture build's
// sample rows, or the backend (signed out = still loading; signed in = the
// shared client answers).
const seams = vi.hoisted(() => ({
  chromeFeatures: {} as Record<string, string>,
  getSharedMobileApiClient: vi.fn(),
  session: null as { _id: string; access_token: string } | null,
  source: "fixtures" as "backend" | "fixtures",
}));

// Touch-area probe from design-guide-kit-fixes.render.test.tsx: react-native-web
// drops `hitSlop`, so the probe writes the touch area a control asks for onto it.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  const Pressable = forwardRef<unknown, Record<string, unknown>>(function SlopProbe(props, ref) {
    return createElement(actual.Pressable as never, { ...props, dataSet: { hitSlop: JSON.stringify(props.hitSlop ?? null) }, ref });
  });
  return { ...actual, Pressable };
});
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => false, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: seams.source }) };
});
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({ useMobileSessionSnapshot: () => seams.session }));
vi.mock("@mobile/auth/useMobileSessionHydrated", () => ({ useMobileSessionHydrated: () => true }));
vi.mock("@mobile/api/sharedClient", () => ({ getSharedMobileApiClient: seams.getSharedMobileApiClient }));
// The market's app-chrome answer, with the one switch a test flips on top.
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return {
    ...actual,
    useSessionAppChrome: () => {
      const chrome = actual.useSessionAppChrome();
      return { ...chrome, features: { ...chrome.features, ...seams.chromeFeatures } };
    },
  };
});

// Status-bar inset (default 0, the render stub's value); the top-inset case sets a
// 59pt Dynamic Island. Design-mix pages draw edge to edge, so the page top owns it.
const topInset = vi.hoisted(() => ({ top: 0 }));
vi.mock("react-native-safe-area-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-safe-area-context")>();
  return { ...actual, useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: topInset.top }) };
});

import { ApiError } from "@mobile/api/client";
import { WalletGuideAllTransactions, WalletGuidePage } from "@mobile/screens/guide/wallet/WalletGuide";
import { guideWalletSampleRows } from "@mobile/screens/guide/wallet/walletGuideModel";

// The render setup's expo-localization mock reads this global (see vitest.render.setup.ts).
type DeviceLocale = { languageCode: string; languageTag: string };
const ENGLISH_DEVICE: DeviceLocale = { languageCode: "en", languageTag: "en-US" };
const deviceLocale = {
  set current(next: DeviceLocale) {
    (globalThis as { __mockDeviceLocale?: DeviceLocale }).__mockDeviceLocale = next;
  },
};

function phoneWidth() {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390, writable: true });
  act(() => window.dispatchEvent(new Event("resize")));
}

function renderAllTransactions() {
  phoneWidth();
  return render(createElement(WalletGuideAllTransactions, { initial: {} }));
}

const MONEY = {
  adjustments: null,
  amount: "฿0.00",
  currency: "THB",
  fees: "฿0.00",
  inProgress: null,
  myCashback: null,
  pending: "฿0.00",
  rejected: "฿0.00",
  total: "฿0.00",
  withdrawn: "฿0.00",
};

function renderWalletPage() {
  phoneWidth();
  return render(createElement(WalletGuidePage, { money: MONEY, rows: guideWalletSampleRows(new Date()) }));
}

const slopOf = (el: HTMLElement) => {
  const raw = JSON.parse(el.getAttribute("data-hit-slop") ?? "null") as number | Partial<Record<"bottom" | "left" | "right" | "top", number>> | null;
  const all = typeof raw === "number" ? raw : 0;
  const sides = typeof raw === "object" && raw ? raw : {};
  return { bottom: sides.bottom ?? all, left: sides.left ?? all, right: sides.right ?? all, top: sides.top ?? all };
};

describe("Wallet design guide fixes (preview bug pass, 2026-10-09)", () => {
  beforeAll(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 8, 12)); // the drawing's day
  });
  afterAll(() => vi.useRealTimers());
  afterEach(() => {
    deviceLocale.current = ENGLISH_DEVICE;
    seams.chromeFeatures = {};
    seams.source = "fixtures";
    seams.session = null;
    seams.getSharedMobileApiClient.mockReset();
  });

  it("All transactions > given the member's list is still loading > then it shows the loading state, not 'No transactions this month'", async () => {
    seams.source = "backend";
    renderAllTransactions();
    const loading = await screen.findByRole("progressbar");
    expect(loading.getAttribute("aria-label")).toContain("Loading wallet transactions");
    expect(screen.queryByText("No transactions this month")).toBeNull();
  });

  it("All transactions > given the request fails > then it says the list could not load, with Try again", async () => {
    seams.source = "backend";
    seams.session = { _id: "member-1", access_token: "token-1" };
    const fail = () => Promise.reject(new ApiError("Server error", 500, "SERVER_ERROR"));
    seams.getSharedMobileApiClient.mockResolvedValue({ get: fail, post: fail });
    renderAllTransactions();
    expect(await screen.findByText("We could not load wallet transactions")).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
    expect(screen.queryByText("No transactions this month")).toBeNull();
  });

  it("All transactions > given the member really has no transactions > then the all-time empty state shows", async () => {
    seams.source = "backend";
    seams.session = { _id: "member-1", access_token: "token-1" };
    const none = () => Promise.resolve([]);
    seams.getSharedMobileApiClient.mockResolvedValue({ get: none, post: none });
    renderAllTransactions();
    expect(await screen.findByText("No transactions yet")).toBeTruthy();
    expect(screen.getByText("Your cashback and withdrawals will show here")).toBeTruthy();
    expect(screen.queryByText("No transactions this month")).toBeNull();
  });

  it("month sheet > given a month is tapped and the sheet closed with X > then reopening and OK keep All time on the pill", async () => {
    renderWalletPage();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByText("2025"));
    fireEvent.click(await screen.findByLabelText("Mar 2025"));
    fireEvent.click(screen.getByLabelText("Close"));
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByText("OK"));
    expect((await screen.findByTestId("guide-wallet-month-pill")).textContent).toContain("All time");
    expect(screen.queryByText("March 2025")).toBeNull();
  });

  it("month sheet > given a month was picked > then All time in the sheet brings every transaction back", async () => {
    renderWalletPage();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByLabelText("Oct 2026"));
    fireEvent.click(await screen.findByText("OK"));
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByLabelText("All time, every month"));
    fireEvent.click(await screen.findByText("OK"));
    expect((await screen.findByTestId("guide-wallet-month-pill")).textContent).toContain("All time");
    expect(screen.queryByText("October 2026")).toBeNull();
  });

  it("month sheet > given the app is in Thai > then screen readers hear Thai month names", async () => {
    deviceLocale.current = { languageCode: "th", languageTag: "th-TH" };
    renderWalletPage();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    expect(await screen.findByLabelText("ต.ค. 2026")).toBeTruthy();
    expect(screen.queryByLabelText("Oct 2026")).toBeNull();
  });

  it("Need help > given the market hides missing orders > then 'Report a missing order' is not offered", async () => {
    seams.chromeFeatures = { missing_order: "hidden" };
    renderWalletPage();
    expect(await screen.findByText("Invite friends")).toBeTruthy();
    expect(screen.queryByText("Report a missing order")).toBeNull();
  });

  it("Need help > given the market shows missing orders > then 'Report a missing order' stays", async () => {
    renderWalletPage();
    expect(await screen.findByText("Report a missing order")).toBeTruthy();
  });

  it("month sheet > given the drawn 36-high year chips > then each still answers a 44 touch, without reaching sideways", async () => {
    renderWalletPage();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    for (const year of ["2026", "2025", "2024"]) {
      const chip = (await screen.findByText(year)).closest<HTMLElement>('[role="button"]');
      if (!chip) throw new Error(`no ${year} chip`);
      const slop = slopOf(chip);
      expect(36 + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
      expect(slop.left + slop.right).toBe(0);
    }
  });
});

describe("Wallet design guide · All transactions · status bar", () => {
  it("given a 59pt Dynamic Island > the back row starts below it, not under the clock", () => {
    topInset.top = 59;
    try {
      renderAllTransactions();
      expect(Number.parseFloat(screen.getByTestId("guide-wallet-all-header").style.paddingTop)).toBe(59 + 16);
    } finally {
      topInset.top = 0;
    }
  });
});
