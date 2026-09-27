import { act, renderHook, waitFor } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resetCustomerShellLaunchSourceForTests,
  useCustomerShellLaunchHold,
} from "@mobile/navigation/CustomerShellProvider";
import {
  createCustomerShellLaunchSource,
  type CustomerShellLaunchDeps,
  type CustomerShellLaunchSource,
} from "@mobile/navigation/customerShellVariant";

/*
 * Launch 1 on a fresh install waits (bounded) for the market's shell; a
 * returning launch never does. The hook reads the launch source; a fake one
 * stands in so each path is driven step by step.
 */

function fakeSource(initial: { settled: boolean; remembered: boolean | null }) {
  const state = { ...initial };
  const listeners = new Set<() => void>();
  const source: CustomerShellLaunchSource = {
    start: () => undefined,
    settled: () => state.settled,
    remembered: () => state.remembered,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    resolve: () => "legacy",
  };
  return {
    source,
    set(next: Partial<typeof state>) {
      Object.assign(state, next);
      act(() => {
        for (const listener of listeners) listener();
      });
    },
  };
}

const originalPlatform = Platform.OS;

beforeEach(() => {
  // The render suite runs on react-native-web; the hold is native-only.
  Platform.OS = "android";
});

afterEach(() => {
  Platform.OS = originalPlatform;
  resetCustomerShellLaunchSourceForTests(null);
});

describe("useCustomerShellLaunchHold", () => {
  it("fresh install > holds until the shell settles, then releases", () => {
    const fake = fakeSource({ settled: false, remembered: false });
    resetCustomerShellLaunchSourceForTests(fake.source);
    const { result } = renderHook(() => useCustomerShellLaunchHold());
    expect(result.current).toBe(true);
    fake.set({ settled: true });
    expect(result.current).toBe(false);
  });

  it("returning launch > never holds, Launch V2 overlay or not (a member never waits for the network)", () => {
    const fake = fakeSource({ settled: false, remembered: true });
    resetCustomerShellLaunchSourceForTests(fake.source);
    const { result } = renderHook(() => useCustomerShellLaunchHold());
    expect(result.current).toBe(false);
  });

  it("fresh install > holds until the store read and the shell answer (or the budget) land", () => {
    const fake = fakeSource({ settled: false, remembered: null });
    resetCustomerShellLaunchSourceForTests(fake.source);
    const { result } = renderHook(() => useCustomerShellLaunchHold());
    expect(result.current).toBe(true);
    fake.set({ remembered: false });
    expect(result.current).toBe(true);
    fake.set({ settled: true });
    expect(result.current).toBe(false);
  });

  it("once released > never holds again this launch (the routed tree must not unmount)", () => {
    const fake = fakeSource({ settled: false, remembered: null });
    resetCustomerShellLaunchSourceForTests(fake.source);
    const { result, rerender } = renderHook(() => useCustomerShellLaunchHold());
    expect(result.current).toBe(true);
    fake.set({ settled: true });
    expect(result.current).toBe(false);
    // Only a test reset can un-settle a source; the latch must hold anyway.
    fake.set({ settled: false, remembered: false });
    rerender();
    expect(result.current).toBe(false);
  });

  it("web > never holds", () => {
    Platform.OS = "web";
    const fake = fakeSource({ settled: false, remembered: null });
    resetCustomerShellLaunchSourceForTests(fake.source);
    const { result } = renderHook(() => useCustomerShellLaunchHold());
    expect(result.current).toBe(false);
  });
});

describe("useCustomerShellLaunchHold: an existing member's first launch after this update", () => {
  /*
   * The shell store is new, so nothing is remembered yet; the onboarding seen
   * flag or a cached session still says this device launched before. A real
   * source with the chrome still in flight drives the hook.
   */
  function realSource(readReturningMarker: () => Promise<boolean>) {
    const deps: CustomerShellLaunchDeps = {
      fetchShell: () => new Promise(() => {}),
      store: async () => ({ getItem: () => null, setItem: () => undefined }),
      readReturningMarker,
      readRegionPick: async () => null,
      detectRegion: () => "TH",
      readSessionMarket: () => null,
      resolveMarket: (session, region) => (session ?? region).toUpperCase(),
      readExperiment: () => "legacy",
      setTimer: () => undefined,
    };
    const source = createCustomerShellLaunchSource(deps);
    source.start();
    return source;
  }

  it("given a returning marker > releases without waiting for the network", async () => {
    resetCustomerShellLaunchSourceForTests(realSource(async () => true));
    const { result } = renderHook(() => useCustomerShellLaunchHold());
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("given no marker (a fresh install) > keeps holding for the shell answer", async () => {
    resetCustomerShellLaunchSourceForTests(realSource(async () => false));
    const { result } = renderHook(() => useCustomerShellLaunchHold());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current).toBe(true);
  });
});
