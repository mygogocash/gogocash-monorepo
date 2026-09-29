import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Welcome & Get started (D6): "You're in", the one screen a new member sees
 * after sign-up when they had no intent to resume. It tells them they are
 * ready, sends them shopping, and offers payout setup as optional (it is
 * required at first withdrawal, not before the first shop).
 *
 * Only reachable while the market's feature.welcome_v2 is live and a session
 * exists, and only straight after the sign-in that created the account (a
 * one-shot latch CustomerAuthScreen sets). Anything else goes to Home, so a
 * returning member who follows a link or a callbackUrl to /welcome is never
 * greeted as new.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

const h = vi.hoisted(() => ({
  guard: { isAuthed: true, ready: true },
  session: { username: "Nok Jaidee" } as Record<string, unknown> | null,
  welcome: "live" as "live" | "hidden",
  settled: true,
}));

const routerReplace = vi.fn();
const routerPush = vi.fn();
vi.mock("expo-router", async () => ({
  Redirect: ({ href }: { href: string }) =>
    createElement("div", { "data-href": href, "data-testid": "redirect" }),
  // The route scopes its consent-alert hold to focus.
  useFocusEffect: (await import("@mobile/test-support/routeFocusStub"))
    .useFocusEffectStub,
  useRouter: () => ({ back: vi.fn(), push: routerPush, replace: routerReplace }),
  // CustomerRouteState (the loading state) reads the path for its own chrome.
  usePathname: () => "/welcome",
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => h.guard,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => h.session,
}));

vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  const { COMPILED_DEFAULT_APP_CHROME } = await import("@gogocash/contracts");
  return {
    ...actual,
    useSessionAppChromeStatus: () => ({
      chrome: {
        ...COMPILED_DEFAULT_APP_CHROME,
        features: { ...COMPILED_DEFAULT_APP_CHROME.features, welcome_v2: h.welcome },
      },
      settled: h.settled,
    }),
  };
});

import WelcomeRoute from "../../app/welcome";
import {
  captureReferralId,
  consumePendingReferralId,
  resetPendingReferralForTests,
} from "@mobile/auth/pendingReferral";
import {
  resetNameInviterMemoryForTests,
  setNameInviterStoreForTests,
} from "@mobile/referral/nameInviterMemory";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
} from "@mobile/pdpa/consentPromptBlockers";
import { YoureInV2View } from "@mobile/screens/v2/auth/YoureInV2View";
import {
  markYoureInDue,
  peekYoureInDue,
  resetYoureInLatchForTests,
} from "@mobile/screens/v2/auth/youreInLatch";

beforeEach(async () => {
  await resetPendingReferralForTests();
  // A fresh device for "Did a friend invite you?" (never the shared localStorage).
  const stored = new Map<string, string>();
  setNameInviterStoreForTests({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => {
      stored.set(key, value);
    },
  });
  resetNameInviterMemoryForTests();
  resetConsentPromptBlockersForTests();
  resetYoureInLatchForTests();
  // The sign-in that just created this account (CustomerAuthScreen).
  markYoureInDue();
  h.guard = { isAuthed: true, ready: true };
  h.session = { username: "Nok Jaidee" };
  h.welcome = "live";
  h.settled = true;
  routerReplace.mockReset();
  routerPush.mockReset();
});

describe("YoureInV2View", () => {
  it("greets by first name, says they are ready, and leads with Start shopping", () => {
    const onStartShopping = vi.fn();
    const onSetUpPayout = vi.fn();
    render(createElement(YoureInV2View, { firstName: "Nok", onSetUpPayout, onStartShopping }));

    expect(screen.getByTestId("youre-in-screen")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash, Nok" })).toBeTruthy();
    expect(screen.getByText("You're ready to earn cashback.")).toBeTruthy();
    expect(
      screen.getByText("You can add a payout method now or when you first withdraw."),
    ).toBeTruthy();

    const start = screen.getByRole("button", { name: "Start shopping" });
    const payout = screen.getByRole("button", { name: "Set up how you get paid" });
    // Start shopping is the primary action, first in reading order.
    expect(Boolean(start.compareDocumentPosition(payout) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
    fireEvent.click(start);
    expect(onStartShopping).toHaveBeenCalledTimes(1);
    fireEvent.click(payout);
    expect(onSetUpPayout).toHaveBeenCalledTimes(1);
  });

  it("without a usable name, the greeting stands on its own", () => {
    render(
      createElement(YoureInV2View, {
        firstName: undefined,
        onSetUpPayout: vi.fn(),
        onStartShopping: vi.fn(),
      }),
    );
    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash" })).toBeTruthy();
  });

  it("claims nothing untrue: no reward, no amount, no member or brand count", () => {
    render(
      createElement(YoureInV2View, {
        firstName: "Nok",
        onSetUpPayout: vi.fn(),
        onStartShopping: vi.fn(),
      }),
    );
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/reward|bonus|฿|\$|\d{2,}\+|\bmembers\b/i);
  });
});

describe("/welcome route", () => {
  it("renders You're in for a signed-in member with the first word of their name", () => {
    render(createElement(WelcomeRoute));

    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash, Nok" })).toBeTruthy();
    expect(screen.queryByTestId("redirect")).toBeNull();
  });

  it("never greets with a phone number or an email address", () => {
    h.session = { username: "+66812346789" };
    const { unmount } = render(createElement(WelcomeRoute));
    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash" })).toBeTruthy();
    unmount();

    h.session = { username: "nok@example.com" };
    markYoureInDue();
    render(createElement(WelcomeRoute));
    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash" })).toBeTruthy();
  });

  it("Start shopping replaces the screen with Home", () => {
    render(createElement(WelcomeRoute));

    fireEvent.click(screen.getByRole("button", { name: "Start shopping" }));
    expect(routerReplace).toHaveBeenCalledWith("/");
  });

  it("payout setup is pushed so Back returns", () => {
    // Its own mount: both CTAs share one tap guard, so a second CTA right
    // after the first is deliberately ignored (welcome-route-stress).
    render(createElement(WelcomeRoute));

    fireEvent.click(screen.getByRole("button", { name: "Set up how you get paid" }));
    expect(routerPush).toHaveBeenCalledWith("/method/create");
  });

  it("a returning member who reaches /welcome by a link or callbackUrl goes to Home", () => {
    resetYoureInLatchForTests();
    render(createElement(WelcomeRoute));

    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
    expect(screen.queryByTestId("youre-in-screen")).toBeNull();
  });

  it("greets once: the latch is spent, so a second visit goes to Home", () => {
    const first = render(createElement(WelcomeRoute));
    expect(screen.getByTestId("youre-in-screen")).toBeTruthy();
    expect(peekYoureInDue()).toBe(false);
    first.unmount();

    render(createElement(WelcomeRoute));
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
  });

  it("holds the first-run consent alert while it is on screen", () => {
    const view = render(createElement(WelcomeRoute));
    expect(isConsentPromptBlocked()).toBe(true);
    view.unmount();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("a signed-out visitor goes to Home", () => {
    h.guard = { isAuthed: false, ready: true };
    render(createElement(WelcomeRoute));

    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
    expect(screen.queryByTestId("youre-in-screen")).toBeNull();
  });

  it("with welcome_v2 hidden for the market it goes to Home", () => {
    h.welcome = "hidden";
    render(createElement(WelcomeRoute));

    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
  });

  it("waits (no flash of either answer) while the session or the chrome is unresolved", () => {
    h.guard = { isAuthed: false, ready: false };
    const { unmount } = render(createElement(WelcomeRoute));
    expect(screen.getByTestId("welcome-loading")).toBeTruthy();
    expect(screen.queryByTestId("redirect")).toBeNull();
    unmount();

    h.guard = { isAuthed: true, ready: true };
    h.welcome = "hidden";
    h.settled = false;
    markYoureInDue();
    render(createElement(WelcomeRoute));
    expect(screen.getByTestId("welcome-loading")).toBeTruthy();
  });

  it("a new member who came without an invite link is asked who invited them (skippable)", async () => {
    render(createElement(WelcomeRoute));

    expect(await screen.findByTestId("name-inviter-card")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Did a friend invite you?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skip" })).toBeTruthy();
    // The primary action is still there, and still Start shopping.
    expect(screen.getByRole("button", { name: "Start shopping" })).toBeTruthy();
  });

  it("a new member whose signup spent an invite link's referral is not asked again", async () => {
    // What CustomerAuthScreen does for an is_new_user signup that sent referral_id.
    expect(captureReferralId("ABC234")).toBe(true);
    await expect(consumePendingReferralId()).resolves.toBe("ABC234");

    render(createElement(WelcomeRoute));
    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash, Nok" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("name-inviter-card")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("name-inviter-card")).toBeNull();
  });
});
