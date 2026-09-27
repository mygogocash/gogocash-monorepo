import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Stress: guest Home's Welcome cards (§4.2) under double taps, open/close
 * churn, a market flip while the sheet is up, and sign-in while mounted. Same
 * harness as guest-welcome-cards.render.test.tsx.
 *
 * - One tap is one `onboarding_started {entry_point: replay}`: a second tap
 *   that lands on the card before the sheet covers it must not count again.
 * - "Sign up free" opens sign-in once. expo-router 58's `push` always pushes,
 *   so a double tap would stack two /login screens — and the one left behind
 *   after sign-in keeps reporting to the consent blockers, holding the consent
 *   alert and the push pre-prompt for the rest of the session.
 * - The sheet reports to the consent blockers only while it is open.
 */

const h = vi.hoisted(() => ({
  welcomeV2: "live" as "live" | "hidden",
  authReady: true,
  authed: false,
  push: vi.fn(),
  store: new Map<string, string>(),
  events: [] as Array<[string, Record<string, unknown>]>,
  listeners: new Set<() => void>(),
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
vi.mock("@mobile/navigation/appChrome", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    useSessionAppChrome: () => {
      const [, bump] = React.useState(0);
      React.useEffect(() => {
        const listener = () => bump((n) => n + 1);
        h.listeners.add(listener);
        return () => {
          h.listeners.delete(listener);
        };
      }, []);
      return { features: { welcome_v2: h.welcomeV2 } };
    },
  };
});
vi.mock("@mobile/auth/useAuthGuardSession", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    useAuthGuardSession: () => {
      const [, bump] = React.useState(0);
      React.useEffect(() => {
        const listener = () => bump((n) => n + 1);
        h.listeners.add(listener);
        return () => {
          h.listeners.delete(listener);
        };
      }, []);
      return { ready: h.authReady, isAuthed: h.authed };
    },
  };
});
vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => "TH",
}));

import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
} from "@mobile/pdpa/consentPromptBlockers";
import {
  GUEST_WELCOME_STORAGE_KEY,
  GuestNewHereCard,
  GuestWelcomeCards,
  resetGuestWelcomeCardsForTests,
} from "@mobile/screens/v2/home/GuestWelcomeCards";

async function flush() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

function notify(next: Partial<Pick<typeof h, "welcomeV2" | "authed" | "authReady">>) {
  Object.assign(h, next);
  act(() => {
    for (const listener of [...h.listeners]) listener();
  });
}

function replays() {
  return h.events.filter(([name]) => name === "onboarding_started");
}

beforeEach(() => {
  h.welcomeV2 = "live";
  h.authReady = true;
  h.authed = false;
  h.push.mockClear();
  h.store.clear();
  h.events = [];
  h.listeners.clear();
  resetConsentPromptBlockersForTests();
  resetGuestWelcomeCardsForTests({
    getItem: (key) => h.store.get(key) ?? null,
    setItem: (key, value) => {
      h.store.set(key, value);
    },
  });
});

describe("guest Welcome cards under stress", () => {
  it("double tap on How cashback works: one sheet, one onboarding_started", async () => {
    render(<GuestWelcomeCards />);
    await flush();
    const open = screen.getByTestId("home-v2-guest-how-open");
    fireEvent.click(open);
    fireEvent.click(open);

    expect(screen.getAllByTestId("home-v2-guest-how-sheet")).toHaveLength(1);
    expect(replays()).toHaveLength(1);
    expect(isConsentPromptBlocked()).toBe(true);
  });

  it("open/close five times: five replays, one per open, and the blocker ends released", async () => {
    render(<GuestWelcomeCards />);
    await flush();
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByTestId("home-v2-guest-how-open"));
      expect(isConsentPromptBlocked()).toBe(true);
      fireEvent.click(screen.getByTestId("home-v2-guest-how-close"));
      expect(isConsentPromptBlocked()).toBe(false);
    }
    expect(replays()).toHaveLength(5);
    expect(screen.queryByTestId("home-v2-guest-how-sheet")).toBeNull();
  });

  it("double tap on Sign up free opens sign-in once", () => {
    render(<GuestNewHereCard />);
    const cta = screen.getByTestId("home-v2-guest-sign-up");
    fireEvent.click(cta);
    fireEvent.click(cta);
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledWith({ pathname: "/login", params: { source: "home_card" } });
  });

  it("Sign up free works again once the member is back (the guard is a short window, not a latch)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      render(<GuestNewHereCard />);
      const cta = screen.getByTestId("home-v2-guest-sign-up");
      fireEvent.click(cta);
      vi.setSystemTime(Date.now() + 5_000);
      fireEvent.click(cta);
      expect(h.push).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the market flips Welcome 2.0 off while the sheet is open: the sheet goes and releases the consent alert", async () => {
    render(<GuestWelcomeCards />);
    await flush();
    fireEvent.click(screen.getByTestId("home-v2-guest-how-open"));
    expect(isConsentPromptBlocked()).toBe(true);

    notify({ welcomeV2: "hidden" });
    expect(screen.queryByTestId("home-v2-guest-how-sheet")).toBeNull();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("signing in while the cards are up removes them and remembers the device, releasing the blocker", async () => {
    render(<GuestWelcomeCards />);
    await flush();
    fireEvent.click(screen.getByTestId("home-v2-guest-how-open"));

    notify({ authed: true });
    await flush();
    expect(screen.queryByTestId("home-v2-guest-welcome")).toBeNull();
    expect(isConsentPromptBlocked()).toBe(false);
    expect(JSON.parse(h.store.get(GUEST_WELCOME_STORAGE_KEY) ?? "{}").signedInOnce).toBe(true);
  });

  it("double tap on Hide this card writes the dismissal once and never throws", async () => {
    const setItem = vi.fn((key: string, value: string) => {
      h.store.set(key, value);
    });
    resetGuestWelcomeCardsForTests({ getItem: (key) => h.store.get(key) ?? null, setItem });
    render(<GuestWelcomeCards />);
    await flush();
    const hide = screen.getByTestId("home-v2-guest-how-hide");
    fireEvent.click(hide);
    expect(screen.queryByTestId("home-v2-guest-how")).toBeNull();
    await flush();
    expect(JSON.parse(h.store.get(GUEST_WELCOME_STORAGE_KEY) ?? "{}").howDismissed).toBe(true);
  });

  it("a broken device store still honours a dismissal this session", async () => {
    resetGuestWelcomeCardsForTests({
      getItem: () => {
        throw new Error("storage unavailable");
      },
      setItem: () => {
        throw new Error("storage unavailable");
      },
    });
    const first = render(<GuestWelcomeCards />);
    await flush();
    fireEvent.click(screen.getByTestId("home-v2-guest-how-hide"));
    await flush();
    first.unmount();

    render(<GuestWelcomeCards />);
    await flush();
    expect(screen.queryByTestId("home-v2-guest-how")).toBeNull();
  });
});
