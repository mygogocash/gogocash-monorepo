import { act, screen } from "@testing-library/react";
import { AccessibilityInfo, AppState, Platform } from "react-native";
import { ReduceMotion, withTiming } from "react-native-reanimated";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const linking = vi.hoisted(() => ({ url: null as string | null }));
vi.mock("expo-linking", () => ({
  addEventListener: () => ({ remove: () => {} }),
  getLinkingURL: () => linking.url,
}));

const flags = vi.hoisted(() => ({ launch: undefined as string | undefined }));
vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: <T extends string>(
    key: string,
    safeDefault: T,
    allowed: readonly T[],
  ) =>
    key === "launch-v2" && flags.launch && allowed.includes(flags.launch as T)
      ? (flags.launch as T)
      : safeDefault,
  useUiFlag: <T,>(_key: string, safeDefault: T) => safeDefault,
}));

// Wrap withTiming so the reduced exit's config can be read; behaviour unchanged.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("react-native-reanimated")>();
  return { ...actual, withTiming: vi.fn(actual.withTiming) };
});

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

import { LaunchOverlay } from "@mobile/launch/LaunchOverlay";
import type { IntroLaunchProps } from "@mobile/launch/launchContract";
import {
  getLaunchSnapshot,
  markLaunchDestinationReady,
  resetLaunchStoreForTests,
} from "@mobile/launch/launchStore";
import {
  INTRO_STARTED_STORAGE_KEY,
  LAUNCH_REMOTE_FLAG_STORAGE_KEY,
  resetLaunchSignalsForTests,
  setLaunchSignalsStoreForTests,
} from "@mobile/launch/launchSignals";
import {
  ONBOARDING_SEEN_STORAGE_KEY,
  setOnboardingSeenStoreForTests,
} from "@mobile/onboarding/onboardingSeen";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
} from "@mobile/pdpa/consentPromptBlockers";
import { setReducedMotionForTests } from "@mobile/test-support/reanimatedStub";

// The overlay lives OUTSIDE LocaleProvider in the app; render it bare.
const { render } = await vi.importActual<
  typeof import("@testing-library/react")
>("@testing-library/react");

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

let signalsStore = memoryStore();
const originalPlatform = Platform.OS;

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
  linking.url = null;
  flags.launch = undefined;
  resetLaunchStoreForTests();
  resetLaunchSignalsForTests();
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
  vi.mocked(withTiming).mockClear();
  Platform.OS = originalPlatform;
  setLaunchSignalsStoreForTests(null);
  setOnboardingSeenStoreForTests(null);
  setReducedMotionForTests(false);
  resetLaunchStoreForTests();
});

type Props = Parameters<typeof LaunchOverlay>[0];

const MEMBER: Props = { appReady: false, sessionReady: true, isAuthed: true };
const FIRST_RUN: Props = {
  appReady: false,
  sessionReady: true,
  isAuthed: false,
};

function overlay() {
  return screen.queryByTestId("launch-overlay");
}

function style(testId: string) {
  return getComputedStyle(screen.getByTestId(testId));
}

async function flush() {
  await act(async () => {});
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** Captures AppState listeners so a test can background the app. */
function captureAppState() {
  const handlers: Array<(state: string) => void> = [];
  vi.spyOn(AppState, "addEventListener").mockImplementation(((
    _type: string,
    handler: (state: string) => void,
  ) => {
    handlers.push(handler);
    return { remove: () => {} };
  }) as unknown as typeof AppState.addEventListener);
  return (state: string) =>
    act(() => {
      for (const handler of handlers) handler(state);
    });
}

/** Records the props the host hands the intro, and renders a marker. */
function makeIntro() {
  const calls: IntroLaunchProps[] = [];
  function FakeIntro(props: IntroLaunchProps) {
    calls.push(props);
    return <div data-testid="fake-intro" />;
  }
  return { FakeIntro, last: () => calls[calls.length - 1] };
}

describe("LaunchOverlay: off", () => {
  it("given the build flag off > then it renders nothing and content is revealed", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_LAUNCH_V2", "0");
    render(<LaunchOverlay {...MEMBER} />);
    expect(overlay()).toBeNull();
    expect(getLaunchSnapshot().revealed).toBe(true);
  });

  it("given web > then it renders nothing (off on web in v1)", () => {
    Platform.OS = "web";
    render(<LaunchOverlay {...MEMBER} />);
    expect(overlay()).toBeNull();
  });

  it("given the remote kill switch off (persisted by the last flags load) > then it renders nothing", async () => {
    signalsStore.data.set(LAUNCH_REMOTE_FLAG_STORAGE_KEY, "off");
    render(<LaunchOverlay {...FIRST_RUN} />);
    await flush();
    expect(overlay()).toBeNull();
    expect(getLaunchSnapshot()).toMatchObject({ phase: "done", revealed: true });
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("never reads the live SDK at mount: no PostHog client exists yet, so it would always say on", async () => {
    // The live cache says off, the device says nothing: this launch plays, and
    // the value applies from the next launch once a flags load persists it.
    flags.launch = "off";
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    expect(overlay()).not.toBeNull();
  });
});

describe("LaunchOverlay: remote flag timing", () => {
  it("given a persisted minimal on a first run > then minimal, never the intro, and the one-shot is kept", async () => {
    signalsStore.data.set(LAUNCH_REMOTE_FLAG_STORAGE_KEY, "minimal");
    const { FakeIntro } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.queryByTestId("fake-intro")).toBeNull();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    act(() => markLaunchDestinationReady("welcome"));
    advance(280);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", reason: "first_run" }),
    );
  });

  it("waits for the persisted read before deciding, so an off never flashes a launch", async () => {
    let settle: (value: string | null) => void = () => {};
    setLaunchSignalsStoreForTests({
      getItem: (key: string) =>
        key === LAUNCH_REMOTE_FLAG_STORAGE_KEY
          ? new Promise<string | null>((resolve) => {
              settle = resolve;
            })
          : signalsStore.getItem(key),
      setItem: signalsStore.setItem,
    });
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    // Frame 0 only: undecided, so Home painting does not start an exit yet.
    act(() => markLaunchDestinationReady("home"));
    expect(style("launch-overlay").pointerEvents).not.toBe("none");
    await act(async () => settle("off"));
    expect(overlay()).toBeNull();
    expect(analytics.completed).not.toHaveBeenCalled();
  });

  it("given the persisted read hangs > then the 700 ms decision cap reads it as on: PostHog never blocks launch", async () => {
    setLaunchSignalsStoreForTests({
      getItem: (key: string) =>
        key === LAUNCH_REMOTE_FLAG_STORAGE_KEY
          ? new Promise<string | null>(() => {})
          : signalsStore.getItem(key),
      setItem: signalsStore.setItem,
    });
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    advance(700);
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", reason: "signed_in" }),
    );
  });
});

describe("LaunchOverlay: frame 0", () => {
  it("matches the native splash: white ground ring, 96 dp tile, 200×80 footer 60 dp up", () => {
    render(<LaunchOverlay {...MEMBER} />);
    expect(overlay()).not.toBeNull();
    expect(style("launch-tile").width).toBe("96px");
    expect(style("launch-tile").height).toBe("96px");
    expect(style("launch-footer").bottom).toBe("60px");
    expect(style("launch-footer").width).toBe("200px");
    expect(style("launch-footer").height).toBe("80px");
    expect(screen.getByText("By GoGo")).toBeTruthy();
    expect(style("launch-ring").borderTopColor).toBe(
      "rgba(255, 255, 255, 1.00)",
    );
  });

  it("stacks below PrivacyScreenGuard's cover (9999) and above the app", () => {
    render(<LaunchOverlay {...MEMBER} />);
    expect(style("launch-overlay").position).toBe("absolute");
    expect(style("launch-overlay").zIndex).toBe("9990");
  });

  it("is hidden from assistive technology — AppLaunchScreen underneath announces the app once", () => {
    render(<LaunchOverlay {...MEMBER} />);
    expect(overlay()?.getAttribute("aria-hidden")).toBe("true");
  });

  it("takes touches while it covers the app (nothing underneath is visible to tap)", () => {
    render(<LaunchOverlay {...MEMBER} />);
    expect(style("launch-overlay").pointerEvents).not.toBe("none");
  });

  it("blocks the native consent alert while it is up, and releases it when gone", async () => {
    render(<LaunchOverlay {...MEMBER} />);
    expect(isConsentPromptBlocked()).toBe(true);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(overlay()).toBeNull();
    expect(isConsentPromptBlocked()).toBe(false);
  });
});

describe("LaunchOverlay: minimal (variant B)", () => {
  it("given a member and Home painted > then touches pass through at once, Home is revealed, and it is gone after 280 ms", async () => {
    render(<LaunchOverlay {...MEMBER} />);
    expect(getLaunchSnapshot().revealed).toBe(false);
    await flush();

    act(() => markLaunchDestinationReady("home"));

    expect(style("launch-overlay").pointerEvents).toBe("none");
    expect(getLaunchSnapshot().revealed).toBe(true);
    advance(279);
    expect(overlay()).not.toBeNull();
    advance(1);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "minimal",
        reason: "signed_in",
        motion: "full",
        capped: false,
        skipped: false,
      }),
    );
    // B never sends `shown`.
    expect(analytics.shown).not.toHaveBeenCalled();
  });

  it("given no destination reports > then it exits 800 ms after appReady", () => {
    const view = render(<LaunchOverlay {...MEMBER} />);
    advance(3000);
    expect(style("launch-overlay").pointerEvents).not.toBe("none");

    view.rerender(<LaunchOverlay {...MEMBER} appReady />);
    advance(799);
    expect(style("launch-overlay").pointerEvents).not.toBe("none");
    advance(1);
    expect(style("launch-overlay").pointerEvents).toBe("none");
    advance(280);
    expect(overlay()).toBeNull();
  });

  it("given nothing ever becomes ready > then the 6000 ms failsafe reveals whatever is there", () => {
    render(<LaunchOverlay {...MEMBER} />);
    advance(5999);
    expect(style("launch-overlay").pointerEvents).not.toBe("none");
    advance(1);
    expect(style("launch-overlay").pointerEvents).toBe("none");
    advance(280);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", capped: true }),
    );
  });

  it("given Reduce Motion > then the exit is a 150 ms fade", async () => {
    setReducedMotionForTests(true);
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    advance(149);
    expect(overlay()).not.toBeNull();
    advance(1);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ motion: "reduced" }),
    );
  });

  it("given Reduce Motion or a screen reader > then the 150 ms fade opts out of the System snap (it IS the reduced treatment)", async () => {
    setReducedMotionForTests(true);
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    expect(withTiming).toHaveBeenCalledWith(
      0,
      expect.objectContaining({
        duration: 150,
        reduceMotion: ReduceMotion.Never,
      }),
    );
  });

  it("given a signed-out device that already saw onboarding > then minimal, signed_out_returning", async () => {
    setOnboardingSeenStoreForTests(
      memoryStore({ [ONBOARDING_SEEN_STORAGE_KEY]: "1" }),
    );
    render(<LaunchOverlay {...FIRST_RUN} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "signed_out_returning" }),
    );
  });

  it("given a deep-link launch on a first run > then minimal, never the intro", async () => {
    linking.url = "gogocash://wallet";
    const { FakeIntro } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.queryByTestId("fake-intro")).toBeNull();
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", reason: "deep_link" }),
    );
  });

  it("given the session unread at 700 ms > then minimal, slow_decision", () => {
    render(<LaunchOverlay {...FIRST_RUN} sessionReady={false} />);
    advance(700);
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "slow_decision" }),
    );
  });
});

describe("LaunchOverlay: dismissal", () => {
  it("given a fatal JS error > then it dismisses immediately and the previous handler still runs", () => {
    const previous = vi.fn();
    let current: ((error: unknown, isFatal?: boolean) => void) | null =
      previous;
    const errorUtils = {
      getGlobalHandler: () => current,
      setGlobalHandler: (next: typeof current) => {
        current = next;
      },
    };
    (globalThis as { ErrorUtils?: unknown }).ErrorUtils = errorUtils;
    try {
      render(<LaunchOverlay {...MEMBER} />);
      const boom = new Error("boom");
      act(() => current?.(boom, true));
      expect(overlay()).toBeNull();
      expect(previous).toHaveBeenCalledWith(boom, true);
      expect(getLaunchSnapshot().revealed).toBe(true);
    } finally {
      delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
    }
  });

  it("given the app is backgrounded mid-launch > then it snaps to the end and is gone on return", () => {
    const setAppState = captureAppState();
    render(<LaunchOverlay {...MEMBER} />);
    setAppState("background");
    expect(overlay()).toBeNull();
    expect(getLaunchSnapshot().revealed).toBe(true);
  });

  it("given it was dismissed before the variant was decided > then a late decision neither spends the one-shot nor sends shown", async () => {
    const setAppState = captureAppState();
    const { FakeIntro } = makeIntro();
    const view = render(
      <LaunchOverlay {...FIRST_RUN} sessionReady={false} Intro={FakeIntro} />,
    );
    setAppState("background");
    expect(overlay()).toBeNull();

    // The session lands after the dismissal: a first run, now decidable.
    view.rerender(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.queryByTestId("fake-intro")).toBeNull();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    expect(analytics.shown).not.toHaveBeenCalled();
  });

  it("given the intro throws > then the boundary renders nothing and content is revealed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function BrokenIntro(): never {
      throw new Error("intro broke");
    }
    render(<LaunchOverlay {...FIRST_RUN} Intro={BrokenIntro} />);
    await flush();
    expect(overlay()).toBeNull();
    expect(getLaunchSnapshot()).toMatchObject({ phase: "done", revealed: true });
    expect(isConsentPromptBlocked()).toBe(false);
  });
});

describe("LaunchOverlay: remount (PostHogRoot adds the survey provider after consent hydrates)", () => {
  it("given a remount mid-intro > then it resumes the same intro on the same clock, sends shown once and completes once", async () => {
    const { FakeIntro, last } = makeIntro();
    const first = render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(last().revealDeadlineMs).toBe(2000);
    advance(1000);

    first.unmount();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();

    expect(screen.getByTestId("fake-intro")).toBeTruthy();
    // The new intro gets what is left of the original deadline.
    expect(last().revealDeadlineMs).toBe(1000);
    expect(analytics.shown).toHaveBeenCalledTimes(1);
    expect(getLaunchSnapshot().revealed).toBe(false);

    // The hard cap is still 2200 ms from the FIRST frame, not from the remount.
    advance(1199);
    expect(overlay()).not.toBeNull();
    advance(1);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", reason: "first_run", capped: true }),
    );
  });

  it("carries a skip made before the remount into the completion", async () => {
    const { FakeIntro, last } = makeIntro();
    const first = render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    act(() => last().onSkip("flip"));
    first.unmount();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    act(() => last().onSkip("burst"));
    expect(analytics.skipped).toHaveBeenCalledTimes(1);
    advance(2200);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ skipped: true }),
    );
  });

  it("given a remount while the minimal launch still waits > then the 6000 ms failsafe still counts from the first frame", async () => {
    const first = render(<LaunchOverlay {...MEMBER} sessionReady={false} />);
    advance(3000);
    first.unmount();
    render(<LaunchOverlay {...MEMBER} sessionReady={false} />);
    await flush();
    advance(2999);
    expect(style("launch-overlay").pointerEvents).not.toBe("none");
    advance(1);
    expect(style("launch-overlay").pointerEvents).toBe("none");
    advance(280);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });

  it("given a remount after the reveal > then it renders nothing and the launch ends", async () => {
    const first = render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    expect(getLaunchSnapshot().phase).toBe("revealed");

    first.unmount();
    render(<LaunchOverlay {...MEMBER} />);
    expect(overlay()).toBeNull();
    expect(getLaunchSnapshot()).toMatchObject({ phase: "done", revealed: true });
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("given a remount after the launch is done > then it renders nothing", async () => {
    const first = render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    first.unmount();
    render(<LaunchOverlay {...MEMBER} />);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });
});

describe("LaunchOverlay: intro host (variant A)", () => {
  it("given a first run > then it hands the intro its props, marks the intro started, and sends shown", async () => {
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();

    expect(screen.getByTestId("fake-intro")).toBeTruthy();
    expect(screen.getByTestId("launch-ground")).toBeTruthy();
    const props = last();
    expect(props.motion).toBe("full");
    expect(props.destinationReady.value).toBe(false);
    expect(props.windowDiagonal).toBeGreaterThan(0);
    expect(props.revealDeadlineMs).toBeGreaterThan(0);
    expect(props.revealDeadlineMs).toBeLessThanOrEqual(2000);
    expect(signalsStore.data.get(INTRO_STARTED_STORAGE_KEY)).toBe("1");
    expect(analytics.shown).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "intro",
        reason: "first_run",
        motion: "full",
      }),
    );
    // Entrances underneath wait for the intro's reveal.
    expect(getLaunchSnapshot().revealed).toBe(false);
  });

  it("flips destinationReady when a destination paints", async () => {
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    act(() => markLaunchDestinationReady("welcome"));
    expect(last().destinationReady.value).toBe(true);
  });

  it("onRevealStart > drops the ground, passes touches through and reveals; onDone > unmounts and reports", async () => {
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();

    act(() => last().onRevealStart());
    expect(screen.queryByTestId("launch-ground")).toBeNull();
    expect(style("launch-overlay").pointerEvents).toBe("none");
    expect(getLaunchSnapshot().revealed).toBe(true);

    act(() => last().onSkip("burst"));
    expect(analytics.skipped).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", phase: "burst" }),
    );

    act(() =>
      last().onDone({
        motion: "full",
        skipped: true,
        capped: false,
        waitMs: 0,
      }),
    );
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "intro",
        reason: "first_run",
        skipped: true,
        capped: false,
      }),
    );
  });

  it("given the intro never finishes > then the host's 2200 ms hard cap removes it", async () => {
    const { FakeIntro } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    advance(2199);
    expect(overlay()).not.toBeNull();
    advance(1);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", capped: true }),
    );
  });

  it("given a screen reader > then the intro is told to use reduced motion", async () => {
    vi.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockResolvedValue(
      true,
    );
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    await flush();
    expect(last().motion).toBe("reduced");
  });

  it("given the intro already started on this install (OTA reload) > then minimal, never a replay", async () => {
    signalsStore.data.set(INTRO_STARTED_STORAGE_KEY, "1");
    const { FakeIntro } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.queryByTestId("fake-intro")).toBeNull();
  });

  it("given no intro component wired yet > then a first run falls back to minimal and does not burn the one-shot", async () => {
    render(<LaunchOverlay {...FIRST_RUN} />);
    await flush();
    expect(screen.getByTestId("launch-tile")).toBeTruthy();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    act(() => markLaunchDestinationReady("welcome"));
    advance(280);
    expect(overlay()).toBeNull();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", reason: "first_run" }),
    );
  });
});
