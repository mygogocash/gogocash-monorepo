import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Launch screen option D plus the GO reveal. The native splash is a lazy native
// module, so the seam is mocked; Reduce Motion is a plain flag.
const hideNativeSplash = vi.fn();
vi.mock("@mobile/launch/nativeSplash", () => ({
  hideNativeSplash: () => hideNativeSplash(),
  preventNativeSplashAutoHide: vi.fn(),
}));
let reduceMotionFlag = false;
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reduceMotionFlag,
}));

const { LaunchReveal } = await import("@mobile/launch/LaunchReveal");
const { LAUNCH_TIMING, launchRevealDurationMs } = await import("@mobile/launch/launchRevealModel");

function revealEnd(reduced = false) {
  return launchRevealDurationMs(reduced) + LAUNCH_TIMING.safetyMarginMs + 1;
}

/** Two animation frames: the reveal waits for Home to paint after `ready`. */
function advanceFrames() {
  act(() => {
    vi.advanceTimersByTime(50);
  });
}

beforeEach(() => {
  reduceMotionFlag = false;
  hideNativeSplash.mockClear();
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "Date", "performance"],
  });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe("LaunchReveal", () => {
  it("given it is off > then nothing renders and the native splash is left alone", () => {
    render(createElement(LaunchReveal, { enabled: false, ready: true }));
    act(() => {
      vi.advanceTimersByTime(revealEnd());
    });
    expect(screen.queryByTestId("launch-reveal")).toBeNull();
    expect(hideNativeSplash).not.toHaveBeenCalled();
  });

  it("given a cold start before Home is ready > then the GO mark covers the app and the native splash hands off once", () => {
    render(createElement(LaunchReveal, { enabled: true, ready: false }));
    expect(screen.getByTestId("launch-reveal")).toBeTruthy();
    expect(screen.getByTestId("launch-reveal-mark")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(LAUNCH_TIMING.nativeHideFallbackMs + 1);
    });
    expect(hideNativeSplash).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(LAUNCH_TIMING.readyCapMs - LAUNCH_TIMING.nativeHideFallbackMs - 2);
    });
    // Still waiting for Home: the launch screen holds.
    expect(screen.getByTestId("launch-reveal")).toBeTruthy();
    expect(hideNativeSplash).toHaveBeenCalledTimes(1);
  });

  it("given Home becomes ready > then GO grows, the green fades, and the overlay leaves inside the budget", () => {
    const onDone = vi.fn();
    const view = render(createElement(LaunchReveal, { enabled: true, onDone, ready: false }));
    view.rerender(createElement(LaunchReveal, { enabled: true, onDone, ready: true }));
    advanceFrames();
    act(() => {
      vi.advanceTimersByTime(revealEnd());
    });
    expect(screen.queryByTestId("launch-reveal")).toBeNull();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(hideNativeSplash).toHaveBeenCalledTimes(1);
  });

  describe("given the app reports idle callbacks", () => {
    type Idle = (run: () => void, options?: { timeout: number }) => number;
    const scope = globalThis as { cancelIdleCallback?: (handle: number) => void; requestIdleCallback?: Idle };
    let idleRuns: Array<() => void> = [];
    const cancelIdle = vi.fn();

    beforeEach(() => {
      idleRuns = [];
      cancelIdle.mockClear();
      scope.requestIdleCallback = vi.fn<Idle>((run) => idleRuns.push(run));
      scope.cancelIdleCallback = cancelIdle;
    });

    afterEach(() => {
      delete scope.requestIdleCallback;
      delete scope.cancelIdleCallback;
    });

    it("when Home has painted > then the zoom waits for idle, so it does not share frames with Home's first render", () => {
      render(createElement(LaunchReveal, { enabled: true, ready: true }));
      advanceFrames();
      expect(scope.requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), {
        timeout: LAUNCH_TIMING.idleMaxWaitMs,
      });
      act(() => {
        idleRuns.forEach((run) => run());
      });
      act(() => {
        vi.advanceTimersByTime(revealEnd());
      });
      expect(screen.queryByTestId("launch-reveal")).toBeNull();
    });

    it("when the app never goes idle > then the zoom starts at the idle cap anyway", () => {
      render(createElement(LaunchReveal, { enabled: true, ready: true }));
      advanceFrames();
      act(() => {
        vi.advanceTimersByTime(LAUNCH_TIMING.idleMaxWaitMs - 100);
      });
      // Animations finish at once in this environment, so still covering the
      // app means the zoom has not started: it is waiting on idle.
      expect(screen.getByTestId("launch-reveal")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(100 + revealEnd());
      });
      expect(screen.queryByTestId("launch-reveal")).toBeNull();
    });

    it("when it unmounts while waiting > then the idle wait is cancelled", () => {
      const view = render(createElement(LaunchReveal, { enabled: true, ready: true }));
      advanceFrames();
      view.unmount();
      expect(cancelIdle).toHaveBeenCalledTimes(1);
    });
  });

  it("given Reduce Motion > then it is one short fade, no zoom wait", () => {
    reduceMotionFlag = true;
    render(createElement(LaunchReveal, { enabled: true, ready: true }));
    advanceFrames();
    act(() => {
      vi.advanceTimersByTime(revealEnd(true));
    });
    expect(screen.queryByTestId("launch-reveal")).toBeNull();
  });

  it("given a tap before Home is ready > then the reveal starts at once", () => {
    render(createElement(LaunchReveal, { enabled: true, ready: false }));
    fireEvent.click(screen.getByTestId("launch-reveal"));
    act(() => {
      vi.advanceTimersByTime(revealEnd());
    });
    expect(screen.queryByTestId("launch-reveal")).toBeNull();
  });

  it("given Home never reports ready > then the cap reveals the app anyway", () => {
    render(createElement(LaunchReveal, { enabled: true, ready: false }));
    act(() => {
      vi.advanceTimersByTime(LAUNCH_TIMING.readyCapMs + 1);
    });
    act(() => {
      vi.advanceTimersByTime(revealEnd());
    });
    expect(screen.queryByTestId("launch-reveal")).toBeNull();
  });
});
