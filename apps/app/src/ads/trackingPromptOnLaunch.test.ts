import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { captureHandledException } from "@mobile/observability/client";

import {
  _resetTrackingPromptSettleForTesting,
  defaultTrackingPromptDeps,
  shouldAskTrackingOnLaunch,
  startTrackingPromptOnLaunch,
  toTrackingPromptStatus,
  trackingPromptOnLaunchSettled,
  TRACKING_PROMPT_MAX_ATTEMPTS,
  TRACKING_PROMPT_SETTLE_MS,
  type TrackingPromptOnLaunchDeps,
  type TrackingPromptStatus,
} from "./trackingPromptOnLaunch";

// The real dependencies read these modules, so each one is replaced here.
const native = vi.hoisted(() => ({
  appState: { addEventListener: vi.fn(), currentState: "active" },
  platform: { OS: "ios" },
}));
const flags = vi.hoisted(() => ({ isRewardedAdsEnabled: vi.fn(() => true) }));
const tracking = vi.hoisted(() => ({
  getTrackingPermissionsAsync: vi.fn(async () => ({ status: "undetermined" })),
  requestTrackingPermissionsAsync: vi.fn(async () => ({ status: "granted" })),
}));

vi.mock("react-native", () => ({
  AppState: native.appState,
  Platform: native.platform,
}));
vi.mock("@mobile/config/featureFlags", () => ({
  isRewardedAdsEnabled: flags.isRewardedAdsEnabled,
}));
vi.mock("expo-tracking-transparency", () => tracking);
vi.mock("@mobile/observability/client", () => ({
  captureHandledException: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  native.platform.OS = "ios";
  native.appState.currentState = "active";
  flags.isRewardedAdsEnabled.mockReturnValue(true);
  _resetTrackingPromptSettleForTesting();
});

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

  it("given requestPrompt keeps returning undetermined while the app stays active > then it asks again after the settle wait, with no new active event, and stops at three asks", async () => {
    const fake = fakeDeps({
      getStatus: vi.fn(async () => "undetermined" as const),
      requestPrompt: vi.fn(async () => "undetermined" as const),
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.wait).toHaveBeenCalledTimes(3);
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(3);
    expect(fake.listenerCount()).toBe(0);

    for (let round = 0; round < 6; round += 1) {
      fake.emit("background");
      fake.emit("active");
      await settle();
    }
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(3);
    stop();
  });

  it("given the module is stopped while requestPrompt is pending > then an undetermined answer starts no further ask", async () => {
    let stopModule: () => void = () => undefined;
    const fake = fakeDeps({
      requestPrompt: vi.fn(async () => {
        stopModule();
        return "undetermined" as const;
      }),
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    stopModule = stop;
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(fake.deps.wait).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount()).toBe(0);
    stop();
  });

  it("given the app leaves active while requestPrompt is pending > then an undetermined answer waits for the next active event", async () => {
    let emit: (state: string) => void = () => undefined;
    const fake = fakeDeps({
      requestPrompt: vi.fn(async () => {
        emit("background");
        return "undetermined" as const;
      }),
    });
    emit = fake.emit;
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount()).toBe(1);

    emit("active");
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(2);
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

  it("given getStatus rejects > then it reports the error once, never asks, and unsubscribes", async () => {
    const failure = new Error(
      "Cannot find native module ExpoTrackingTransparency",
    );
    const fake = fakeDeps({
      getStatus: vi.fn(async (): Promise<TrackingPromptStatus> => {
        throw failure;
      }),
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(captureHandledException).toHaveBeenCalledTimes(1);
    expect(captureHandledException).toHaveBeenCalledWith(failure, {
      area: "tracking_prompt_on_launch",
    });
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    expect(fake.listenerCount()).toBe(0);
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

  it("given an ask is in flight > then an active event starts no second ask, the retry waits for the flag to clear, and at most one ask is pending with three in total", async () => {
    const answers: Array<(status: TrackingPromptStatus) => void> = [];
    let pendingNow = 0;
    let maxPending = 0;
    const fake = fakeDeps({
      requestPrompt: vi.fn(
        () =>
          new Promise<TrackingPromptStatus>((resolve) => {
            pendingNow += 1;
            maxPending = Math.max(maxPending, pendingNow);
            answers.push((status) => {
              pendingNow -= 1;
              resolve(status);
            });
          }),
      ),
    });
    const answer = (status: TrackingPromptStatus) => {
      const next = answers.shift();
      if (!next) throw new Error("no ask is pending");
      next(status);
    };
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);

    fake.emit("active");
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);

    answer("undetermined");
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(2);

    fake.emit("active");
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(2);

    answer("undetermined");
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(3);

    answer("undetermined");
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(3);
    expect(maxPending).toBe(1);
    expect(fake.listenerCount()).toBe(0);
    stop();
  });

  it("given the module is stopped while getStatus is pending > then an undetermined answer starts no ask", async () => {
    let answerStatus: (status: TrackingPromptStatus) => void = () => undefined;
    const fake = fakeDeps({
      getStatus: vi.fn(
        () =>
          new Promise<TrackingPromptStatus>((resolve) => {
            answerStatus = resolve;
          }),
      ),
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.getStatus).toHaveBeenCalledTimes(1);

    stop();
    answerStatus("undetermined");
    await settle();
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    expect(fake.listenerCount()).toBe(0);
  });

  it("given the failure report runs > then the listener is already removed, so a report that throws cannot keep it alive", async () => {
    // The reporter records the listener count when it is called. A throwing
    // mock would leave attempt() rejecting unhandled, which Vitest reports as a
    // run error, so this mock returns normally and checks the order instead.
    let listenersWhenReported = -1;
    const fake = fakeDeps({
      getStatus: vi.fn(async (): Promise<TrackingPromptStatus> => {
        throw new Error("Cannot find native module ExpoTrackingTransparency");
      }),
    });
    vi.mocked(captureHandledException).mockImplementationOnce(() => {
      listenersWhenReported = fake.listenerCount();
    });
    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(captureHandledException).toHaveBeenCalledTimes(1);
    expect(listenersWhenReported).toBe(0);
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    stop();
  });
});

describe("trackingPromptOnLaunchSettled", () => {
  for (const [platformOS, adsEnabled] of [
    ["android", true],
    ["web", true],
    ["ios", false],
  ] as const) {
    it(`given ${platformOS} with ads ${adsEnabled ? "on" : "off"} > then it resolves at once, because no launch ask will run`, async () => {
      await expect(
        trackingPromptOnLaunchSettled(platformOS, adsEnabled),
      ).resolves.toBeUndefined();
    });
  }

  it("given ios with ads on and the ask still open > then it stays pending until the flow answers", async () => {
    let answer: (status: TrackingPromptStatus) => void = () => undefined;
    const fake = fakeDeps({
      requestPrompt: vi.fn(
        () =>
          new Promise<TrackingPromptStatus>((resolve) => {
            answer = resolve;
          }),
      ),
    });
    const settled = vi.fn();
    void trackingPromptOnLaunchSettled("ios", true).then(settled);

    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();

    answer("granted");
    await settle();
    expect(settled).toHaveBeenCalledTimes(1);
    stop();
  });

  it("given ios with ads on and the status already answered > then it resolves once the flow stops, and not before", async () => {
    const fake = fakeDeps({
      getStatus: vi.fn(async (): Promise<TrackingPromptStatus> => "granted"),
    });
    const settled = vi.fn();
    void trackingPromptOnLaunchSettled("ios", true).then(settled);
    await settle();
    expect(settled).not.toHaveBeenCalled();

    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(1);
    stop();
  });

  it("given ios with ads on and the module is stopped during the settle wait > then it resolves", async () => {
    const fake = fakeDeps({
      wait: vi.fn(
        () =>
          new Promise<void>(() => {
            // Never resolves: the flow stays in its settle wait until it is stopped.
          }),
      ),
    });
    const settled = vi.fn();
    void trackingPromptOnLaunchSettled("ios", true).then(settled);

    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();
    expect(settled).not.toHaveBeenCalled();

    stop();
    await settle();
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("given the first ask is not shown (undetermined) > then the settle stays pending through the retry wait, and resolves after the retry is answered", async () => {
    const answers: TrackingPromptStatus[] = ["undetermined", "denied"];
    const gate = gatedWait();
    const fake = fakeDeps({
      wait: gate.wait,
      requestPrompt: vi.fn(
        async (): Promise<TrackingPromptStatus> => answers.shift() ?? "granted",
      ),
    });
    const settled = vi.fn();
    void trackingPromptOnLaunchSettled("ios", true).then(settled);

    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();

    gate.release(); // the first settle wait ends and the first ask is not shown
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled(); // the retry can still show the prompt

    gate.release(); // the retry wait ends and the second ask is answered
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(2);
    expect(settled).toHaveBeenCalledTimes(1);
    stop();
  });

  it("given the app leaves active during the settle wait > then the settle stays pending, and resolves after the next active event's ask is answered", async () => {
    const gate = gatedWait();
    const fake = fakeDeps({ wait: gate.wait });
    const settled = vi.fn();
    void trackingPromptOnLaunchSettled("ios", true).then(settled);

    const stop = startTrackingPromptOnLaunch(fake.deps);
    await settle();

    fake.emit("background");
    gate.release(); // the attempt sees the app is not active and waits for "active"
    await settle();
    expect(fake.deps.requestPrompt).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled(); // the next active event will still ask

    fake.emit("active");
    await settle();
    gate.release();
    await settle();
    expect(fake.deps.requestPrompt).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledTimes(1);
    stop();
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

describe("tracking prompt constants", () => {
  it("given the launch prompt > then it settles for one second and asks at most three times", () => {
    expect(TRACKING_PROMPT_SETTLE_MS).toBe(1000);
    expect(TRACKING_PROMPT_MAX_ATTEMPTS).toBe(3);
  });
});

describe("defaultTrackingPromptDeps", () => {
  it("given the device > then platformOS comes from react-native and adsEnabled from the rewarded-ads flag", () => {
    native.platform.OS = "android";
    flags.isRewardedAdsEnabled.mockReturnValue(false);
    const androidWithAdsOff = defaultTrackingPromptDeps();
    expect(androidWithAdsOff.platformOS).toBe("android");
    expect(androidWithAdsOff.adsEnabled).toBe(false);

    native.platform.OS = "ios";
    flags.isRewardedAdsEnabled.mockReturnValue(true);
    const iosWithAdsOn = defaultTrackingPromptDeps();
    expect(iosWithAdsOn.platformOS).toBe("ios");
    expect(iosWithAdsOn.adsEnabled).toBe(true);
  });

  for (const status of ["granted", "denied", "undetermined"] as const) {
    it(`given the OS reports ${status} > then getStatus maps it from getTrackingPermissionsAsync`, async () => {
      tracking.getTrackingPermissionsAsync.mockResolvedValueOnce({ status });
      await expect(defaultTrackingPromptDeps().getStatus()).resolves.toBe(
        status,
      );
      expect(tracking.getTrackingPermissionsAsync).toHaveBeenCalledTimes(1);
      expect(tracking.requestTrackingPermissionsAsync).not.toHaveBeenCalled();
    });

    it(`given the OS answers ${status} > then requestPrompt maps it from requestTrackingPermissionsAsync`, async () => {
      tracking.requestTrackingPermissionsAsync.mockResolvedValueOnce({
        status,
      });
      await expect(defaultTrackingPromptDeps().requestPrompt()).resolves.toBe(
        status,
      );
      expect(tracking.requestTrackingPermissionsAsync).toHaveBeenCalledTimes(1);
      expect(tracking.getTrackingPermissionsAsync).not.toHaveBeenCalled();
    });
  }

  it("given a listener > then it subscribes to the change event, and the unsubscribe removes that subscription", () => {
    const remove = vi.fn();
    native.appState.addEventListener.mockReturnValueOnce({ remove });
    const listener = vi.fn();
    const unsubscribe = defaultTrackingPromptDeps().onAppStateChange(listener);
    expect(native.appState.addEventListener).toHaveBeenCalledWith(
      "change",
      listener,
    );
    expect(remove).not.toHaveBeenCalled();
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("given the app in the background > then currentAppState reads AppState.currentState", () => {
    native.appState.currentState = "background";
    expect(defaultTrackingPromptDeps().currentAppState()).toBe("background");
    native.appState.currentState = "active";
    expect(defaultTrackingPromptDeps().currentAppState()).toBe("active");
  });
});
