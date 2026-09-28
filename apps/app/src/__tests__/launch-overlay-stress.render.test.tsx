import { act, screen } from "@testing-library/react";
import { AccessibilityInfo, AppState, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Launch V2 stress: the overlay under the things a real cold start throws at
 * it — backgrounding in every phase, fatal errors, remounts (PostHogRoot adds
 * its survey provider once consent hydrates) with a crash reporter wrapping the
 * global error handler in between, late deep links, intro callbacks fired twice, and
 * the OTA reload hold. The contract under test: content is never left hidden,
 * the one-shot intro is never spent on a launch that did not show it, and
 * each launch event leaves exactly once.
 */

const linking = vi.hoisted(() => ({
  url: null as string | null,
  handlers: [] as Array<(event: { url: string }) => void>,
}));
vi.mock("expo-linking", () => ({
  addEventListener: (_type: string, handler: (event: { url: string }) => void) => {
    linking.handlers.push(handler);
    return { remove: () => {} };
  },
  getLinkingURL: () => linking.url,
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

import { LaunchOverlay } from "@mobile/launch/LaunchOverlay";
import type { IntroLaunchProps } from "@mobile/launch/launchContract";
import {
  getLaunchSnapshot,
  markLaunchDestinationReady,
  resetLaunchStoreForTests,
  waitForLaunchOverlayDone,
} from "@mobile/launch/launchStore";
import {
  INTRO_STARTED_STORAGE_KEY,
  resetLaunchSignalsForTests,
  setLaunchSignalsStoreForTests,
} from "@mobile/launch/launchSignals";
import {
  resetPendingDeepLinkForTests,
  subscribeEarlyDeepLinkCapture,
} from "@mobile/navigation/pendingDeepLink";
import { setOnboardingSeenStoreForTests } from "@mobile/onboarding/onboardingSeen";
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

type Handler = (error: unknown, isFatal?: boolean) => void;

/** A stand-in for RN's ErrorUtils with the default handler at the bottom. */
function installErrorUtils() {
  const base = vi.fn<Handler>();
  let current: Handler | null = base;
  (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
    getGlobalHandler: () => current,
    setGlobalHandler: (next: Handler) => {
      current = next;
    },
  };
  return {
    base,
    /** What a crash reporter does when it installs its global error handler. */
    wrapLikeCrashReporter() {
      const wrapped = current;
      current = (error, isFatal) => wrapped?.(error, isFatal);
    },
    throwFatal(error: unknown = new Error("boom")) {
      act(() => current?.(error, true));
    },
  };
}

let signalsStore = memoryStore();
const originalPlatform = Platform.OS;
let appStateHandlers: Array<(state: string) => void> = [];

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
  linking.handlers = [];
  resetPendingDeepLinkForTests();
  resetLaunchStoreForTests();
  resetLaunchSignalsForTests();
  resetConsentPromptBlockersForTests();
  setReducedMotionForTests(false);
  signalsStore = memoryStore();
  setLaunchSignalsStoreForTests(signalsStore);
  setOnboardingSeenStoreForTests(memoryStore());
  vi.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockResolvedValue(false);
  appStateHandlers = [];
  vi.spyOn(AppState, "addEventListener").mockImplementation(((
    _type: string,
    handler: (state: string) => void,
  ) => {
    appStateHandlers.push(handler);
    return {
      remove: () => {
        appStateHandlers = appStateHandlers.filter((h) => h !== handler);
      },
    };
  }) as unknown as typeof AppState.addEventListener);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  analytics.shown.mockClear();
  analytics.skipped.mockClear();
  analytics.completed.mockClear();
  delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
  Platform.OS = originalPlatform;
  setLaunchSignalsStoreForTests(null);
  setOnboardingSeenStoreForTests(null);
  setReducedMotionForTests(false);
  resetPendingDeepLinkForTests();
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

async function flush() {
  await act(async () => {});
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function setAppState(state: string) {
  act(() => {
    for (const handler of [...appStateHandlers]) handler(state);
  });
}

function makeIntro() {
  const calls: IntroLaunchProps[] = [];
  function FakeIntro(props: IntroLaunchProps) {
    calls.push(props);
    return <div data-testid="fake-intro" />;
  }
  return { FakeIntro, last: () => calls[calls.length - 1] };
}

function expectLaunchOver() {
  expect(overlay()).toBeNull();
  expect(getLaunchSnapshot()).toMatchObject({ phase: "done", revealed: true });
  expect(isConsentPromptBlocked()).toBe(false);
}

describe("stress: backgrounding in every launch phase", () => {
  it("while deciding > content reveals, nothing is reported, and the one-shot is kept for the next cold start", async () => {
    const { FakeIntro } = makeIntro();
    const view = render(
      <LaunchOverlay {...FIRST_RUN} sessionReady={false} Intro={FakeIntro} />,
    );
    setAppState("background");
    setAppState("active");
    setAppState("background");
    expectLaunchOver();
    view.rerender(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    advance(8000);
    expect(screen.queryByTestId("fake-intro")).toBeNull();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    expect(analytics.shown).not.toHaveBeenCalled();
    expect(analytics.completed).not.toHaveBeenCalled();
  });

  it("while the intro plays > it snaps to the end, completes once, and a flurry of transitions changes nothing", async () => {
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.getByTestId("fake-intro")).toBeTruthy();
    advance(400);
    for (let i = 0; i < 5; i += 1) {
      setAppState("inactive");
      setAppState("background");
      setAppState("active");
    }
    expectLaunchOver();
    // A late intro callback after the dismissal is inert.
    act(() =>
      last().onDone({ motion: "full", skipped: false, capped: false, waitMs: 0 }),
    );
    advance(3000);
    expect(analytics.shown).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", capped: false, waitMs: 0 }),
    );
  });

  it("'inactive' alone (Control Center, a call banner) never dismisses", async () => {
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    setAppState("inactive");
    setAppState("active");
    expect(overlay()).not.toBeNull();
    expect(getLaunchSnapshot().revealed).toBe(false);
  });

  it("mid minimal exit > completes once, never twice when the exit timer also lands", async () => {
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    advance(100);
    setAppState("background");
    advance(1000);
    expectLaunchOver();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });

  it("after the launch is over > backgrounding does nothing", async () => {
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    setAppState("background");
    setAppState("active");
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });
});

describe("stress: fatal JS errors", () => {
  it("while deciding > it gets out of the way, reports nothing and keeps the one-shot", async () => {
    const errors = installErrorUtils();
    const { FakeIntro } = makeIntro();
    const view = render(
      <LaunchOverlay {...FIRST_RUN} sessionReady={false} Intro={FakeIntro} />,
    );
    errors.throwFatal();
    expectLaunchOver();
    expect(errors.base).toHaveBeenCalledTimes(1);
    view.rerender(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    expect(analytics.completed).not.toHaveBeenCalled();
  });

  it("during the intro > dismissed at once, completed once, the default handler still runs", async () => {
    const errors = installErrorUtils();
    const { FakeIntro } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    errors.wrapLikeCrashReporter();
    errors.throwFatal();
    errors.throwFatal();
    expectLaunchOver();
    expect(errors.base).toHaveBeenCalledTimes(2);
    advance(3000);
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });

  it("after a remount that a crash reporter wrapped in between > still completes exactly once", async () => {
    const errors = installErrorUtils();
    const { FakeIntro } = makeIntro();
    const first = render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    // A crash reporter that initialises after the overlay's effects wraps the
    // overlay's handler; then PostHogRoot remounts the tree.
    errors.wrapLikeCrashReporter();
    first.unmount();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.getByTestId("fake-intro")).toBeTruthy();

    errors.throwFatal();
    expectLaunchOver();
    expect(errors.base).toHaveBeenCalledTimes(1);
    advance(3000);
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });

  it("a stale handler from an unmounted overlay never ends a live launch on a non-fatal error", async () => {
    const errors = installErrorUtils();
    const first = render(<LaunchOverlay {...MEMBER} />);
    await flush();
    errors.wrapLikeCrashReporter();
    first.unmount();
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => {
      const handler = (
        globalThis as unknown as { ErrorUtils: { getGlobalHandler(): Handler } }
      ).ErrorUtils.getGlobalHandler();
      handler(new Error("soft"), false);
    });
    expect(overlay()).not.toBeNull();
    expect(getLaunchSnapshot().revealed).toBe(false);
  });
});

describe("stress: remounts after the reveal still complete the launch once", () => {
  it("minimal: a remount mid-exit > completed once, capped false, the launch ends", async () => {
    const first = render(<LaunchOverlay {...MEMBER} />);
    await flush();
    advance(300);
    act(() => markLaunchDestinationReady("home"));
    advance(100);
    first.unmount();
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    advance(1000);
    expectLaunchOver();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "minimal",
        reason: "signed_in",
        capped: false,
        skipped: false,
      }),
    );
  });

  it("minimal: a remount mid failsafe exit > completed once, capped true", async () => {
    const first = render(<LaunchOverlay {...MEMBER} />);
    await flush();
    advance(6000);
    first.unmount();
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    expectLaunchOver();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", capped: true }),
    );
  });

  it("intro: a remount during the wash > completed once, carrying the skip", async () => {
    const { FakeIntro, last } = makeIntro();
    const first = render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    act(() => last().onSkip("burst"));
    act(() => last().onRevealStart());
    first.unmount();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    advance(3000);
    expectLaunchOver();
    expect(analytics.shown).toHaveBeenCalledTimes(1);
    expect(analytics.skipped).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "intro", skipped: true }),
    );
  });

  it("a remount while still covering the app > never completes early (the new overlay resumes)", async () => {
    const first = render(<LaunchOverlay {...MEMBER} />);
    await flush();
    advance(500);
    first.unmount();
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    expect(analytics.completed).not.toHaveBeenCalled();
    expect(overlay()).not.toBeNull();
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });
});

describe("stress: deep links (owner decision 10: never the intro)", () => {
  it("a link that arrives after the first frame but before the decision > minimal, deep_link, one-shot kept", async () => {
    subscribeEarlyDeepLinkCapture();
    const { FakeIntro } = makeIntro();
    const view = render(
      <LaunchOverlay {...FIRST_RUN} sessionReady={false} Intro={FakeIntro} />,
    );
    await flush();
    // iOS delivers a universal link through continueUserActivity, which can
    // land after JS has started: the early-capture buffer holds it.
    act(() => {
      for (const handler of linking.handlers) {
        handler({ url: "https://gogocash.co/wallet" });
      }
    });
    view.rerender(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.queryByTestId("fake-intro")).toBeNull();
    expect(overlay()).not.toBeNull();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
    act(() => markLaunchDestinationReady("home"));
    advance(280);
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "minimal", reason: "deep_link" }),
    );
  });

  it("a cold-start link > minimal even when the replay consumed the buffer before the decision", async () => {
    linking.url = "gogocash://wallet";
    const { FakeIntro } = makeIntro();
    const view = render(
      <LaunchOverlay {...FIRST_RUN} sessionReady={false} Intro={FakeIntro} />,
    );
    linking.url = null;
    view.rerender(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.queryByTestId("fake-intro")).toBeNull();
    expect(signalsStore.data.has(INTRO_STARTED_STORAGE_KEY)).toBe(false);
  });

  it("a link after the intro started > the intro is not restarted and still ends by the hard cap", async () => {
    subscribeEarlyDeepLinkCapture();
    const { FakeIntro } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(screen.getByTestId("fake-intro")).toBeTruthy();
    act(() => {
      for (const handler of linking.handlers) handler({ url: "gogocash://wallet" });
    });
    advance(2200);
    expectLaunchOver();
    expect(analytics.shown).toHaveBeenCalledTimes(1);
    expect(analytics.completed).toHaveBeenCalledTimes(1);
  });
});

describe("stress: intro callbacks misbehaving", () => {
  it("onDone twice, onRevealStart after onDone, onSkip after done > one completion, content stays revealed", async () => {
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    const props = last();
    act(() => props.onRevealStart());
    act(() => props.onRevealStart());
    const result = { motion: "full" as const, skipped: false, capped: false, waitMs: 12 };
    act(() => props.onDone(result));
    act(() => props.onDone(result));
    act(() => props.onRevealStart());
    act(() => props.onSkip("hold"));
    expectLaunchOver();
    expect(analytics.completed).toHaveBeenCalledTimes(1);
    expect(analytics.skipped).toHaveBeenCalledTimes(1);
  });

  it("onDone without onRevealStart > content is revealed anyway", async () => {
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    act(() =>
      last().onDone({ motion: "lite", skipped: false, capped: true, waitMs: 0 }),
    );
    expectLaunchOver();
  });
});

describe("stress: OTA update found during the launch (reload waits at most 2.2 s)", () => {
  it("during the intro > the reload hold resolves done no later than the 2200 ms hard cap", async () => {
    const { FakeIntro } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    advance(300);
    let result: string | null = null;
    void waitForLaunchOverlayDone(2200).then((value) => {
      result = value;
    });
    advance(1899);
    await flush();
    expect(result).toBeNull();
    advance(1);
    await flush();
    expect(result).toBe("done");
  });

  it("during a minimal launch that never becomes ready > the reload goes ahead at 2200 ms", async () => {
    render(<LaunchOverlay {...MEMBER} sessionReady={false} />);
    await flush();
    let result: string | null = null;
    void waitForLaunchOverlayDone(2200).then((value) => {
      result = value;
    });
    advance(2200);
    await flush();
    expect(result).toBe("timeout");
  });
});

describe("stress: Reduce Motion and screen readers", () => {
  it("a screen reader that resolves after the intro started > the intro is switched to reduced", async () => {
    let resolveReader: (value: boolean) => void = () => {};
    vi.mocked(AccessibilityInfo.isScreenReaderEnabled).mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveReader = resolve;
      }),
    );
    const { FakeIntro, last } = makeIntro();
    render(<LaunchOverlay {...FIRST_RUN} Intro={FakeIntro} />);
    await flush();
    expect(last().motion).toBe("full");
    await act(async () => resolveReader(true));
    expect(last().motion).toBe("reduced");
  });

  it("Reduce Motion on a member > the minimal exit is the 150 ms fade and it completes as reduced", async () => {
    setReducedMotionForTests(true);
    render(<LaunchOverlay {...MEMBER} />);
    await flush();
    act(() => markLaunchDestinationReady("home"));
    advance(149);
    expect(overlay()).not.toBeNull();
    advance(1);
    expectLaunchOver();
    expect(analytics.completed).toHaveBeenCalledWith(
      expect.objectContaining({ motion: "reduced" }),
    );
  });
});
