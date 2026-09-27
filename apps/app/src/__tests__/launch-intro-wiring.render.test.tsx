import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { act, screen } from "@testing-library/react";
import { AccessibilityInfo, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Variant A reaches the host the way AppProviders wires it: the intro module is
 * loaded lazily, only in a build whose launch flag is on, and handed to the
 * overlay as `Intro`. A first-run, signed-out launch must then mount the real
 * intro (`launch-intro`) — before this wiring existed nothing passed `Intro`,
 * so variant A could never play.
 */

vi.mock("expo-linking", () => ({
  addEventListener: () => ({ remove: () => {} }),
  getLinkingURL: () => null,
}));
vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: <T extends string>(_key: string, safeDefault: T) => safeDefault,
  useUiFlag: <T,>(_key: string, safeDefault: T) => safeDefault,
}));
const analytics = vi.hoisted(() => ({
  shown: vi.fn(),
  skipped: vi.fn(),
  completed: vi.fn(),
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackLaunchVariantShown: analytics.shown,
  trackLaunchVariantSkipped: analytics.skipped,
  trackLaunchVariantCompleted: analytics.completed,
}));

import { IntroLaunch } from "@mobile/launch/intro/IntroLaunch";
import type { IntroLaunchComponent } from "@mobile/launch/launchContract";
import {
  LaunchOverlay,
  preloadLaunchIntro,
  resetLaunchIntroForTests,
  useLaunchIntro,
} from "@mobile/launch/LaunchOverlay";
import {
  getLaunchSnapshot,
  markLaunchDestinationReady,
  resetLaunchStoreForTests,
} from "@mobile/launch/launchStore";
import {
  INTRO_STARTED_STORAGE_KEY,
  resetLaunchSignalsForTests,
  setLaunchSignalsStoreForTests,
} from "@mobile/launch/launchSignals";
import { setOnboardingSeenStoreForTests } from "@mobile/onboarding/onboardingSeen";
import { resetConsentPromptBlockersForTests } from "@mobile/pdpa/consentPromptBlockers";
import { setReducedMotionForTests } from "@mobile/test-support/reanimatedStub";

const { render } = await vi.importActual<
  typeof import("@testing-library/react")
>("@testing-library/react");

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const originalPlatform = Platform.OS;
const FIRST_RUN = { appReady: false, sessionReady: true, isAuthed: false };
let signalsStore = memoryStore();

/** Exactly AppProviders' wiring: the loaded intro, or undefined, as `Intro`. */
function Host(props: typeof FIRST_RUN) {
  const Intro = useLaunchIntro();
  return <LaunchOverlay {...props} Intro={Intro} />;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "performance",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "1");
  Platform.OS = "ios";
  resetLaunchStoreForTests();
  resetLaunchSignalsForTests();
  resetLaunchIntroForTests();
  resetConsentPromptBlockersForTests();
  setReducedMotionForTests(false);
  signalsStore = memoryStore();
  setLaunchSignalsStoreForTests(signalsStore);
  setOnboardingSeenStoreForTests(memoryStore());
  vi.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  analytics.shown.mockClear();
  analytics.skipped.mockClear();
  analytics.completed.mockClear();
  Platform.OS = originalPlatform;
  setLaunchSignalsStoreForTests(null);
  setOnboardingSeenStoreForTests(null);
  resetLaunchIntroForTests();
  resetLaunchStoreForTests();
});

async function flush() {
  await act(async () => {});
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("Launch V2 intro wiring (AppProviders → LaunchOverlay)", () => {
  it("the lazy loader resolves the real IntroLaunch", async () => {
    await expect(
      preloadLaunchIntro(async () =>
        (await import("@mobile/launch/intro/IntroLaunch")).IntroLaunch,
      ),
    ).resolves.toBe(IntroLaunch);
  });

  it("given the flag on and a first-run signed-out launch > then the real intro mounts", async () => {
    await preloadLaunchIntro(async () => IntroLaunch);
    render(<Host {...FIRST_RUN} />);
    await flush();
    expect(screen.getByTestId("launch-intro")).toBeTruthy();
    expect(signalsStore.data.get(INTRO_STARTED_STORAGE_KEY)).toBe("1");
    expect(analytics.shown).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", reason: "first_run" }),
    );
  });

  it("given the intro module still loading at the decision > then it holds frame 0 and plays the intro once it lands", async () => {
    const load = deferred<IntroLaunchComponent>();
    void preloadLaunchIntro(() => load.promise);
    render(<Host {...FIRST_RUN} />);
    await flush();
    // Decidable as a first run, but the intro is not here yet: frame 0 only,
    // and the one-shot is not spent on a launch that cannot play it.
    expect(screen.queryByTestId("launch-intro")).toBeNull();
    expect(screen.getByTestId("launch-tile")).toBeTruthy();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    expect(getLaunchSnapshot().phase).toBe("deciding");

    await act(async () => load.resolve(IntroLaunch));
    await flush();
    expect(screen.getByTestId("launch-intro")).toBeTruthy();
    expect(analytics.shown).toHaveBeenCalledTimes(1);
  });

  it("given the intro module fails to load > then the first run gets the minimal launch and keeps its one-shot", async () => {
    const load = deferred<IntroLaunchComponent>();
    void preloadLaunchIntro(() => load.promise);
    render(<Host {...FIRST_RUN} />);
    await flush();
    await act(async () => load.reject(new Error("chunk failed")));
    await flush();
    expect(screen.queryByTestId("launch-intro")).toBeNull();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    act(() => markLaunchDestinationReady("welcome"));
    advance(280);
    expect(screen.queryByTestId("launch-overlay")).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", reason: "first_run" }),
    );
  });

  it("given the intro module slower than the 700 ms cap > then minimal, and a late load never flips the launch", async () => {
    const load = deferred<IntroLaunchComponent>();
    void preloadLaunchIntro(() => load.promise);
    render(<Host {...FIRST_RUN} />);
    await flush();
    advance(700);
    await act(async () => load.resolve(IntroLaunch));
    await flush();
    expect(screen.queryByTestId("launch-intro")).toBeNull();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    expect(analytics.shown).not.toHaveBeenCalled();
  });

  it("loads once however often it is asked", async () => {
    const loader = vi.fn(async () => IntroLaunch);
    await Promise.all([preloadLaunchIntro(loader), preloadLaunchIntro(loader)]);
    expect(loader).toHaveBeenCalledTimes(1);
  });
});

describe("AppProviders wiring (source-pinned)", () => {
  const providers = fs.readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../providers/AppProviders.tsx",
    ),
    "utf8",
  );

  it("loads the intro module lazily, and only when the launch flag is on (native)", () => {
    // No static import: a build with the flag off never evaluates variant A.
    expect(providers).not.toMatch(
      /^import[^;]*from "@mobile\/launch\/intro\/IntroLaunch";/m,
    );
    const guarded =
      /if \(launchV2Expected\) \{[\s\S]*?preloadLaunchIntro\([\s\S]*?import\("@mobile\/launch\/intro\/IntroLaunch"\)[\s\S]*?\n\}/.exec(
        providers,
      );
    expect(guarded, "preloadLaunchIntro must sit under the flag").not.toBeNull();
    expect(providers).toMatch(
      /const launchV2Expected = isLaunchV2Enabled\(\) && Platform\.OS !== "web";/,
    );
  });

  it("passes the loaded intro to the overlay as Intro", () => {
    expect(providers).toMatch(/const (\w+) = useLaunchIntro\(\);/);
    const name = /const (\w+) = useLaunchIntro\(\);/.exec(providers)?.[1];
    expect(providers).toMatch(
      new RegExp(`<LaunchOverlay[^>]*Intro=\\{${name}\\}[^>]*/>`),
    );
  });

  it("persists the remote launch-v2 value on every flags load, under the flag", () => {
    expect(providers).toMatch(
      /if \(launchV2Expected\) \{[\s\S]*?startLaunchRemoteFlagSync\(\);[\s\S]*?\n\}/,
    );
  });
});
