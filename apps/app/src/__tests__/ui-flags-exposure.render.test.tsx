import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state: {
    currentVariant: string | boolean | undefined;
    notifyFlagsReady: (() => void) | undefined;
  } = {
    currentVariant: undefined,
    notifyFlagsReady: undefined,
  };
  const getFeatureFlag = vi.fn(
    (_key: string, _options?: { sendEvent?: boolean }) =>
      state.currentVariant,
  );
  const unsubscribe = vi.fn();
  const onFeatureFlags = vi.fn((callback: () => void) => {
    state.notifyFlagsReady = callback;
    return unsubscribe;
  });
  return { getFeatureFlag, onFeatureFlags, state, unsubscribe };
});

vi.mock("@mobile/analytics/createPostHogClient", () => ({
  posthogAnalytics: {
    getFeatureFlag: mocks.getFeatureFlag,
    onFeatureFlags: mocks.onFeatureFlags,
  },
}));

import { useUiFlag } from "@mobile/analytics/uiFlags";

describe("useUiFlag experiment exposure", () => {
  beforeEach(() => {
    mocks.state.currentVariant = undefined;
    mocks.state.notifyFlagsReady = undefined;
    vi.clearAllMocks();
  });

  it("uses control while loading, then re-reads through the exposure-producing getter when flags become ready", () => {
    const { result, unmount } = renderHook(() =>
      useUiFlag<"control" | "test">(
        "gototrack-education-v1",
        "control",
        ["control", "test"],
      ),
    );

    expect(result.current).toBe("control");
    expect(mocks.onFeatureFlags).toHaveBeenCalledTimes(1);
    expect(mocks.getFeatureFlag).toHaveBeenCalledWith(
      "gototrack-education-v1",
      { sendEvent: false },
    );
    expect(mocks.getFeatureFlag).not.toHaveBeenCalledWith(
      "gototrack-education-v1",
      { sendEvent: true },
    );

    mocks.state.currentVariant = "test";
    act(() => mocks.state.notifyFlagsReady?.());

    expect(result.current).toBe("test");
    expect(mocks.getFeatureFlag).toHaveBeenCalledWith(
      "gototrack-education-v1",
      { sendEvent: true },
    );

    const exposureCalls = mocks.getFeatureFlag.mock.calls.filter(
      ([, options]) => options?.sendEvent === true,
    ).length;
    mocks.state.currentVariant = undefined;
    act(() => mocks.state.notifyFlagsReady?.());

    expect(result.current).toBe("control");
    expect(
      mocks.getFeatureFlag.mock.calls.filter(
        ([, options]) => options?.sendEvent === true,
      ),
    ).toHaveLength(exposureCalls);

    unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
