import { afterEach, describe, expect, it, vi } from "vitest";

const getFeatureFlagMock = vi.fn<(key: string) => string | boolean | undefined>();

vi.mock("@mobile/analytics/createPostHogClient", () => ({
  posthogAnalytics: {
    getFeatureFlag: (key: string) => getFeatureFlagMock(key),
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

async function loadGetUiFlag() {
  const mod = await import("@mobile/analytics/uiFlags");
  return mod.getUiFlag;
}

describe("uiFlags > getUiFlag", () => {
  it("given PostHog returns a matching-type value > then returns it", async () => {
    getFeatureFlagMock.mockReturnValue(true);
    const getUiFlag = await loadGetUiFlag();
    expect(getUiFlag("some-flag", false, [false, true])).toBe(true);
  });

  it("given PostHog returns a string variant matching the default's type > then returns it", async () => {
    getFeatureFlagMock.mockReturnValue("variant-b");
    const getUiFlag = await loadGetUiFlag();
    expect(
      getUiFlag("some-flag", "control", ["control", "variant-b"]),
    ).toBe("variant-b");
  });

  it("given PostHog returns undefined (flag not configured) > then returns safeDefault", async () => {
    getFeatureFlagMock.mockReturnValue(undefined);
    const getUiFlag = await loadGetUiFlag();
    expect(getUiFlag("missing-flag", "control", ["control", "test"])).toBe(
      "control",
    );
  });

  it("given PostHog returns a value of the wrong type > then returns safeDefault (fail closed on shape mismatch)", async () => {
    getFeatureFlagMock.mockReturnValue("unexpected-string" as unknown as boolean);
    const getUiFlag = await loadGetUiFlag();
    expect(getUiFlag("bool-flag", false, [false, true])).toBe(false);
  });

  it("given the PostHog call throws > then returns safeDefault (analytics must never take the app down)", async () => {
    getFeatureFlagMock.mockImplementation(() => {
      throw new Error("SDK unavailable");
    });
    const getUiFlag = await loadGetUiFlag();
    expect(getUiFlag("any-flag", "fallback", ["fallback", "test"])).toBe(
      "fallback",
    );
  });

  it("given getFeatureFlag is not implemented on the platform contract > then returns safeDefault", async () => {
    vi.resetModules();
    vi.doMock("@mobile/analytics/createPostHogClient", () => ({
      posthogAnalytics: {},
    }));
    const getUiFlag = await loadGetUiFlag();
    expect(getUiFlag("any-flag", "fallback", ["fallback", "test"])).toBe(
      "fallback",
    );
  });

  it("given an unreviewed string variant > then returns safeDefault", async () => {
    getFeatureFlagMock.mockReturnValue("variant-c");
    const getUiFlag = await loadGetUiFlag();
    expect(
      getUiFlag("some-flag", "control", ["control", "variant-b"]),
    ).toBe("control");
  });
});
