import { describe, expect, it } from "vitest";

import {
  classifyAppStateTransition,
  computeSessionDurationS,
  computeTimeSinceLastOpenH,
  isFirstInstall,
  nextLifecycleState,
} from "@mobile/analytics/appLifecycleCore";

describe("isFirstInstall", () => {
  it("given no installedAt > then true", () => {
    expect(isFirstInstall({})).toBe(true);
  });

  it("given an installedAt already recorded > then false", () => {
    expect(isFirstInstall({ installedAt: 100 })).toBe(false);
  });
});

describe("computeTimeSinceLastOpenH", () => {
  it("given no lastOpenAt (first-ever open) > then undefined", () => {
    expect(computeTimeSinceLastOpenH(1_000, undefined)).toBeUndefined();
  });

  it("given 2 hours elapsed since last open > then 2", () => {
    const twoHoursMs = 2 * 3_600_000;
    expect(computeTimeSinceLastOpenH(twoHoursMs, 0)).toBe(2);
  });

  it("given a fractional gap > then rounds to 2 decimal places", () => {
    const ninetyMinutesMs = 90 * 60_000;
    expect(computeTimeSinceLastOpenH(ninetyMinutesMs, 0)).toBe(1.5);
  });

  it("given clock skew (now before lastOpenAt) > then undefined", () => {
    expect(computeTimeSinceLastOpenH(0, 1_000)).toBeUndefined();
  });
});

describe("nextLifecycleState", () => {
  it("given first install > then installedAt and lastOpenAt both become now", () => {
    expect(nextLifecycleState({}, 500)).toEqual({
      installedAt: 500,
      lastOpenAt: 500,
    });
  });

  it("given an existing install > then installedAt is preserved and lastOpenAt refreshes", () => {
    expect(nextLifecycleState({ installedAt: 100, lastOpenAt: 200 }, 900)).toEqual({
      installedAt: 100,
      lastOpenAt: 900,
    });
  });
});

describe("classifyAppStateTransition", () => {
  it("active -> background > then backgrounded", () => {
    expect(classifyAppStateTransition("active", "background")).toBe("backgrounded");
  });

  it("active -> inactive > then backgrounded", () => {
    expect(classifyAppStateTransition("active", "inactive")).toBe("backgrounded");
  });

  it("background -> active > then foregrounded", () => {
    expect(classifyAppStateTransition("background", "active")).toBe("foregrounded");
  });

  it("inactive -> active > then foregrounded", () => {
    expect(classifyAppStateTransition("inactive", "active")).toBe("foregrounded");
  });

  it("active -> active > then none", () => {
    expect(classifyAppStateTransition("active", "active")).toBe("none");
  });

  it("background -> inactive > then none (never touched active)", () => {
    expect(classifyAppStateTransition("background", "inactive")).toBe("none");
  });
});

describe("computeSessionDurationS", () => {
  it("given 5000ms elapsed > then 5 seconds", () => {
    expect(computeSessionDurationS(5_000, 0)).toBe(5);
  });

  it("given negative elapsed (clock skew) > then clamped to 0", () => {
    expect(computeSessionDurationS(0, 5_000)).toBe(0);
  });
});
