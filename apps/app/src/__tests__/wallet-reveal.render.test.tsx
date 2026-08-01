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
    private callback?: (result: { finished: boolean }) => void;

    start(callback?: (result: { finished: boolean }) => void) {
      this.callback = callback;
      state.lastCallback = callback;
      if (callback) setTimeout(() => callback({ finished: true }), 0);
    }

    stop() {
      // Match real Animated.timing().stop() semantics: invoke callback with finished=false
      if (this.callback) {
        this.callback({ finished: false });
      }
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
      timing: () => new animatedMocks.MockCompositeAnimation(),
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

  it("given motion allowed > then schedules onNavigate at 60% of animation duration", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const setTimeoutSpy = vi.spyOn(global, 'setTimeout');

    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 1, y: 2 }, onNavigate);
    });

    // Verify setTimeout was called with 192ms delay (60% of 320ms)
    const navigateTimerCall = setTimeoutSpy.mock.calls.find(
      ([_, delay]) => delay === 192
    );
    expect(navigateTimerCall).toBeDefined();
    expect(navigateTimerCall?.[0]).toBe(onNavigate);

    // Verify the animation callback is also queued via setTimeout
    expect(setTimeoutSpy).toHaveBeenCalledWith(
      expect.any(Function),
      0
    );

    setTimeoutSpy.mockRestore();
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

  it("given unmount during animation > then stop() is called and clears navigation", () => {
    vi.useFakeTimers();
    try {
      reducedMotion.value = false;
      const onNavigate = vi.fn();

      const { result, unmount } = renderHook(() => useWalletReveal());

      act(() => {
        result.current.start({ x: 100, y: 200 }, onNavigate);
      });

      expect(result.current.active).toBe(true);
      expect(onNavigate).not.toHaveBeenCalled();

      // Unmount calls cleanup, which calls animation.stop()
      act(() => {
        unmount();
      });

      // The cleanup effect's stop() call invokes the animation callback with finished=false,
      // which sets active to false. Advancing timers after unmount verifies the 192ms
      // navigation timer was cleared during cleanup.
      act(() => {
        vi.advanceTimersByTime(200);
      });

      // If cleanup worked, onNavigate was NOT called (it would only be called at 192ms
      // if the timer wasn't cleared). With the real hook's clearTimeout in cleanup,
      // this verifies the timer is gone.
      expect(onNavigate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
