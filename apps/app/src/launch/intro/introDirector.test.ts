import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  IntroLaunchResult,
  IntroPhase,
  LaunchMotion,
} from "@mobile/launch/launchContract";
import {
  INTRO_DESTINATION_POLL_MS,
  createIntroDirector,
  type IntroDirector,
  type IntroRevealStyle,
} from "@mobile/launch/intro/introDirector";

/*
 * The intro's JS state machine: when each beat's side effects happen (haptic,
 * zoom, reveal, done), holding for the destination, the reveal deadline, tap
 * and back skip, and the Reduce Motion / lite fallbacks. The animations
 * themselves are UI-thread schedules (introMotion); here they are spies, and
 * time is fake, so every assertion is an exact millisecond.
 */

type Log = Array<[string, number]>;

function setup({
  motion = "full" as LaunchMotion,
  deadline = 1700,
  ready = true,
  autoPaint = true,
} = {}) {
  const log: Log = [];
  const at = () => Date.now();
  const note = (name: string) => () => {
    log.push([name, at()]);
  };
  const state = { ready };
  const results: IntroLaunchResult[] = [];
  const skips: IntroPhase[] = [];
  const reveals: IntroRevealStyle[] = [];
  const waiting: boolean[] = [];
  const port = {
    play: vi.fn(note("play")),
    liteReset: vi.fn(note("liteReset")),
    zoom: vi.fn(note("zoom")),
    skipFade: vi.fn(note("skipFade")),
    holdPose: vi.fn(note("holdPose")),
    settle: vi.fn(note("settle")),
  };
  const haptic = vi.fn(note("haptic"));
  const disarmFrameGuard = vi.fn();
  let director: IntroDirector | null = null;
  director = createIntroDirector({
    now: at,
    revealDeadlineMs: deadline,
    isDestinationReady: () => state.ready,
    motion: port,
    haptic,
    revealStart: (style) => {
      log.push([`reveal:${style}`, at()]);
      reveals.push(style);
      // The component starts the fade (and calls revealPainted) once the
      // reveal render has committed; in this suite that is immediate.
      if (autoPaint) director?.revealPainted();
    },
    skip: (phase) => {
      log.push([`skip:${phase}`, at()]);
      skips.push(phase);
    },
    done: (result) => {
      log.push(["done", at()]);
      results.push(result);
    },
    setWaiting: (value) => {
      waiting.push(value);
    },
    disarmFrameGuard,
  });
  director.start(motion);
  const when = (name: string) => log.find(([entry]) => entry === name)?.[1];
  return {
    director,
    port,
    haptic,
    disarmFrameGuard,
    state,
    log,
    when,
    results,
    skips,
    reveals,
    waiting,
  };
}

function advanceTo(ms: number) {
  vi.advanceTimersByTime(ms - Date.now());
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("intro director: full motion, destination ready", () => {
  it("plays A1–A5, fires the one haptic at 720, zooms at 900, reveals at 1140, is done at 1340", () => {
    const run = setup();
    expect(run.when("play")).toBe(0);
    advanceTo(719);
    expect(run.haptic).not.toHaveBeenCalled();
    advanceTo(720);
    expect(run.haptic).toHaveBeenCalledTimes(1);
    advanceTo(899);
    expect(run.port.zoom).not.toHaveBeenCalled();
    advanceTo(900);
    expect(run.when("zoom")).toBe(900);
    advanceTo(1139);
    expect(run.reveals).toEqual([]);
    advanceTo(1140);
    expect(run.when("reveal:wash")).toBe(1140);
    advanceTo(1339);
    expect(run.results).toEqual([]);
    advanceTo(1340);
    expect(run.when("done")).toBe(1340);
    expect(run.results).toEqual([
      { motion: "full", skipped: false, capped: false, waitMs: 0 },
    ]);
    expect(run.haptic).toHaveBeenCalledTimes(1);
  });

  it("stops the frame guard once the choreography leaves A1–A5", () => {
    const run = setup();
    advanceTo(900);
    expect(run.disarmFrameGuard).toHaveBeenCalled();
  });

  it("waits for the reveal render before timing the 200 ms wash (done follows the paint)", () => {
    const run = setup({ autoPaint: false });
    advanceTo(1500);
    expect(run.reveals).toEqual(["wash"]);
    expect(run.results).toEqual([]);
    run.director.revealPainted();
    advanceTo(1699);
    expect(run.results).toEqual([]);
    advanceTo(1700);
    expect(run.results).toHaveLength(1);
  });
});

describe("intro director: holding for the destination (brief §4.3)", () => {
  it("holds at the end of A5 and zooms the moment the destination is ready", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(900);
    expect(run.port.zoom).not.toHaveBeenCalled();
    expect(run.waiting).toContain(true);
    advanceTo(1300);
    run.state.ready = true;
    run.director.checkDestination();
    expect(run.when("zoom")).toBe(1300);
    advanceTo(1540);
    expect(run.when("reveal:wash")).toBe(1540);
    advanceTo(1740);
    expect(run.results).toEqual([
      { motion: "full", skipped: false, capped: false, waitMs: 400 },
    ]);
    expect(run.waiting[run.waiting.length - 1]).toBe(false);
  });

  it("also notices readiness on its own, within one poll interval", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(1000);
    run.state.ready = true;
    advanceTo(1000 + INTRO_DESTINATION_POLL_MS);
    expect(run.port.zoom).toHaveBeenCalledTimes(1);
    expect(run.when("zoom")).toBeLessThanOrEqual(1000 + INTRO_DESTINATION_POLL_MS);
  });

  it("reveals by the deadline (less the commit margin) when the destination never paints, reporting capped", () => {
    const run = setup({ ready: false, deadline: 1500 });
    // Deadline 1500, margin 50: the reveal starts at 1450, so the zoom at 1210.
    advanceTo(1209);
    expect(run.port.zoom).not.toHaveBeenCalled();
    advanceTo(1210);
    expect(run.when("zoom")).toBe(1210);
    advanceTo(1450);
    expect(run.when("reveal:wash")).toBe(1450);
    advanceTo(1650);
    expect(run.results).toEqual([
      { motion: "full", skipped: false, capped: true, waitMs: 310 },
    ]);
  });

  it("never zooms twice when the poll and the reaction both see readiness", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(1000);
    run.state.ready = true;
    run.director.checkDestination();
    run.director.checkDestination();
    advanceTo(1300);
    expect(run.port.zoom).toHaveBeenCalledTimes(1);
  });
});

describe("intro director: tap and back skip (brief §4.4)", () => {
  it("skips before 720 with no haptic, fades the cast for 120 ms and reveals", () => {
    const run = setup();
    advanceTo(400);
    expect(run.director.requestSkip()).toBe(true);
    expect(run.skips).toEqual(["squeeze"]);
    expect(run.when("skipFade")).toBe(400);
    advanceTo(520);
    expect(run.when("reveal:wash")).toBe(520);
    advanceTo(2000);
    expect(run.haptic).not.toHaveBeenCalled();
    expect(run.port.zoom).not.toHaveBeenCalled();
    expect(run.results).toEqual([
      { motion: "full", skipped: true, capped: false, waitMs: 0 },
    ]);
  });

  it("reports the beat the skip landed in", () => {
    const phases: IntroPhase[] = [];
    for (const time of [100, 600, 800]) {
      vi.setSystemTime(0);
      const run = setup();
      advanceTo(time);
      run.director.requestSkip();
      phases.push(...run.skips);
      run.director.dispose();
    }
    expect(phases).toEqual(["inhale", "flip", "burst"]);
  });

  it("keeps the haptic when the skip comes after the burst", () => {
    const run = setup();
    advanceTo(800);
    run.director.requestSkip();
    expect(run.haptic).toHaveBeenCalledTimes(1);
  });

  it("fires onSkip once however many taps arrive", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(300);
    run.director.requestSkip();
    run.director.requestSkip();
    advanceTo(500);
    run.director.requestSkip();
    expect(run.skips).toEqual(["inhale"]);
  });

  it("jumps to the hold when the destination is not ready, then leaves by the fast exit", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(300);
    run.director.requestSkip();
    expect(run.when("holdPose")).toBe(300);
    expect(run.port.skipFade).not.toHaveBeenCalled();
    advanceTo(1000);
    run.state.ready = true;
    run.director.checkDestination();
    expect(run.when("skipFade")).toBe(1000);
    expect(run.port.zoom).not.toHaveBeenCalled();
    advanceTo(1120);
    expect(run.when("reveal:wash")).toBe(1120);
    advanceTo(1320);
    expect(run.results).toEqual([
      { motion: "full", skipped: true, capped: false, waitMs: 700 },
    ]);
  });

  it("a tap during the hold reports `hold` and swaps the zoom for the fast exit", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(1000);
    run.director.requestSkip();
    expect(run.skips).toEqual(["hold"]);
    expect(run.port.holdPose).not.toHaveBeenCalled();
    run.state.ready = true;
    run.director.checkDestination();
    expect(run.when("skipFade")).toBe(1000);
    expect(run.port.zoom).not.toHaveBeenCalled();
  });

  it("consumes back until the reveal, then lets it through to the app", () => {
    const run = setup();
    advanceTo(950);
    expect(run.director.requestSkip()).toBe(true); // zooming: swallowed, no change
    expect(run.skips).toEqual([]);
    advanceTo(1140);
    expect(run.director.requestSkip()).toBe(false);
  });

  it("reveals by the deadline from a skip-hold, reporting capped", () => {
    const run = setup({ ready: false, deadline: 1500 });
    advanceTo(300);
    run.director.requestSkip();
    advanceTo(1330);
    expect(run.when("skipFade")).toBe(1330);
    advanceTo(1450);
    expect(run.when("reveal:wash")).toBe(1450);
    advanceTo(1650);
    expect(run.results[0]).toMatchObject({ skipped: true, capped: true });
  });
});

describe("intro director: Reduce Motion and screen reader (brief §6.1–6.2)", () => {
  it("plays nothing and crossfades as soon as the destination is ready", () => {
    const run = setup({ motion: "reduced", ready: false });
    expect(run.port.play).not.toHaveBeenCalled();
    advanceTo(300);
    run.state.ready = true;
    run.director.checkDestination();
    expect(run.when("reveal:crossfade")).toBe(300);
    advanceTo(500);
    expect(run.results).toEqual([
      { motion: "reduced", skipped: false, capped: false, waitMs: 300 },
    ]);
    advanceTo(2000);
    expect(run.haptic).not.toHaveBeenCalled();
  });

  it("crossfades at once when the destination is already there", () => {
    const run = setup({ motion: "reduced" });
    expect(run.when("reveal:crossfade")).toBe(0);
  });

  it("crossfades by the deadline when the destination never paints", () => {
    const run = setup({ motion: "reduced", ready: false, deadline: 1500 });
    advanceTo(1449);
    expect(run.reveals).toEqual([]);
    advanceTo(1450);
    expect(run.reveals).toEqual(["crossfade"]);
    advanceTo(1650);
    expect(run.results[0]).toMatchObject({ motion: "reduced", capped: true });
  });

  it("switches to the crossfade immediately when reduced arrives mid-intro", () => {
    const run = setup();
    advanceTo(600);
    run.director.setMotion("reduced");
    expect(run.when("reveal:crossfade")).toBe(600);
    advanceTo(2000);
    expect(run.haptic).not.toHaveBeenCalled();
    expect(run.port.zoom).not.toHaveBeenCalled();
    expect(run.results[0]).toMatchObject({ motion: "reduced", skipped: false });
  });

  it("settles to the still frame when reduced arrives before the destination", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(600);
    run.director.setMotion("reduced");
    expect(run.when("settle")).toBe(600);
    expect(run.reveals).toEqual([]);
    advanceTo(1000);
    run.state.ready = true;
    run.director.checkDestination();
    expect(run.when("reveal:crossfade")).toBe(1000);
    expect(run.port.zoom).not.toHaveBeenCalled();
  });

  it("switches a running zoom to the crossfade", () => {
    const run = setup();
    advanceTo(1000);
    run.director.setMotion("reduced");
    expect(run.when("reveal:crossfade")).toBe(1000);
    advanceTo(1140);
    expect(run.reveals).toEqual(["crossfade"]);
  });

  it("treats a tap as nothing to skip (no skip event), but still swallows back", () => {
    const run = setup({ motion: "reduced", ready: false, deadline: 2000 });
    advanceTo(300);
    expect(run.director.requestSkip()).toBe(true);
    expect(run.skips).toEqual([]);
    run.state.ready = true;
    run.director.checkDestination();
    advanceTo(600);
    expect(run.results[0]).toMatchObject({ motion: "reduced", skipped: false });
  });

  it("never goes back to full motion", () => {
    const run = setup({ motion: "reduced", ready: false });
    run.director.setMotion("full");
    expect(run.port.play).not.toHaveBeenCalled();
  });
});

describe("intro director: lite (brief §6.3)", () => {
  it("finishes the inhale, skips A3–A6 and crossfades, with no haptic", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(230);
    run.director.frameVerdict("lite");
    expect(run.when("liteReset")).toBe(230);
    advanceTo(239);
    expect(run.waiting).not.toContain(true);
    advanceTo(240);
    expect(run.waiting).toContain(true);
    advanceTo(500);
    run.state.ready = true;
    run.director.checkDestination();
    expect(run.when("reveal:crossfade")).toBe(500);
    advanceTo(2000);
    expect(run.haptic).not.toHaveBeenCalled();
    expect(run.port.zoom).not.toHaveBeenCalled();
    expect(run.results).toEqual([
      { motion: "lite", skipped: false, capped: false, waitMs: 260 },
    ]);
  });

  it("changes nothing on a healthy verdict", () => {
    const run = setup();
    advanceTo(200);
    run.director.frameVerdict("healthy");
    advanceTo(1340);
    expect(run.port.liteReset).not.toHaveBeenCalled();
    expect(run.haptic).toHaveBeenCalledTimes(1);
    expect(run.results[0]).toMatchObject({ motion: "full" });
  });

  it("has nothing to skip once lite: a tap reports no skip", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(230);
    run.director.frameVerdict("lite");
    advanceTo(300);
    expect(run.director.requestSkip()).toBe(true);
    expect(run.skips).toEqual([]);
  });

  it("ignores a late verdict once the user has skipped", () => {
    const run = setup({ ready: false, deadline: 2000 });
    advanceTo(200);
    run.director.requestSkip();
    run.director.frameVerdict("lite");
    expect(run.port.liteReset).not.toHaveBeenCalled();
  });
});

describe("intro director: lifecycle", () => {
  it("does nothing after dispose (the host unmounted it)", () => {
    const run = setup({ ready: false });
    advanceTo(300);
    run.director.dispose();
    advanceTo(3000);
    expect(run.haptic).not.toHaveBeenCalled();
    expect(run.reveals).toEqual([]);
    expect(run.results).toEqual([]);
  });

  it("reports done exactly once", () => {
    const run = setup();
    advanceTo(1340);
    run.director.revealPainted();
    advanceTo(3000);
    expect(run.results).toHaveLength(1);
  });
});
