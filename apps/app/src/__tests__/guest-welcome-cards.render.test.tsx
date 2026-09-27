import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Welcome & Get started §4.2 (owner 2026-09-27): guest Home shows value first.
 * A "New here?" card for guests who have never signed in on this device, and a
 * dismissible "How cashback works" card that replays W2 in a sheet. Both sit
 * behind app-chrome `feature.welcome_v2`. No reward (D3), no count (D4), and
 * only the market's real payout rails (D5).
 *
 * "New here?" takes the plain "Sign in to see your cashback" strip's place
 * (HomeCashbackSummary) for a guest who has never signed in; the replay also
 * lives in Account > Help (HowYouEarnSheet, reused by the Me screen).
 */

const h = vi.hoisted(() => ({
  welcomeV2: "live" as "live" | "hidden",
  authReady: true,
  authed: false,
  market: "TH",
  push: vi.fn(),
  store: new Map<string, string>(),
  events: [] as Array<[string, Record<string, unknown>]>,
}));

vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  trackClientEvent: (name: string, props: Record<string, unknown>) => {
    h.events.push([name, props]);
  },
}));

vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    navigate: vi.fn(),
    push: h.push,
    replace: vi.fn(),
  }),
}));
vi.mock("@mobile/navigation/appChrome", () => ({
  useSessionAppChrome: () => ({ features: { welcome_v2: h.welcomeV2 } }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: h.authReady, isAuthed: h.authed }),
}));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => h.market,
}));

import { isConsentPromptBlocked } from "@mobile/pdpa/consentPromptBlockers";
import { HomeCashbackSummary } from "@mobile/screens/home/HomeCashbackSummary";
import {
  GUEST_WELCOME_STORAGE_KEY,
  GuestWelcomeCards,
  HowYouEarnSheet,
  resetGuestWelcomeCardsForTests,
} from "@mobile/screens/v2/home/GuestWelcomeCards";

async function flush() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

async function mount() {
  const view = render(<GuestWelcomeCards />);
  await flush();
  return view;
}

/** Home's guest stack: the cashback strip slot, then the cards below the launcher. */
async function mountGuestHome() {
  const view = render(
    <>
      <HomeCashbackSummary />
      <GuestWelcomeCards />
    </>,
  );
  await flush();
  return view;
}

beforeEach(() => {
  h.welcomeV2 = "live";
  h.authReady = true;
  h.authed = false;
  h.market = "TH";
  h.push.mockClear();
  h.store.clear();
  h.events = [];
  resetGuestWelcomeCardsForTests({
    getItem: (key) => h.store.get(key) ?? null,
    setItem: (key, value) => {
      h.store.set(key, value);
    },
  });
});

describe("guest Welcome cards on Home", () => {
  it("renders nothing while Welcome 2.0 is off for the market", async () => {
    h.welcomeV2 = "hidden";
    const { container } = await mount();
    expect(container.textContent).toBe("");
  });

  it("renders nothing for a signed-in member, and remembers this device has signed in", async () => {
    h.authed = true;
    const { container } = await mount();
    expect(container.textContent).toBe("");
    expect(JSON.parse(h.store.get(GUEST_WELCOME_STORAGE_KEY) ?? "{}")).toMatchObject({
      signedInOnce: true,
    });
  });

  it("renders nothing until the session is known", async () => {
    h.authReady = false;
    const { container } = await mount();
    expect(container.textContent).toBe("");
  });

  it("invites a first-time guest to sign up, with no reward or amount", async () => {
    const { container } = await mountGuestHome();
    expect(screen.getByText("New here?")).toBeTruthy();
    expect(screen.getByText("Earn cashback on your first order")).toBeTruthy();
    const cta = screen.getByRole("button", { name: "Sign up free" });
    fireEvent.click(cta);
    // `source` attributes signup_started to this card; no callback, so the
    // default post-login path decides (resume or You're in).
    expect(h.push).toHaveBeenCalledWith({ pathname: "/login", params: { source: "home_card" } });
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/฿|\$|220|bonus|reward/i);
  });

  it("New here? replaces the Sign in to see your cashback strip for a guest who never signed in", async () => {
    await mountGuestHome();
    expect(screen.getAllByText("New here?")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Sign in to see your cashback" })).toBeNull();
    expect(screen.getByText("How cashback works")).toBeTruthy();
  });

  it("a guest who has signed in on this device before gets the strip back, not New here?", async () => {
    h.store.set(GUEST_WELCOME_STORAGE_KEY, JSON.stringify({ signedInOnce: true }));
    await mountGuestHome();
    expect(screen.getByRole("button", { name: "Sign in to see your cashback" })).toBeTruthy();
    expect(screen.queryByText("New here?")).toBeNull();
  });

  it("keeps today's strip, and no New here?, while Welcome 2.0 is off", async () => {
    h.welcomeV2 = "hidden";
    await mountGuestHome();
    expect(screen.getByRole("button", { name: "Sign in to see your cashback" })).toBeTruthy();
    expect(screen.queryByText("New here?")).toBeNull();
  });

  it("does not greet a returning guest as new, but still offers How cashback works", async () => {
    h.store.set(GUEST_WELCOME_STORAGE_KEY, JSON.stringify({ signedInOnce: true }));
    await mount();
    expect(screen.queryByText("New here?")).toBeNull();
    expect(screen.getByText("How cashback works")).toBeTruthy();
  });

  it("replays How you earn in a sheet with Thailand's real payout rails", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "How cashback works" }));
    await flush();
    expect(h.events).toContainEqual([
      "onboarding_started",
      { entry_point: "replay", variant: "welcome_v2" },
    ]);
    // The same timeline as Welcome's W2 slide, not a copy of it.
    expect(screen.getByTestId("home-v2-guest-how-steps")).toBeTruthy();
    expect(screen.getByText("How you earn")).toBeTruthy();
    expect(screen.getByText("Tap Shop Now on a brand.")).toBeTruthy();
    expect(screen.getByText("Buy as usual in the store's app or site.")).toBeTruthy();
    expect(screen.getByText("We track your cashback, then confirm it.")).toBeTruthy();
    expect(
      screen.getByText("Withdraw to a bank account, PromptPay or a crypto wallet."),
    ).toBeTruthy();
    expect(screen.getByText("Why is it free?")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toMatch(/LINE Pay/);
    // The OS consent alert waits instead of landing on the open sheet.
    expect(isConsentPromptBlocked()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await flush();
    expect(screen.queryByText("How you earn")).toBeNull();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("uses crypto only for a crypto-only market", async () => {
    h.market = "VN";
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "How cashback works" }));
    await flush();
    expect(screen.getByText("Withdraw to a crypto wallet.")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toMatch(/PromptPay|bank account/);
  });

  it("omits the rails line for a market with no payout rails", async () => {
    h.market = "SEA";
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "How cashback works" }));
    await flush();
    expect(screen.getByText("How you earn")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toMatch(/Withdraw to/);
  });

  it("hides How cashback works for good once dismissed", async () => {
    const first = await mountGuestHome();
    fireEvent.click(screen.getByRole("button", { name: "Hide this card" }));
    await flush();
    expect(screen.queryByText("How cashback works")).toBeNull();
    first.unmount();

    await mountGuestHome();
    expect(screen.queryByText("How cashback works")).toBeNull();
    // The sign-up card is separate and stays.
    expect(screen.getByText("New here?")).toBeTruthy();
  });

  it("survives storage that throws", async () => {
    resetGuestWelcomeCardsForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await mountGuestHome();
    expect(screen.getByText("New here?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide this card" }));
    await flush();
    expect(screen.queryByText("How cashback works")).toBeNull();
  });
});

describe("HowYouEarnSheet (the replay, also opened from Account > Help)", () => {
  it("renders the W2 timeline with the market's rails and closes", async () => {
    const onClose = vi.fn();
    render(<HowYouEarnSheet onClose={onClose} visible />);
    await flush();
    expect(screen.getByText("How you earn")).toBeTruthy();
    expect(screen.getByTestId("home-v2-guest-how-steps")).toBeTruthy();
    expect(
      screen.getByText("Withdraw to a bank account, PromptPay or a crypto wallet."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders nothing while closed", () => {
    const { container } = render(<HowYouEarnSheet onClose={vi.fn()} visible={false} />);
    expect(container.textContent).toBe("");
  });
});
