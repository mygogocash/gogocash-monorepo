import { act, screen } from "@testing-library/react";
import { AccessibilityInfo, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * End to end through the real host: LaunchOverlay decides a first run, mounts
 * the real IntroLaunch (what AppProviders will pass as `Intro`), the Welcome
 * screen paints underneath, the intro reveals, the host reports and unmounts.
 * Only the device edges are faked: linking, the PostHog flag cache, storage,
 * analytics transport and time.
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
import { INTRO_DEADLINE_MARGIN_MS } from "@mobile/launch/intro/introTimeline";
import { LaunchOverlay } from "@mobile/launch/LaunchOverlay";
import {
  getLaunchSnapshot,
  markLaunchDestinationReady,
  resetLaunchStoreForTests,
} from "@mobile/launch/launchStore";
import {
  resetLaunchSignalsForTests,
  setLaunchSignalsStoreForTests,
} from "@mobile/launch/launchSignals";
import { haptics } from "@mobile/lib/haptics";
import { setOnboardingSeenStoreForTests } from "@mobile/onboarding/onboardingSeen";
import { resetConsentPromptBlockersForTests } from "@mobile/pdpa/consentPromptBlockers";
import { setReducedMotionForTests } from "@mobile/test-support/reanimatedStub";

const { render } = await vi.importActual<typeof import("@testing-library/react")>(
  "@testing-library/react",
);

function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

const originalPlatform = Platform.OS;
const FIRST_RUN = { appReady: false, sessionReady: true, isAuthed: false };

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
  resetConsentPromptBlockersForTests();
  setReducedMotionForTests(false);
  setLaunchSignalsStoreForTests(memoryStore());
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
  setReducedMotionForTests(false);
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

describe("LaunchOverlay + IntroLaunch (variant A, end to end)", () => {
  it("plays the intro on a first run, reveals the painted Welcome screen, then leaves", async () => {
    const light = vi.spyOn(haptics, "light");
    render(<LaunchOverlay {...FIRST_RUN} Intro={IntroLaunch} />);
    await flush();
    expect(screen.getByTestId("launch-intro")).toBeTruthy();
    expect(analytics.shown).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", reason: "first_run" }),
    );
    // Welcome paints underneath while the coin is still in the air.
    act(() => markLaunchDestinationReady("welcome"));
    expect(getLaunchSnapshot().revealed).toBe(false);

    advance(720);
    expect(light).toHaveBeenCalledTimes(1);
    advance(420); // 1140: reveal
    expect(getLaunchSnapshot().revealed).toBe(true);
    expect(screen.queryByTestId("launch-ground")).toBeNull();
    expect(getComputedStyle(screen.getByTestId("launch-overlay")).pointerEvents).toBe("none");

    advance(200); // 1340: done
    expect(screen.queryByTestId("launch-overlay")).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "intro",
        reason: "first_run",
        motion: "full",
        skipped: false,
        capped: false,
      }),
    );
  });

  it("with no destination, the intro reveals and finishes on its own deadline, before the host's 2.2 s cut", async () => {
    render(<LaunchOverlay {...FIRST_RUN} Intro={IntroLaunch} />);
    await flush();
    // Host deadline: 2200 cap − 200 wash = 2000; the intro reveals 50 ms early.
    advance(2000 - INTRO_DEADLINE_MARGIN_MS);
    expect(getLaunchSnapshot().revealed).toBe(true);
    expect(screen.getByTestId("launch-overlay")).toBeTruthy();
    advance(200);
    // Done at 2150: the intro, not the host's cut at 2200, ended the launch.
    expect(screen.queryByTestId("launch-overlay")).toBeNull();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", capped: true }),
    );
  });
});
