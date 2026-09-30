import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * `/onboarding` wiring (Welcome & Get started brief §4, §9, §10): which
 * experience a shown intro is, where each exit goes, that every exit writes
 * the seen flag, and which onboarding_* events leave for the bus. The screens
 * own what a member sees (onboarding-*-screen.render.test.tsx); the decisions
 * are pure (onboarding-seen.test.ts, welcomeModel.test.ts).
 */
const h = vi.hoisted(() => ({
  shell: "v2" as "legacy" | "v2",
  welcomeV2: "live" as "hidden" | "live",
  golink: "live" as "hidden" | "coming_soon" | "live",
  quest: "live" as "hidden" | "coming_soon" | "live",
  source: "network" as "network" | "persisted" | "seed",
  fetched: false,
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

// The market comes from the signed-out region, pinned here to Thailand
// through the session snapshot so the suite does not depend on the device.
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ market: "TH" }),
}));

vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  const { COMPILED_DEFAULT_APP_CHROME } = await import("@gogocash/contracts");
  return {
    ...actual,
    useSessionAppChromeStatus: () => ({
      chrome: {
        ...COMPILED_DEFAULT_APP_CHROME,
        features: {
          ...COMPILED_DEFAULT_APP_CHROME.features,
          golink: h.golink,
          onboarding: "live",
          quest: h.quest,
          welcome_v2: h.welcomeV2,
        },
      },
      settled: true,
      source: h.source,
      fetched: h.fetched,
    }),
  };
});

vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  trackClientEvent: h.track,
}));

import OnboardingRoute from "../../app/onboarding";
import {
  isLaunchDestinationReady,
  resetLaunchStoreForTests,
} from "@mobile/launch/launchStore";
import { ONBOARDING_EXPERIENCE_WAIT_MS } from "@mobile/onboarding/useOnboardingExperience";
import {
  ONBOARDING_SEEN_STORAGE_KEY,
  setOnboardingSeenStoreForTests,
  type OnboardingSeenStore,
} from "@mobile/onboarding/onboardingSeen";

function fakeStore(): OnboardingSeenStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

function events(name: string): Record<string, unknown>[] {
  return h.track.mock.calls
    .filter(([event]) => event === name)
    .map(([, payload]) => payload as Record<string, unknown>);
}

let store: ReturnType<typeof fakeStore>;

beforeEach(() => {
  h.shell = "v2";
  h.welcomeV2 = "live";
  h.golink = "live";
  h.quest = "live";
  h.source = "network";
  h.fetched = false;
  resetLaunchStoreForTests();
  h.replace.mockClear();
  h.push.mockClear();
  h.track.mockClear();
  store = fakeStore();
  setOnboardingSeenStoreForTests(store);
});

afterEach(() => {
  setOnboardingSeenStoreForTests(null);
  vi.useRealTimers();
});

describe("/onboarding", () => {
  it("given Welcome 2.0 live > then the Welcome shows and onboarding_started names it", () => {
    render(<OnboardingRoute />);
    expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-cta")).toBeNull();
    expect(events("onboarding_started")).toEqual([
      { entry_point: "first_launch", variant: "welcome_v2" },
    ]);
    expect(events("onboarding_step_viewed")).toEqual([
      { step_index: 0, step_name: "hook", total_steps: 3 },
    ]);
  });

  it("given I'm new, sign me up > then the device is marked seen and sign-in opens over Home, tagged welcome_signup (Gojek flow, A2)", async () => {
    render(<OnboardingRoute />);
    expect(screen.getByRole("button", { name: "I'm new, sign me up" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("onboarding-get-started"));
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/"));
    expect(store.map.get(ONBOARDING_SEEN_STORAGE_KEY)).toBe("1");
    expect(events("onboarding_completed")).toEqual([
      { duration_s: 0, steps_skipped: 2, exit_action: "get_started" },
    ]);
    // No guest path from the welcome any more (owner call 2026-09-30, A2).
    await waitFor(() =>
      expect(h.push).toHaveBeenCalledWith({
        pathname: "/login",
        params: { source: "welcome_signup" },
      }),
    );
  });

  it("given the Gojek welcome > then logo, language, slides with dots, Log in, I'm new and the legal line show", () => {
    render(<OnboardingRoute />);
    expect(screen.getByTestId("onboarding-card-hook")).toBeTruthy();
    expect(screen.getByTestId("onboarding-dots")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    expect(screen.getByTestId("auth-v2-legal-notice")).toBeTruthy();
    expect(screen.queryByText("Skip")).toBeNull();
  });

  it("given I already have an account > then sign-in opens over Home, tagged with where it came from", async () => {
    render(<OnboardingRoute />);
    fireEvent.click(screen.getByTestId("onboarding-have-account"));
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/"));
    await waitFor(() =>
      expect(h.push).toHaveBeenCalledWith({
        pathname: "/login",
        params: { source: "have_account" },
      }),
    );
    expect(store.map.get(ONBOARDING_SEEN_STORAGE_KEY)).toBe("1");
    expect(events("onboarding_completed")[0]?.exit_action).toBe("have_account");
  });

  it("given a double tap on an exit > then it navigates and records once", async () => {
    render(<OnboardingRoute />);
    const getStarted = screen.getByTestId("onboarding-get-started");
    fireEvent.click(getStarted);
    fireEvent.click(getStarted);
    fireEvent.click(screen.getByTestId("onboarding-have-account"));
    await waitFor(() => expect(h.replace).toHaveBeenCalledTimes(1));
    expect(events("onboarding_completed")).toHaveLength(1);
  });

  it("given the language chip > then the language and region sheet opens before sign-in", () => {
    render(<OnboardingRoute />);
    expect(screen.queryAllByRole("dialog")).toEqual([]);
    fireEvent.click(screen.getByTestId("onboarding-language"));
    expect(
      screen
        .getAllByRole("dialog")
        .some((node) => node.getAttribute("aria-label") === "Choose language and region"),
    ).toBe(true);
  });

  it("given any market > then the Welcome is the three mascot slides (owner call 2026-09-30)", () => {
    h.golink = "coming_soon";
    render(<OnboardingRoute />);
    for (const id of ["hook", "brands_wall", "rewards"]) {
      expect(screen.getByTestId(`onboarding-card-${id}`)).toBeTruthy();
    }
    expect(screen.queryByTestId("onboarding-card-golink")).toBeNull();
    expect(events("onboarding_step_viewed")[0]?.total_steps).toBe(3);
  });

  it("given quests live or not > then the rewards slide names them only when live", () => {
    const view = render(<OnboardingRoute />);
    expect(screen.getByTestId("onboarding-card-rewards").textContent).toContain(
      "cashback, quests and perks",
    );
    view.unmount();

    h.quest = "coming_soon";
    render(<OnboardingRoute />);
    const rewards = screen.getByTestId("onboarding-card-rewards").textContent;
    expect(rewards).toContain("cashback and perks");
    expect(rewards).not.toMatch(/quest/i);
  });

  it("given Welcome 2.0 flips after the screen opened > then the member keeps the screen they are on", () => {
    const { rerender } = render(<OnboardingRoute />);
    h.welcomeV2 = "hidden";
    rerender(<OnboardingRoute />);
    expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-cta")).toBeNull();
  });

  it("given Welcome 2.0 off in the v2 shell > then today's story shows, with the registry rails and no count", async () => {
    h.welcomeV2 = "hidden";
    render(<OnboardingRoute />);
    expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
    expect(screen.getByTestId("onboarding-skip")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-get-started")).toBeNull();
    expect(screen.getByTestId("onboarding-rail-promptpay")).toBeTruthy();
    expect(screen.getByTestId("onboarding-screen").textContent).not.toMatch(/\d+\+|LINE Pay/);
    expect(events("onboarding_started")[0]?.variant).toBe("story_v2");

    fireEvent.click(screen.getByTestId("onboarding-skip"));
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/"));
    expect(events("onboarding_completed")[0]?.exit_action).toBe("get_started");
    expect(store.map.get(ONBOARDING_SEEN_STORAGE_KEY)).toBe("1");
  });

  it("given Welcome 2.0 off in the legacy shell > then the original intro shows", () => {
    h.welcomeV2 = "hidden";
    h.shell = "legacy";
    render(<OnboardingRoute />);
    expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-slides")).toBeNull();
    expect(screen.getByTestId("onboarding-rail-bank")).toBeTruthy();
    expect(events("onboarding_started")[0]?.variant).toBe("legacy");
  });

  it("given the screen goes away without an exit > then it is recorded as abandoned", () => {
    const { unmount } = render(<OnboardingRoute />);
    act(() => unmount());
    expect(events("onboarding_abandoned")).toEqual([
      { last_step_name: "hook", duration_s: 0, abandon_reason: "left_screen" },
    ]);
  });

  describe("which intro, on a fresh install (the seed settles before app-chrome answers)", () => {
    /*
     * The gate may open /onboarding on the compiled first-run seed (owner
     * decision 7), which only switches `feature.onboarding` on: it cannot know
     * the market's Welcome 2.0 toggle. The choice between today's intro and
     * Welcome 2.0 waits for a network or persisted answer, capped, and shows
     * nothing distinctive meanwhile (the launch overlay covers launch 1).
     */
    it("given the seed then a network answer with Welcome 2.0 live within the cap > then Welcome 2.0 shows, and nothing before it", () => {
      h.source = "seed";
      h.welcomeV2 = "hidden";
      const { rerender } = render(<OnboardingRoute />);
      expect(screen.queryByTestId("onboarding-get-started")).toBeNull();
      expect(screen.queryByTestId("onboarding-cta")).toBeNull();
      expect(screen.queryByTestId("onboarding-screen")).toBeNull();
      expect(events("onboarding_started")).toEqual([]);

      h.source = "network";
      h.welcomeV2 = "live";
      rerender(<OnboardingRoute />);
      expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
      expect(events("onboarding_started")).toEqual([
        { entry_point: "first_launch", variant: "welcome_v2" },
      ]);
    });

    it("given no answer within the cap > then today's intro shows on the seed", () => {
      vi.useFakeTimers();
      h.source = "seed";
      h.welcomeV2 = "hidden";
      render(<OnboardingRoute />);
      act(() => {
        vi.advanceTimersByTime(ONBOARDING_EXPERIENCE_WAIT_MS - 1);
      });
      expect(screen.queryByTestId("onboarding-cta")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
      expect(screen.queryByTestId("onboarding-get-started")).toBeNull();
      expect(events("onboarding_started")[0]?.variant).toBe("story_v2");
    });

    it("given an answer after the cap > then the member keeps today's intro", () => {
      vi.useFakeTimers();
      h.source = "seed";
      h.welcomeV2 = "hidden";
      const { rerender } = render(<OnboardingRoute />);
      act(() => {
        vi.advanceTimersByTime(ONBOARDING_EXPERIENCE_WAIT_MS);
      });
      h.source = "network";
      h.welcomeV2 = "live";
      rerender(<OnboardingRoute />);
      expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
      expect(screen.queryByTestId("onboarding-get-started")).toBeNull();
      expect(events("onboarding_started")).toHaveLength(1);
    });

    it("given a persisted answer > then it decides at once, without the wait", () => {
      h.source = "persisted";
      h.welcomeV2 = "live";
      render(<OnboardingRoute />);
      expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
    });

    it("given the seed and this session's GET already failed (offline fresh install) > today's intro at once, no wait", () => {
      vi.useFakeTimers();
      h.source = "seed";
      h.fetched = true;
      h.welcomeV2 = "hidden";
      render(<OnboardingRoute />);
      // No timer advanced: nothing better is coming, so nothing to wait for.
      expect(screen.getByTestId("onboarding-cta")).toBeTruthy();
      expect(screen.queryByTestId("onboarding-deciding")).toBeNull();
      expect(events("onboarding_started")[0]?.variant).toBe("story_v2");
    });

    it("while the intro is decided > a themed ground fills the screen, never an empty frame", () => {
      h.source = "seed";
      h.welcomeV2 = "hidden";
      render(<OnboardingRoute />);
      const ground = screen.getByTestId("onboarding-deciding");
      expect(ground.getAttribute("style") ?? "").toMatch(/background-color/);
      expect(screen.queryByTestId("onboarding-screen")).toBeNull();
      expect(events("onboarding_started")).toEqual([]);
    });

    it("keeps the wait within the shell hold budget", () => {
      expect(ONBOARDING_EXPERIENCE_WAIT_MS).toBe(1_500);
    });
  });
});

describe("/onboarding and the Launch V2 overlay", () => {
  /*
   * The launch intro reveals as soon as a destination has painted under it.
   * /onboarding is the first-run destination: it reports once the chosen
   * screen's first frame is on screen, and never for the deciding ground.
   */
  const frames = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );

  it("given the chosen screen has painted > the welcome destination is reported", async () => {
    render(<OnboardingRoute />);
    await waitFor(() => expect(isLaunchDestinationReady("welcome")).toBe(true));
  });

  it("given today's intro is the chosen screen > it is reported the same way", async () => {
    h.welcomeV2 = "hidden";
    h.shell = "legacy";
    render(<OnboardingRoute />);
    await waitFor(() => expect(isLaunchDestinationReady("welcome")).toBe(true));
  });

  it("while the intro is decided > nothing is reported (the ground is not a destination)", async () => {
    h.source = "seed";
    h.welcomeV2 = "hidden";
    render(<OnboardingRoute />);
    await act(frames);
    expect(isLaunchDestinationReady("welcome")).toBe(false);
  });
});
