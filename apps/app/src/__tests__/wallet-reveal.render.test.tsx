import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const reducedMotion = vi.hoisted(() => ({ value: false }));

const animatedMocks = vi.hoisted(() => {
  // Storage for capturing animation callbacks and instances
  const state = {
    lastCallback: undefined as ((result: { finished: boolean }) => void) | undefined,
    lastAnimation: undefined as MockCompositeAnimation | undefined,
  };

  class MockAnimatedValue {
    constructor(private value: number = 0) {}
    setValue(v: number) { this.value = v; }
    getValue() { return this.value; }
  }

  class MockCompositeAnimation {
    private callback: ((result: { finished: boolean }) => void) | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    stopped = false;

    // Real Animated.timing completes after `duration` ms, not instantly. A
    // mock that resolves before that (e.g. a bare setTimeout(fn, 0)) races
    // ahead of anything the hook scheduled relative to that duration — the
    // exact bug this constructor param closes off. See
    // task-1-report.md "FIX REPORT 3" for the full trace.
    constructor(private readonly duration: number) {}

    start(callback?: (result: { finished: boolean }) => void) {
      this.callback = callback ?? null;
      state.lastCallback = callback;
      state.lastAnimation = this;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.callback?.({ finished: true });
      }, this.duration);
    }

    stop() {
      this.stopped = true;
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.callback?.({ finished: false });
    }
  }

  return { MockAnimatedValue, MockCompositeAnimation, state };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotion.value,
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual("react-native-web");
  return {
    ...actual,
    Animated: {
      Value: animatedMocks.MockAnimatedValue,
      timing: (_value: unknown, config: { duration?: number }) =>
        new animatedMocks.MockCompositeAnimation(config?.duration ?? 0),
    },
  };
});

import { useWalletReveal } from "@mobile/hooks/useWalletReveal";

describe("useWalletReveal", () => {
  it("given reduced motion > then navigates immediately without animating", () => {
    reducedMotion.value = true;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 10, y: 20 }, onNavigate);
    });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(result.current.active).toBe(false);
  });

  it("given a null origin > then still navigates rather than blocking the Wallet", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start(null, onNavigate);
    });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(result.current.active).toBe(false);
  });

  it("given motion allowed > then onNavigate fires at 60%, not before", () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    try {
      reducedMotion.value = false;
      const onNavigate = vi.fn();
      const { result } = renderHook(() => useWalletReveal());
      act(() => { result.current.start({ x: 1, y: 2 }, onNavigate); });

      act(() => { vi.advanceTimersByTime(191); });
      expect(onNavigate).not.toHaveBeenCalled();

      act(() => { vi.advanceTimersByTime(1); });
      expect(onNavigate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("given motion allowed > then active returns to false when animation completes", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 100, y: 200 }, onNavigate);
    });

    expect(result.current.active).toBe(true);

    // Get the stored callback from the mock and invoke it with finished=true
    act(() => {
      animatedMocks.state.lastCallback?.({ finished: true });
    });

    expect(result.current.active).toBe(false);
  });

  it("given unmount mid-animation > then the animation stops and no late navigate fires", () => {
    vi.useFakeTimers();
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result, unmount } = renderHook(() => useWalletReveal());
    act(() => { result.current.start({ x: 1, y: 2 }, onNavigate); });

    act(() => { unmount(); });
    expect(animatedMocks.state.lastAnimation?.stopped).toBe(true);

    act(() => { vi.advanceTimersByTime(500); });
    expect(onNavigate).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
