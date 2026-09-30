import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * `/onboarding` stress, end to end through the REAL app-chrome module: slow
 * (3-8 s), failing, offline and malformed /app-chrome answers on a fresh
 * install, a region change mid-Welcome, double taps on every exit and a
 * device store that is slow or never answers. The contract: the member never
 * sees an empty frame, the intro is chosen once and never swapped under
 * them, every exit navigates exactly once, and each onboarding_* event
 * leaves once.
 */
const h = vi.hoisted(() => ({
  shell: "v2" as "legacy" | "v2",
  market: "TH",
  replace: vi.fn(),
  push: vi.fn(),
  track: vi.fn(),
}));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const router = { ...(actual.router as object), push: h.push, replace: h.replace };
  return { ...actual, router, useRouter: () => router };
});

vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));

vi.mock("@mobile/navigation/CustomerShellProvider", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCustomerShellVariant: () => h.shell,
}));

// The market app-chrome is keyed by: the session's, else the region. A
// region change mid-Welcome moves it the same way.
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ market: h.market }),
}));

vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  trackClientEvent: h.track,
}));

import OnboardingRoute from "../../app/onboarding";
import {
  isLaunchDestinationReady,
  resetLaunchStoreForTests,
} from "@mobile/launch/launchStore";
import {
  resetAppChromeCacheForTests,
  setAppChromeCacheStoreForTests,
} from "@mobile/navigation/appChrome";
import { ONBOARDING_EXPERIENCE_WAIT_MS } from "@mobile/onboarding/useOnboardingExperience";
import {
  ONBOARDING_SEEN_STORAGE_KEY,
  readOnboardingSeen,
  setOnboardingSeenStoreForTests,
  type OnboardingSeenStore,
} from "@mobile/onboarding/onboardingSeen";

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

function events(name: string): Record<string, unknown>[] {
  return h.track.mock.calls
    .filter(([event]) => event === name)
    .map(([, payload]) => payload as Record<string, unknown>);
}

const ok = (payload: unknown) =>
  ({ ok: true, status: 200, json: async () => payload }) as unknown as Response;

const WELCOME_LIVE = {
  market: "TH",
  features: { onboarding: "live", welcome_v2: "live", golink: "live" },
};

/** A GET that answers `response` after `ms`, like a slow network. */
function slowFetch(ms: number, response: () => Response) {
  return vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(response()), ms);
      }),
  );
}

let seen: OnboardingSeenStore & { data: Map<string, string> };

beforeEach(() => {
  // The render harness runs react-native-web with LocaleProvider resolving
  // synchronously; the route only reads the chrome status's source and
  // `fetched`, which behave the same on every platform.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "1");
  h.shell = "v2";
  h.market = "TH";
  h.replace.mockClear();
  h.push.mockClear();
  h.track.mockClear();
  resetLaunchStoreForTests();
  resetAppChromeCacheForTests();
  setAppChromeCacheStoreForTests(memoryStore());
  seen = memoryStore();
  setOnboardingSeenStoreForTests(seen);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setAppChromeCacheStoreForTests(null);
  resetAppChromeCacheForTests();
  setOnboardingSeenStoreForTests(null);
});

function useFakeClock() {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "Date",
      "performance",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function deciding() {
  return screen.queryByTestId("onboarding-deciding");
}

describe("stress: /app-chrome misbehaving on a fresh install", () => {
  it.each([3_000, 8_000])(
    "a %i ms answer > brand ground until the cap, then today's intro, and the late answer never swaps it",
    async (ms) => {
      useFakeClock();
      vi.stubGlobal("fetch", slowFetch(ms, () => ok(WELCOME_LIVE)));
      render(<OnboardingRoute />);
      await advance(0);
      expect(deciding()).not.toBeNull();
      expect(screen.queryByTestId("onboarding-screen")).toBeNull();
      await advance(ONBOARDING_EXPERIENCE_WAIT_MS - 10);
      expect(deciding()).not.toBeNull();
      await advance(10);
      expect(deciding()).toBeNull();
      expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
      await advance(ms + 1_000);
      expect(screen.queryByTestId("onboarding-get-started")).toBeNull();
      expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
      expect(events("onboarding_started")).toEqual([
        { entry_point: "first_launch", variant: "story_v2" },
      ]);
    },
  );

  it("an answer inside the cap > Welcome 2.0, with nothing distinctive before it", async () => {
    useFakeClock();
    vi.stubGlobal("fetch", slowFetch(600, () => ok(WELCOME_LIVE)));
    render(<OnboardingRoute />);
    await advance(0);
    expect(deciding()).not.toBeNull();
    await advance(600);
    expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
    expect(events("onboarding_started")).toHaveLength(1);
  });

  it.each([
    ["a 500", async () => ({ ok: false, status: 500, json: async () => ({}) }) as unknown as Response],
    ["offline", async () => {
      throw new TypeError("Network request failed");
    }],
    ["a body that is not JSON", async () =>
      ({ ok: true, status: 200, json: async () => {
        throw new SyntaxError("Unexpected token <");
      } }) as unknown as Response],
    ["null", async () => ok(null)],
    ["an array", async () => ok([])],
    ["features as a string", async () => ok({ market: "TH", features: "live" })],
    ["a tampered bare shell string", async () => ok({ market: "TH", customer: "v2" })],
  ])("%s > today's intro at once, never Welcome 2.0, no 1.5 s wait", async (_label, fetchImpl) => {
    useFakeClock();
    vi.stubGlobal("fetch", vi.fn(fetchImpl));
    render(<OnboardingRoute />);
    await advance(0);
    expect(deciding()).toBeNull();
    expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-get-started")).toBeNull();
    expect(events("onboarding_started")).toHaveLength(1);
  });

  it("the chosen screen reports the welcome destination; the ground never does", async () => {
    useFakeClock();
    vi.stubGlobal("fetch", slowFetch(5_000, () => ok(WELCOME_LIVE)));
    render(<OnboardingRoute />);
    await advance(100);
    expect(isLaunchDestinationReady("welcome")).toBe(false);
    await advance(ONBOARDING_EXPERIENCE_WAIT_MS);
    // One frame after the chosen screen's first commit.
    await advance(50);
    expect(isLaunchDestinationReady("welcome")).toBe(true);
  });
});

describe("stress: region change mid-Welcome", () => {
  it("keeps the screen and the telemetry session; the slides follow the new market", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        ok(
          url.includes("market=VN")
            ? { market: "VN", features: { onboarding: "live", welcome_v2: "hidden", golink: "coming_soon" } }
            : WELCOME_LIVE,
        ),
      ),
    );
    const view = render(<OnboardingRoute />);
    await waitFor(() => expect(screen.getByTestId("onboarding-get-started")).toBeTruthy());
    // Thailand's brands slide rings real Thai partners; Vietnam has no
    // authored set, so its ring is empty rather than borrowing Thai brands.
    expect(screen.getByTestId("onboarding-logo-shopee")).toBeTruthy();

    h.market = "VN";
    view.rerender(<OnboardingRoute />);
    await waitFor(() => expect(screen.queryByTestId("onboarding-logo-shopee")).toBeNull());
    expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
    expect(events("onboarding_started")).toHaveLength(1);
    expect(events("onboarding_abandoned")).toEqual([]);
  });
});

describe("stress: exits", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(WELCOME_LIVE)));
  });

  it("a burst of taps on every exit > one navigation, one completed event, one sign-in push at most", async () => {
    render(<OnboardingRoute />);
    await waitFor(() => expect(screen.getByTestId("onboarding-have-account")).toBeTruthy());
    const haveAccount = screen.getByTestId("onboarding-have-account");
    const getStarted = screen.getByTestId("onboarding-get-started");
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(haveAccount);
      fireEvent.click(getStarted);
    }
    await waitFor(() => expect(h.push).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.replace).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(events("onboarding_completed")).toHaveLength(1);
    expect(events("onboarding_completed")[0]?.exit_action).toBe("have_account");
  });

  it("a slow device store > the exit still lands once the write finishes, and Home reads seen", async () => {
    let finishWrite: () => void = () => {};
    const setItem = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );
    setOnboardingSeenStoreForTests({ getItem: () => null, setItem });
    render(<OnboardingRoute />);
    await waitFor(() => expect(screen.getByTestId("onboarding-get-started")).toBeTruthy());
    fireEvent.click(screen.getByTestId("onboarding-get-started"));
    await waitFor(() => expect(setItem).toHaveBeenCalledTimes(1));
    await act(async () => finishWrite());
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/"));
    expect(await readOnboardingSeen()).toBe(true);
  });

  it("a device store that never answers > the exit still navigates (the in-memory latch already says seen)", async () => {
    setOnboardingSeenStoreForTests({
      getItem: () => null,
      setItem: () => new Promise<void>(() => {}),
    });
    render(<OnboardingRoute />);
    await waitFor(() => expect(screen.getByTestId("onboarding-get-started")).toBeTruthy());
    fireEvent.click(screen.getByTestId("onboarding-get-started"));
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/"), { timeout: 1_500 });
    expect(await readOnboardingSeen()).toBe(true);
    expect(events("onboarding_completed")).toHaveLength(1);
  });

  it("a store that throws on write > the exit still navigates once", async () => {
    setOnboardingSeenStoreForTests({
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    render(<OnboardingRoute />);
    await waitFor(() => expect(screen.getByTestId("onboarding-get-started")).toBeTruthy());
    fireEvent.click(screen.getByTestId("onboarding-get-started"));
    fireEvent.click(screen.getByTestId("onboarding-get-started"));
    await waitFor(() => expect(h.replace).toHaveBeenCalledTimes(1));
    expect(seen.data.has(ONBOARDING_SEEN_STORAGE_KEY)).toBe(false);
  });
});
