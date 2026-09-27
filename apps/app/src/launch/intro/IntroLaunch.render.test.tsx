import { act, fireEvent, screen } from "@testing-library/react";
import { BackHandler, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The frame guard runs on the UI thread, which a test does not have: capture
 * the callback the intro registers, and feed it frames by hand.
 */
type FrameInfo = {
  timestamp: number;
  timeSincePreviousFrame: number | null;
  timeSinceFirstFrame: number;
};
const frames = vi.hoisted(() => ({
  callback: null as null | ((frame: FrameInfo) => void),
  autostart: [] as boolean[],
  active: [] as boolean[],
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  return {
    ...actual,
    useFrameCallback: (callback: (frame: FrameInfo) => void, autostart = true) => {
      frames.callback = callback;
      frames.autostart.push(autostart);
      return {
        setActive: (value: boolean) => frames.active.push(value),
        isActive: autostart,
        callbackId: 1,
      };
    },
  };
});

import { IntroLaunch } from "@mobile/launch/intro/IntroLaunch";
import { INTRO_DEADLINE_MARGIN_MS } from "@mobile/launch/intro/introTimeline";
import {
  LAUNCH_FRAME,
  type IntroLaunchProps,
  type IntroLaunchResult,
  type IntroPhase,
  type LaunchMotion,
} from "@mobile/launch/launchContract";
import { haptics } from "@mobile/lib/haptics";

// The intro mounts OUTSIDE LocaleProvider in the app (inside the host): bare.
const { render } = await vi.importActual<typeof import("@testing-library/react")>(
  "@testing-library/react",
);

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
  frames.callback = null;
  frames.autostart = [];
  frames.active = [];
  Platform.OS = "ios";
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Platform.OS = originalPlatform;
});

function mount({
  motion = "full" as LaunchMotion,
  ready = true,
  revealDeadlineMs = 1700,
} = {}) {
  const destinationReady = { value: ready } as IntroLaunchProps["destinationReady"];
  const onRevealStart = vi.fn();
  const skips: IntroPhase[] = [];
  const results: IntroLaunchResult[] = [];
  const light = vi.spyOn(haptics, "light");
  const props = (next: Partial<IntroLaunchProps> = {}): IntroLaunchProps => ({
    motion,
    destinationReady,
    windowDiagonal: Math.hypot(430, 932),
    revealDeadlineMs,
    onRevealStart,
    onSkip: (phase) => skips.push(phase),
    onDone: (result) => results.push(result),
    ...next,
  });
  const view = render(<IntroLaunch {...props()} />);
  return {
    ...view,
    rerenderWith: (next: Partial<IntroLaunchProps>) =>
      view.rerender(<IntroLaunch {...props(next)} />),
    destinationReady,
    onRevealStart,
    skips,
    results,
    light,
  };
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** A touch point: RNW's responder system reads the touch list. */
function tap(target: HTMLElement) {
  const touch = {
    identifier: 0,
    target,
    clientX: 10,
    clientY: 10,
    pageX: 10,
    pageY: 10,
    screenX: 10,
    screenY: 10,
    force: 1,
  };
  fireEvent.touchStart(target, { touches: [touch], changedTouches: [touch] });
}

function style(testId: string) {
  return getComputedStyle(screen.getByTestId(testId));
}

describe("IntroLaunch: frame 0", () => {
  it("is the native splash's own image: white ground, 96 dp tile, 200×80 footer 60 dp up", () => {
    mount();
    expect(style("launch-intro-ground").backgroundColor).toBe("rgba(255, 255, 255, 1.00)");
    expect(style("launch-tile").width).toBe(`${LAUNCH_FRAME.logoSize}px`);
    expect(style("launch-tile").height).toBe(`${LAUNCH_FRAME.logoSize}px`);
    expect(style("launch-footer").bottom).toBe(`${LAUNCH_FRAME.footerBottom}px`);
    expect(style("launch-footer").width).toBe(`${LAUNCH_FRAME.footerWidth}px`);
    expect(style("launch-footer").height).toBe(`${LAUNCH_FRAME.footerHeight}px`);
    expect(screen.getByText(LAUNCH_FRAME.footerText)).toBeTruthy();
  });

  it("hides everything but the tile and footer until the choreography starts", () => {
    mount({ motion: "reduced", ready: false });
    for (const id of [
      "launch-intro-coin",
      "launch-intro-halo",
      "launch-intro-ring",
      "launch-intro-disc",
      "launch-intro-wash",
    ]) {
      expect(style(id).opacity, id).toBe("0");
    }
    expect(style("launch-footer").opacity).toBe("1");
  });

  it("is decorative: hidden from assistive technology, no text but the brand footer and coin glyph", () => {
    mount();
    expect(screen.getByTestId("launch-intro").getAttribute("aria-hidden")).toBe("true");
  });

  it("carries the full cast: coin, halo, ring, eight sparkles, zoom disc and wash", () => {
    mount();
    for (const id of [
      "launch-intro-coin",
      "launch-intro-halo",
      "launch-intro-ring",
      "launch-intro-disc",
      "launch-intro-disc-gold",
      "launch-intro-wash",
    ]) {
      expect(screen.getByTestId(id), id).toBeTruthy();
    }
    expect(screen.getAllByTestId(/^launch-intro-sparkle-\d$/)).toHaveLength(8);
  });
});

describe("IntroLaunch: full choreography", () => {
  it("fires one Light haptic at the burst, reveals at 1140 ms and is done at 1340 ms", () => {
    const run = mount();
    advance(719);
    expect(run.light).not.toHaveBeenCalled();
    advance(1);
    expect(run.light).toHaveBeenCalledTimes(1);
    advance(419);
    expect(run.onRevealStart).not.toHaveBeenCalled();
    advance(1);
    expect(run.onRevealStart).toHaveBeenCalledTimes(1);
    advance(200);
    expect(run.results).toEqual([
      { motion: "full", skipped: false, capped: false, waitMs: 0 },
    ]);
    expect(run.light).toHaveBeenCalledTimes(1);
  });

  it("takes touches until the reveal, then lets them through to the destination", () => {
    mount();
    expect(style("launch-intro").pointerEvents).toBe("auto");
    advance(1140);
    expect(style("launch-intro").pointerEvents).toBe("none");
  });

  it("holds at the end of the burst until the destination paints", () => {
    const run = mount({ ready: false, revealDeadlineMs: 2000 });
    advance(1400);
    expect(run.onRevealStart).not.toHaveBeenCalled();
    run.destinationReady.value = true;
    advance(100); // the poll behind the UI-thread reaction
    advance(240); // the zoom
    expect(run.onRevealStart).toHaveBeenCalledTimes(1);
    advance(200);
    expect(run.results[0]).toMatchObject({ capped: false, skipped: false });
    expect(run.results[0].waitMs).toBeGreaterThanOrEqual(500);
  });

  it("reveals by the host's deadline, less the commit margin, when the destination never paints (capped)", () => {
    const run = mount({ ready: false, revealDeadlineMs: 1500 });
    advance(1500 - INTRO_DEADLINE_MARGIN_MS - 1);
    expect(run.onRevealStart).not.toHaveBeenCalled();
    advance(1);
    expect(run.onRevealStart).toHaveBeenCalledTimes(1);
    advance(200);
    expect(run.results[0]).toMatchObject({ capped: true });
  });
});

describe("IntroLaunch: skip (brief §4.4)", () => {
  it("a tap before 720 ms skips once, with no haptic, and reveals after the 120 ms fade", () => {
    const run = mount();
    advance(400);
    tap(screen.getByTestId("launch-intro"));
    tap(screen.getByTestId("launch-intro"));
    expect(run.skips).toEqual(["squeeze"]);
    advance(120);
    expect(run.onRevealStart).toHaveBeenCalledTimes(1);
    advance(2000);
    expect(run.light).not.toHaveBeenCalled();
    expect(run.results).toEqual([
      { motion: "full", skipped: true, capped: false, waitMs: 0 },
    ]);
  });

  it("Android back skips too, and is swallowed until the reveal", () => {
    Platform.OS = "android";
    const listeners: Array<(event: never) => boolean | null | undefined> = [];
    const remove = vi.fn();
    vi.spyOn(BackHandler, "addEventListener").mockImplementation((_event, listener) => {
      listeners.push(listener);
      return { remove };
    });
    const run = mount();
    advance(200);
    let consumed: boolean | null | undefined;
    act(() => {
      consumed = listeners[listeners.length - 1](undefined as never);
    });
    expect(consumed).toBe(true);
    expect(run.skips).toEqual(["inhale"]);
    advance(120);
    expect(remove).toHaveBeenCalled();
  });
});

describe("IntroLaunch: Reduce Motion and screen reader (brief §6.1–6.2)", () => {
  it("crossfades straight to the destination: no choreography, no haptic, no frame guard", () => {
    const run = mount({ motion: "reduced" });
    expect(run.onRevealStart).toHaveBeenCalledTimes(1);
    expect(frames.autostart).not.toContain(true);
    advance(200);
    expect(run.results).toEqual([
      { motion: "reduced", skipped: false, capped: false, waitMs: 0 },
    ]);
    advance(2000);
    expect(run.light).not.toHaveBeenCalled();
  });

  it("switches to the crossfade the moment reduced arrives mid-intro", () => {
    const run = mount();
    advance(600);
    run.rerenderWith({ motion: "reduced" });
    expect(run.onRevealStart).toHaveBeenCalledTimes(1);
    advance(200);
    expect(run.results[0]).toMatchObject({ motion: "reduced" });
    advance(2000);
    expect(run.light).not.toHaveBeenCalled();
  });
});

describe("IntroLaunch: lite (brief §6.3)", () => {
  function feed(deltas: number[]) {
    let sinceFirst = 0;
    act(() => {
      frames.callback?.({ timestamp: 0, timeSincePreviousFrame: null, timeSinceFirstFrame: 0 });
      for (const delta of deltas) {
        sinceFirst += delta;
        frames.callback?.({
          timestamp: sinceFirst,
          timeSincePreviousFrame: delta,
          timeSinceFirstFrame: sinceFirst,
        });
      }
    });
  }

  it("goes lite on slow frames: finishes the inhale, then crossfades, with no haptic", () => {
    const run = mount({ ready: false, revealDeadlineMs: 2000 });
    expect(frames.autostart[0]).toBe(true);
    advance(100);
    feed(Array(10).fill(30));
    expect(frames.active).toContain(false);
    advance(400);
    expect(run.onRevealStart).not.toHaveBeenCalled();
    run.destinationReady.value = true;
    advance(100);
    expect(run.onRevealStart).toHaveBeenCalledTimes(1);
    advance(200);
    expect(run.results[0]).toMatchObject({ motion: "lite", skipped: false });
    advance(2000);
    expect(run.light).not.toHaveBeenCalled();
  });

  it("stays full at 60 fps", () => {
    const run = mount();
    feed(Array(10).fill(16.7));
    expect(frames.active).toContain(false);
    advance(1140);
    advance(200);
    expect(run.light).toHaveBeenCalledTimes(1);
    expect(run.results[0]).toMatchObject({ motion: "full" });
  });
});

describe("IntroLaunch: lifecycle", () => {
  it("stops everything when the host unmounts it (backgrounding, hard cap)", () => {
    const run = mount({ ready: false });
    advance(300);
    run.unmount();
    advance(3000);
    expect(run.light).not.toHaveBeenCalled();
    expect(run.onRevealStart).not.toHaveBeenCalled();
    expect(run.results).toEqual([]);
  });
});
