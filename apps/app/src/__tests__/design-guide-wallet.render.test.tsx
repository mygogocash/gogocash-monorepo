import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { VALUE_CHANGED_MIN_GAP_MS } from "@mobile/lib/hapticThrottle";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet";
});

// Same seams as customer-wallet.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
const push = vi.fn();
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => false, navigate: vi.fn(), push, replace: vi.fn() }),
}));

const haptics = vi.hoisted(() => ({
  moment: vi.fn(async (_kind: string) => {}),
}));
vi.mock("@mobile/lib/haptics", () => ({ haptics }));

// The icon stub drops colour; this one writes it onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await vi.importActual<typeof import("react-native")>("react-native");
  const Ticket = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-ticket" });
  return { ...actual, Ticket };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

function renderWallet() {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390, writable: true });
  act(() => window.dispatchEvent(new Event("resize")));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, null, createElement(CustomerWalletScreen))),
  );
}

describe("Wallet from the design guide (owner approved, 2026-10-08; flow 1 month pill)", () => {
  beforeAll(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 8, 12)); // the drawing's day
  });
  afterAll(() => vi.useRealTimers());

  it("page > given the fixture build > then the title is 22, the pill says All time and 5 of all 10 rows show with View more", async () => {
    // Owner, 2026-10-22: open on every transaction, not this month alone.
    renderWallet();
    const title = await screen.findByTestId("guide-wallet-title");
    expect(title.textContent).toBe("Wallet");
    expect(getComputedStyle(title).fontSize).toBe("22px");
    expect(screen.getByText("All time")).toBeTruthy();
    expect(screen.getAllByTestId("guide-wallet-row")).toHaveLength(5);
    expect(screen.getByText("(10 items)")).toBeTruthy();
  });

  it("coupon row > given its ticket marker > then the icon is ink like its words (owner: icon and label one colour, 2026-10-15)", async () => {
    renderWallet();
    const row = await screen.findByRole("button", { name: "Use a withdrawal coupon code" });
    expect(within(row).getByTestId("icon-ticket").getAttribute("data-color")).toBe("#1F2421");
  });

  it("row > given a tap on a cashback row > then its detail sheet lists type, date, brand, product and the copyable ID", async () => {
    renderWallet();
    fireEvent.click((await screen.findAllByTestId("guide-wallet-row"))[0] as HTMLElement);
    const sheet = await screen.findByTestId("guide-wallet-detail");
    expect(within(sheet).getByText("Glow Theory")).toBeTruthy();
    expect(within(sheet).getByText("Vitamin C Serum 30ml")).toBeTruthy();
    expect(within(sheet).getByText("799865501")).toBeTruthy();
    expect(within(sheet).getByText("Oct 8, 2026")).toBeTruthy();
  });

  it("month pill > given September is picked and OK pressed > then the pill reads September 2026 and its 2 rows show without View more", async () => {
    renderWallet();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByLabelText("Sep 2026"));
    fireEvent.click(screen.getByText("OK"));
    expect(await screen.findByText("September 2026")).toBeTruthy();
    expect(screen.getAllByTestId("guide-wallet-row")).toHaveLength(2);
    expect(screen.queryByText("(2 items)")).toBeNull();
  });

  it("month pill > given a month with nothing > then the empty state asks to try another month", async () => {
    renderWallet();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByLabelText("Jul 2026"));
    fireEvent.click(screen.getByText("OK"));
    expect(await screen.findByText("No transactions this month")).toBeTruthy();
    expect(screen.getByText("Try another month")).toBeTruthy();
  });

  it("month sheet > given a chip that changes the choice > then it ticks valueChanged, and a chip already on is silent", async () => {
    // Haptic language (owner, 2026-10-22): a value the member changed ticks; nothing changed, nothing felt.
    renderWallet();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    haptics.moment.mockClear();
    fireEvent.click(await screen.findByLabelText("All time, every month"));
    expect(haptics.moment).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Sep 2026"));
    expect(haptics.moment.mock.calls).toEqual([["valueChanged"]]);
    fireEvent.click(screen.getByLabelText("Sep 2026"));
    fireEvent.click(screen.getByText("2026"));
    expect(haptics.moment).toHaveBeenCalledTimes(1);
    // A second deliberate tap, not part of a burst the tick limit holds back.
    const later = Date.now() + VALUE_CHANGED_MIN_GAP_MS;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    fireEvent.click(screen.getByLabelText("All time, every month"));
    clock.mockRestore();
    expect(haptics.moment.mock.calls).toEqual([["valueChanged"], ["valueChanged"]]);
  });

  it("month sheet > given a future month > then it cannot be picked", async () => {
    renderWallet();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    const november = await screen.findByLabelText("Nov 2026");
    expect(november.getAttribute("aria-disabled")).toBe("true");
  });

  it("View more > given All time > then it opens the full list on All time (no month in the link)", async () => {
    renderWallet();
    fireEvent.click(await screen.findByText("(10 items)"));
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/wallet/transactions", params: { q: "", tab: "all" } }));
  });

  it("View more > given October picked with its 8 rows > then it opens the full list with the same month", async () => {
    renderWallet();
    fireEvent.click(await screen.findByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByLabelText("Oct 2026"));
    fireEvent.click(screen.getByText("OK"));
    fireEvent.click(await screen.findByText("(8 items)"));
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/wallet/transactions", params: expect.objectContaining({ month: "9", year: "2026" }) }));
  });
});
