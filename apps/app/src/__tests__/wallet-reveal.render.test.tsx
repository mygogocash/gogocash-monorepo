import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const reducedMotion = vi.hoisted(() => ({ value: false }));

const animatedMocks = vi.hoisted(() => {
  class MockAnimatedValue {
    constructor(private value: number = 0) {}
    setValue(v: number) { this.value = v; }
    getValue() { return this.value; }
  }

  class MockCompositeAnimation {
    private callback?: () => void;

    start(callback?: () => void) {
      this.callback = callback;
      if (callback) setTimeout(callback, 0);
    }

    stop() {
      // Match real Animated.timing().stop() semantics: invoke callback
      if (this.callback) {
        this.callback();
      }
    }
  }

  return { MockAnimatedValue, MockCompositeAnimation };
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

  it("given motion is allowed > then activates and records the origin", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 187, y: 700 }, onNavigate);
    });

    expect(result.current.active).toBe(true);
    expect(result.current.origin).toEqual({ x: 187, y: 700 });
  });

  it("given motion is allowed > then progress value is initialized and animation would start", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 100, y: 200 }, onNavigate);
    });

    // Verify active state and origin are set (animation START side effects)
    expect(result.current.active).toBe(true);
    expect(result.current.origin).toEqual({ x: 100, y: 200 });
    // Progress value is created and set to 0 to start animation
    expect(result.current.progress.getValue()).toBe(0);
  });

  it("given unmount during animation > then cleanup runs without error", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result, unmount } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 100, y: 200 }, onNavigate);
    });

    expect(result.current.active).toBe(true);

    // Unmount triggers the cleanup function in useEffect
    // The cleanup calls animation.current.stop() which now properly invokes the callback
    // This should not throw an error
    expect(() => {
      act(() => {
        unmount();
      });
    }).not.toThrow();
  });
});
