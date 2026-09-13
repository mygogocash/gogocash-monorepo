import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferRootNavigation } from "@mobile/navigation/deferRootNavigation";

/*
 * The behaviour this guards is a blank tab, which no unit test can see. What
 * it can pin is the contract that prevented it: the navigation never runs on
 * the frame that scheduled it, and a screen that unmounts first never
 * navigates at all.
 */
let frames: Array<(() => void) | null>;

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    frames.push(callback);
    return frames.length; // 1-based: 0 would read as "no handle"
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames[handle - 1] = null;
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Run whatever is currently queued; callbacks queued during it wait. */
function flushFrame(): void {
  const queued = [...frames];
  frames = frames.map(() => null);
  for (const [index, callback] of queued.entries()) {
    if (callback) {
      frames[index] = null;
      callback();
    }
  }
}

describe("deferRootNavigation", () => {
  it("given the scheduling frame > then it has not navigated yet", () => {
    const run = vi.fn();
    deferRootNavigation(run);
    expect(run).not.toHaveBeenCalled();
  });

  it("given one frame > then it still waits — one frame only clears this commit", () => {
    const run = vi.fn();
    deferRootNavigation(run);
    flushFrame();
    expect(run).not.toHaveBeenCalled();
  });

  it("given two frames > then it navigates exactly once", () => {
    const run = vi.fn();
    deferRootNavigation(run);
    flushFrame();
    flushFrame();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("given cancel before any frame > then it never navigates", () => {
    const run = vi.fn();
    deferRootNavigation(run)();
    flushFrame();
    flushFrame();
    expect(run).not.toHaveBeenCalled();
  });

  it("given cancel between the two frames > then it still never navigates", () => {
    // The real unmount race: the screen is torn down after the first frame has
    // already run, so the inner handle is the one that has to be cancelled.
    const run = vi.fn();
    const cancel = deferRootNavigation(run);
    flushFrame();
    cancel();
    flushFrame();
    expect(run).not.toHaveBeenCalled();
  });
});
