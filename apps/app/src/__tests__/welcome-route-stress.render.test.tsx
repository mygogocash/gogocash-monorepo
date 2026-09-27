import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Stress: "You're in" (/welcome, Welcome & Get started D6) under a slow or
 * seed-only /app-chrome answer, double taps on both CTAs, sign-in then an
 * immediate back, and remounts. Same harness shape as
 * welcome-screen.render.test.tsx, with the chrome status's `source` and
 * `fetched` driveable.
 *
 * The one-shot latch is spent on mount, so the route has exactly one chance to
 * decide. It must not decide on the compiled launch seed (appChrome.ts: "a
 * decision that depends on them must not latch on it while a real answer may
 * still arrive"), or a brand-new member is sent to Home and never greeted.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

const h = vi.hoisted(() => ({
  guard: { isAuthed: true, ready: true },
  welcome: "live" as "live" | "hidden",
  settled: true,
  source: "network" as "network" | "persisted" | "seed",
  fetched: true,
  chromeListeners: new Set<() => void>(),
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
  usePathname: () => "/welcome",
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => h.guard,
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ username: "Nok Jaidee" }),
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  const { COMPILED_DEFAULT_APP_CHROME } = await import("@gogocash/contracts");
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useSessionAppChromeStatus: () => {
      // Re-render when the test lands a new chrome answer.
      const [, bump] = React.useState(0);
      React.useEffect(() => {
        const listener = () => bump((n) => n + 1);
        h.chromeListeners.add(listener);
        return () => {
          h.chromeListeners.delete(listener);
        };
      }, []);
      return {
        chrome: {
          ...COMPILED_DEFAULT_APP_CHROME,
          features: { ...COMPILED_DEFAULT_APP_CHROME.features, welcome_v2: h.welcome },
        },
        settled: h.settled,
        source: h.source,
        fetched: h.fetched,
      };
    },
  };
});

import WelcomeRoute from "../../app/welcome";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
} from "@mobile/pdpa/consentPromptBlockers";
import { TAP_GUARD_WINDOW_MS } from "@mobile/screens/v2/auth/useTapGuard";
import {
  resetRouteFocusForTests,
  setRouteFocusedForTests,
} from "@mobile/test-support/routeFocusStub";
import {
  markYoureInDue,
  peekYoureInDue,
  resetYoureInLatchForTests,
} from "@mobile/screens/v2/auth/youreInLatch";

function landChrome(next: Partial<Pick<typeof h, "welcome" | "settled" | "source" | "fetched">>) {
  Object.assign(h, next);
  act(() => {
    for (const listener of [...h.chromeListeners]) listener();
  });
}

beforeEach(() => {
  resetConsentPromptBlockersForTests();
  resetRouteFocusForTests();
  resetYoureInLatchForTests();
  markYoureInDue();
  h.guard = { isAuthed: true, ready: true };
  h.welcome = "live";
  h.settled = true;
  h.source = "network";
  h.fetched = true;
  h.chromeListeners.clear();
  routerReplace.mockReset();
  routerPush.mockReset();
});

describe("You're in under a slow or seed-only /app-chrome answer", () => {
  it("does not decide on the launch seed: waits, then greets when the real answer says live", () => {
    // Launch V2 first run in a launched market: settled at once on the seed,
    // which has only `features.onboarding` on — Welcome 2.0 reads hidden.
    Object.assign(h, { welcome: "hidden", settled: true, source: "seed", fetched: false });
    render(createElement(WelcomeRoute));

    expect(screen.queryByTestId("redirect")).toBeNull();
    expect(screen.getByTestId("welcome-loading")).toBeTruthy();
    expect(peekYoureInDue()).toBe(false);

    landChrome({ welcome: "live", source: "network", fetched: true });
    expect(screen.getByTestId("youre-in-screen")).toBeTruthy();
    expect(screen.queryByTestId("redirect")).toBeNull();
  });

  it("seed, then the GET resolves hidden (or fails offline): Home, once", () => {
    Object.assign(h, { welcome: "hidden", settled: true, source: "seed", fetched: false });
    render(createElement(WelcomeRoute));
    expect(screen.getByTestId("welcome-loading")).toBeTruthy();

    // An offline GET resolves `fetched` with the seed still the answer.
    landChrome({ fetched: true });
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
  });

  it("a persisted last-good answer decides at once (no spinner flash)", () => {
    Object.assign(h, { welcome: "live", settled: true, source: "persisted", fetched: false });
    render(createElement(WelcomeRoute));
    expect(screen.getByTestId("youre-in-screen")).toBeTruthy();
  });

  it("an unsettled market (slow GET, 3-8 s) keeps the loading state and the consent alert held", () => {
    Object.assign(h, { welcome: "hidden", settled: false, source: "seed", fetched: false });
    render(createElement(WelcomeRoute));
    expect(screen.getByTestId("welcome-loading")).toBeTruthy();
    expect(isConsentPromptBlocked()).toBe(true);

    landChrome({ welcome: "live", settled: true, source: "network", fetched: true });
    expect(screen.getByTestId("youre-in-screen")).toBeTruthy();
    expect(isConsentPromptBlocked()).toBe(true);
  });
});

describe("You're in double taps and back", () => {
  it("double tap on Set up how you get paid opens the payout screen once", () => {
    render(createElement(WelcomeRoute));
    const payout = screen.getByRole("button", { name: "Set up how you get paid" });
    fireEvent.click(payout);
    fireEvent.click(payout);
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith("/method/create");
  });

  it("double tap on Start shopping navigates once", () => {
    render(createElement(WelcomeRoute));
    const start = screen.getByRole("button", { name: "Start shopping" });
    fireEvent.click(start);
    fireEvent.click(start);
    expect(routerReplace).toHaveBeenCalledTimes(1);
    expect(routerReplace).toHaveBeenCalledWith("/");
  });

  it("one guard for both CTAs: mashing both inside TAP_GUARD_WINDOW_MS navigates exactly once", () => {
    render(createElement(WelcomeRoute));
    const start = screen.getByRole("button", { name: "Start shopping" });
    const payout = screen.getByRole("button", { name: "Set up how you get paid" });
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(start);
      fireEvent.click(payout);
    }
    // Start shopping (replace) then the payout push would leave the payout
    // screen stacked over Home; the first tap owns the screen's navigation.
    expect(routerReplace.mock.calls.length + routerPush.mock.calls.length).toBe(1);
    expect(routerReplace).toHaveBeenCalledWith("/");
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("Set up how you get paid, then Start shopping inside the window: only the payout screen opens; after the window the other CTA works", () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      render(createElement(WelcomeRoute));
      const start = screen.getByRole("button", { name: "Start shopping" });
      const payout = screen.getByRole("button", { name: "Set up how you get paid" });
      fireEvent.click(payout);
      now += TAP_GUARD_WINDOW_MS - 1;
      fireEvent.click(start);
      expect(routerPush).toHaveBeenCalledTimes(1);
      expect(routerReplace).not.toHaveBeenCalled();

      now += 1;
      fireEvent.click(start);
      expect(routerReplace).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("sign-in then an immediate back (unmount while waiting): latch spent, blocker released, a re-visit goes Home", () => {
    Object.assign(h, { welcome: "hidden", settled: false, source: "seed", fetched: false });
    const first = render(createElement(WelcomeRoute));
    expect(isConsentPromptBlocked()).toBe(true);
    first.unmount();
    expect(isConsentPromptBlocked()).toBe(false);
    expect(peekYoureInDue()).toBe(false);

    Object.assign(h, { welcome: "live", settled: true, source: "network", fetched: true });
    render(createElement(WelcomeRoute));
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
  });

  it("You're in left in the stack under the payout screen stops holding the consent alert until it is focused again", () => {
    const view = render(createElement(WelcomeRoute));
    expect(isConsentPromptBlocked()).toBe(true);
    act(() => setRouteFocusedForTests(false));
    expect(isConsentPromptBlocked()).toBe(false);
    act(() => setRouteFocusedForTests(true));
    expect(isConsentPromptBlocked()).toBe(true);
    view.unmount();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("re-renders while greeting keep the greeting (the latch answer is held per mount)", () => {
    const view = render(createElement(WelcomeRoute));
    for (let i = 0; i < 5; i += 1) view.rerender(createElement(WelcomeRoute));
    expect(screen.getByTestId("youre-in-screen")).toBeTruthy();
  });

  it("a session that is not ready yet waits instead of redirecting", () => {
    h.guard = { isAuthed: false, ready: false };
    render(createElement(WelcomeRoute));
    expect(screen.getByTestId("welcome-loading")).toBeTruthy();
    expect(screen.queryByTestId("redirect")).toBeNull();
  });
});
