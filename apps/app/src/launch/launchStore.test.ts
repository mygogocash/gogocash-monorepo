import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  claimLaunchOverlay,
  getLaunchSnapshot,
  getLaunchTimeline,
  isLaunchDestinationReady,
  markLaunchDestinationReady,
  markLaunchDone,
  markLaunchPlaying,
  markLaunchRevealed,
  primeLaunchOverlay,
  releaseLaunchOverlay,
  resetLaunchStoreForTests,
  subscribeLaunchStore,
  updateLaunchTimeline,
  waitForLaunchOverlayDone,
  LAUNCH_STORE_FAILSAFE_MS,
} from "@mobile/launch/launchStore";

beforeEach(() => {
  vi.useFakeTimers();
  resetLaunchStoreForTests();
});

afterEach(() => {
  resetLaunchStoreForTests();
  vi.useRealTimers();
});

describe("launch store: revealed", () => {
  it("given no overlay ever claimed the launch > then content is revealed (entrances play as today)", () => {
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "idle",
      revealed: true,
    });
  });

  it("given the overlay claims the launch > then content waits until the reveal", () => {
    expect(claimLaunchOverlay()).toBe(true);
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "deciding",
      revealed: false,
    });

    markLaunchPlaying();
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "playing",
      revealed: false,
    });

    markLaunchRevealed();
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "revealed",
      revealed: true,
    });

    markLaunchDone();
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "done",
      revealed: true,
    });
  });

  it("given a decision of none > then releasing reveals at once and ends the launch", () => {
    claimLaunchOverlay();
    releaseLaunchOverlay();
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "done",
      revealed: true,
    });
  });

  it("given the launch is done > then a later claim (a remount) cannot hide content again", () => {
    claimLaunchOverlay();
    markLaunchDone();
    expect(claimLaunchOverlay()).toBe(false);
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "done",
      revealed: true,
    });
  });

  it("given the reveal started > then a later claim (a remount) returns false: content is already showing", () => {
    claimLaunchOverlay();
    markLaunchPlaying();
    markLaunchRevealed();
    expect(claimLaunchOverlay()).toBe(false);
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "revealed",
      revealed: true,
    });
  });

  it("claim is idempotent — a second claim neither resets the phase nor re-hides", () => {
    claimLaunchOverlay();
    markLaunchPlaying();
    expect(claimLaunchOverlay()).toBe(true);
    expect(getLaunchSnapshot().phase).toBe("playing");
  });

  it("prime(false) claims nothing; prime(true) claims before any content can mount", () => {
    primeLaunchOverlay(false);
    expect(getLaunchSnapshot().revealed).toBe(true);
    primeLaunchOverlay(true);
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "deciding",
      revealed: false,
    });
  });

  it("given an overlay that never finishes > then the store failsafe reveals and ends the launch", () => {
    claimLaunchOverlay();
    vi.advanceTimersByTime(LAUNCH_STORE_FAILSAFE_MS - 1);
    expect(getLaunchSnapshot().revealed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(getLaunchSnapshot()).toMatchObject({
      phase: "done",
      revealed: true,
    });
  });

  it("notifies subscribers on each change and not on a no-op", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLaunchStore(listener);
    claimLaunchOverlay();
    markLaunchRevealed();
    markLaunchRevealed();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    markLaunchDone();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("launch store: destinations", () => {
  it("records each destination once and notifies once", () => {
    const listener = vi.fn();
    subscribeLaunchStore(listener);
    expect(isLaunchDestinationReady()).toBe(false);

    markLaunchDestinationReady("home");
    markLaunchDestinationReady("home");

    expect(isLaunchDestinationReady("home")).toBe(true);
    expect(isLaunchDestinationReady("welcome")).toBe(false);
    expect(isLaunchDestinationReady()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("waitForLaunchOverlayDone (OTA reload hold)", () => {
  it("given no overlay > then resolves at once", async () => {
    await expect(waitForLaunchOverlayDone(2200)).resolves.toBe("done");
  });

  it("given the overlay is up > then resolves the moment it is done", async () => {
    claimLaunchOverlay();
    const pending = waitForLaunchOverlayDone(2200);
    vi.advanceTimersByTime(500);
    markLaunchDone();
    await expect(pending).resolves.toBe("done");
  });

  it("given the overlay outlives the bound > then resolves at the bound", async () => {
    claimLaunchOverlay();
    const pending = waitForLaunchOverlayDone(2200);
    vi.advanceTimersByTime(2200);
    await expect(pending).resolves.toBe("timeout");
  });
});

describe("launch timeline (anchors a remounted overlay resumes from)", () => {
  it("starts empty on a cold start", () => {
    expect(getLaunchTimeline()).toEqual({
      firstFrameAt: null,
      deepLink: null,
      decision: null,
      decidedAt: null,
      introStartAt: null,
      exitAt: null,
      exitCapped: false,
      skipped: false,
    });
  });

  it("keeps what the overlay records across its own remounts, until a reset", () => {
    updateLaunchTimeline({ firstFrameAt: 12 });
    updateLaunchTimeline({
      decision: { variant: "intro", reason: "first_run" },
      decidedAt: 40,
    });
    expect(getLaunchTimeline()).toMatchObject({
      firstFrameAt: 12,
      decision: { variant: "intro", reason: "first_run" },
      decidedAt: 40,
    });
    resetLaunchStoreForTests();
    expect(getLaunchTimeline().firstFrameAt).toBeNull();
    expect(getLaunchTimeline().decision).toBeNull();
  });

  it("does not notify store subscribers: nothing renders from it", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLaunchStore(listener);
    updateLaunchTimeline({ firstFrameAt: 1 });
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
