import { afterEach, describe, expect, it, vi } from "vitest";

import {
  shouldAskTrackingOnLaunch,
  startTrackingPromptOnLaunch,
  toTrackingPromptStatus,
  TRACKING_PROMPT_MAX_ATTEMPTS,
  TRACKING_PROMPT_SETTLE_MS,
  type TrackingPromptOnLaunchDeps,
  type TrackingPromptStatus,
} from "./trackingPromptOnLaunch";

type Listener = (state: string) => void;

/**
 * Fake dependencies. `emit` changes the app state and notifies the subscribed
 * listeners, the way AppState does, and `listenerCount` shows what is still
 * subscribed. The status functions default to "undetermined" then "granted".
 */
function fakeDeps(
  overrides: Partial<TrackingPromptOnLaunchDeps> = {},
  initialState = "active",
) {
  let state = initialState;
  const listeners: Listener[] = [];
  const deps: TrackingPromptOnLaunchDeps = {
    platformOS: "ios",
    adsEnabled: true,
    getStatus: vi.fn(async (): Promise<TrackingPromptStatus> => "undetermined"),
    requestPrompt: vi.fn(async (): Promise<TrackingPromptStatus> => "granted"),
    currentAppState: () => state,
    onAppStateChange: vi.fn((listener: Listener) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index !== -1) listeners.splice(index, 1);
      };
    }),
    wait: vi.fn(async () => undefined),
    ...overrides,
  };
  return {
    deps,
    emit(next: string) {
      state = next;
      for (const listener of [...listeners]) listener(next);
    },
    listenerCount: () => listeners.length,
  };
}

/** A settle wait that stays pending until `release`, so a test can move the app mid-wait. */
function gatedWait() {
  let pending: Array<() => void> = [];
  return {
    wait: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          pending.push(resolve);
        }),
    ),
    release() {
      const resolvers = pending;
      pending = [];
      for (const resolve of resolvers) resolve();
    },
  };
}

/** Lets the pending promise chain run until it next has to wait on a timer. */
function settle() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("shouldAskTrackingOnLaunch", () => {
  it("given ios with rewarded ads on > then it asks", () => {
    expect(shouldAskTrackingOnLaunch("ios", true)).toBe(true);
  });

  it("given ios with rewarded ads off, android, or web > then it does not ask", () => {
    expect(shouldAskTrackingOnLaunch("ios", false)).toBe(false);
    expect(shouldAskTrackingOnLaunch("android", true)).toBe(false);
    expect(shouldAskTrackingOnLaunch("web", true)).toBe(false);
  });
});

describe("startTrackingPromptOnLaunch", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const [platformOS, adsEnabled] of [
    ["android", true],
    ["web", true],
    ["ios", false],
  ] as const) {
    it(`given ${platformOS} with ads ${adsEnabled ? "on" : "off"} > then it never reads status, asks, or subscribes`, async () => {
      const fake = fakeDeps({ platformOS, adsEnabled });
      const stop = startTrackingPromptOnLaunch(fake.deps);
      await settle();
      expect(fake.deps.onAppStateChange).not.toHaveBeenCalled();
      expect(fake.deps.getStatus).not.toHaveBeenCalled();
      expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
      expect(() => stop()).not.toThrow();
    });
  }

  it("given ios with ads on, active, and no answer yet > then it asks once, after the settle wait", async () => {
    const fake = fakeDeps();
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.wait).toHaveBeenCalledWith(TRACKING_PROMPT_SETTLE_MS);
    expect(fake.deps.getStatus).toHaveBeenCalledTimes(1);
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount()).toBe(0);

    fake.emit("active");
    await settle();
    expect(fake.deps.getStatus).toHaveBeenCalledTimes(1);
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    stop();
  });

  for (const status of ["granted", "denied"] as const) {
    it(`given ios with ads on and status already ${status} > then it never asks and unsubscribes`, async () => {
      const fake = fakeDeps({ getStatus: vi.fn(async () => status) });
      const stop = startTrackingPromptOnLaunch(fake.deps);
      await settle();
      expect(fake.deps.getStatus).toHaveBeenCalledTimes(1);
      expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
      expect(fake.listenerCount()).toBe(0);
      stop();
    });
  }

  it("given ios with ads on and the app in the background > then it reads nothing until active, then asks once", async () => {
    const fake = fakeDeps({}, "background");
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.getStatus).not.toHaveBeenCalled();
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    expect(fake.listenerCount()).toBe(1);

    fake.emit("active");
    await settle();
    expect(fake.deps.getStatus).toHaveBeenCalledTimes(1);
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    stop();
  });

  it("given the app leaves active during the settle wait > then it does not ask, and the next active event asks", async () => {
    const gate = gatedWait();
    const fake = fakeDeps({ wait: gate.wait });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();

    fake.emit("background");
    gate.release();
    await settle();
    expect(fake.deps.getStatus).not.toHaveBeenCalled();
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();

    fake.emit("active");
    gate.release();
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    stop();
  });

  it("given requestPrompt keeps returning undetermined > then it retries only on later active events, at most three asks in total", async () => {
    const fake = fakeDeps({
      getStatus: vi.fn(async () => "undetermined" as const),
      requestPrompt: vi.fn(async () => "undetermined" as const),
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount()).toBe(1);

    for (let round = 0; round < 6; round += 1) {
      fake.emit("background");
      fake.emit("active");
      await settle();
    }
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(
      TRACKING_PROMPT_MAX_ATTEMPTS,
    );
    expect(fake.listenerCount()).toBe(0);
    stop();
  });

  it("given two active events while the first settle wait is pending > then exactly one status read and one ask", async () => {
    const gate = gatedWait();
    const fake = fakeDeps({ wait: gate.wait });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();

    fake.emit("active");
    fake.emit("active");
    gate.release();
    await settle();
    expect(fake.deps.getStatus).toHaveBeenCalledTimes(1);
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    stop();
  });

  it("given getStatus rejects > then it never asks, never rejects, logs nothing, and unsubscribes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const fake = fakeDeps({
      getStatus: vi.fn(async (): Promise<TrackingPromptStatus> => {
        throw new Error("Cannot find native module ExpoTrackingTransparency");
      }),
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    expect(fake.listenerCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    stop();
  });

  it("given requestPrompt rejects > then it asks once, never rejects, logs nothing, and unsubscribes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const fake = fakeDeps({
      requestPrompt: vi.fn(async (): Promise<TrackingPromptStatus> => {
        throw new Error("Cannot find native module ExpoTrackingTransparency");
      }),
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    stop();
  });

  it("given stop before the settle wait resolves > then it reads nothing and asks nothing, and a second stop is safe", async () => {
    const gate = gatedWait();
    const fake = fakeDeps({ wait: gate.wait });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();

    stop();
    gate.release();
    await settle();
    expect(fake.deps.getStatus).not.toHaveBeenCalled();
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    expect(fake.listenerCount()).toBe(0);
    expect(() => stop()).not.toThrow();
  });
});

describe("toTrackingPromptStatus", () => {
  it("given granted, denied, undetermined, or an unknown string > then the first three map through and the unknown one is undetermined", () => {
    expect(toTrackingPromptStatus("granted")).toBe("granted");
    expect(toTrackingPromptStatus("denied")).toBe("denied");
    expect(toTrackingPromptStatus("undetermined")).toBe("undetermined");
    expect(toTrackingPromptStatus("not-a-status")).toBe("undetermined");
  });
});
