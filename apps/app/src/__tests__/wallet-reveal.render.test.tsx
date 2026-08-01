import { act, render, renderHook } from "@testing-library/react";
import { Animated, Dimensions } from "react-native";
import { describe, expect, it, vi } from "vitest";

import { lightColors } from "@mobile/theme/colorPalettes";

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
    // Minimal linear interpolation — enough for WalletRevealOverlay's render
    // tests, which assert on presence/absence of the circle, not its scale.
    interpolate({ inputRange, outputRange }: { inputRange: number[]; outputRange: number[] }) {
      const [inputStart, inputEnd] = inputRange;
      const [outputStart, outputEnd] = outputRange;
      if (inputEnd === inputStart) return outputStart;
      const ratio = (this.value - inputStart) / (inputEnd - inputStart);
      return outputStart + ratio * (outputEnd - outputStart);
    }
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
  const actual = await vi.importActual<{ Animated: { View: unknown } }>(
    "react-native-web",
  );
  return {
    ...actual,
    Animated: {
      // View stays the real react-native-web component — WalletRevealOverlay
      // renders <Animated.View>, and only Value/timing need faking.
      View: actual.Animated.View,
      Value: animatedMocks.MockAnimatedValue,
      timing: (_value: unknown, config: { duration?: number }) =>
        new animatedMocks.MockCompositeAnimation(config?.duration ?? 0),
    },
  };
});

import { useWalletReveal } from "@mobile/hooks/useWalletReveal";
import { WalletRevealOverlay } from "@mobile/components/WalletRevealOverlay";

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

describe("WalletRevealOverlay", () => {
  it("given inactive > then renders nothing", () => {
    const { queryByTestId } = render(
      <WalletRevealOverlay
        origin={{ x: 10, y: 20 }}
        progress={new Animated.Value(0)}
        active={false}
      />,
    );

    expect(queryByTestId("wallet-reveal-circle")).toBeNull();
  });

  it("given active with an origin > then renders the circle", () => {
    const { queryByTestId } = render(
      <WalletRevealOverlay
        origin={{ x: 10, y: 20 }}
        progress={new Animated.Value(0)}
        active
      />,
    );

    expect(queryByTestId("wallet-reveal-circle")).not.toBeNull();
  });

  it("given active without an origin > then renders nothing", () => {
    const { queryByTestId } = render(
      <WalletRevealOverlay
        origin={null}
        progress={new Animated.Value(0)}
        active
      />,
    );

    expect(queryByTestId("wallet-reveal-circle")).toBeNull();
  });

  it("given an origin and a fixed window size > then the circle's geometry and colour match the formula", () => {
    // Fixed window size so the expected radius is deterministic rather than
    // depending on happy-dom's default viewport.
    const dimensionsSpy = vi
      .spyOn(Dimensions, "get")
      .mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });

    try {
      const { getByTestId } = render(
        <WalletRevealOverlay
          origin={{ x: 100, y: 200 }}
          progress={new Animated.Value(0)}
          active
        />,
      );

      const circle = getByTestId("wallet-reveal-circle");
      const style = getComputedStyle(circle);
      const expectedRadius = Math.ceil(Math.sqrt(400 * 400 + 800 * 800));

      expect(style.width).toBe(`${expectedRadius * 2}px`);
      expect(style.height).toBe(`${expectedRadius * 2}px`);
      expect(style.borderRadius).toBe(`${expectedRadius}px`);
      expect(style.left).toBe(`${100 - expectedRadius}px`);
      expect(style.top).toBe(`${200 - expectedRadius}px`);
      expect(style.backgroundColor).toBe(hexToRgb(lightColors.primaryDark));
    } finally {
      dimensionsSpy.mockRestore();
    }
  });

  it("given a progress value > then interpolate is called with the reveal's range and its result becomes the circle's scale", () => {
    // A value real interpolation could never coincidentally produce (default
    // progress is 0, which would legitimately interpolate to 0), so finding
    // it in the rendered style proves the spy's return value reached the DOM
    // rather than some other, coincidentally-matching number.
    const SENTINEL_SCALE = 7.75;
    const progress = new Animated.Value(0);
    const interpolateSpy = vi
      .spyOn(progress, "interpolate")
      // The mocked MockAnimatedValue#interpolate returns a plain number at
      // runtime; the real Animated.Value#interpolate types return an
      // AnimatedInterpolation, so the sentinel needs a type-only cast here.
      .mockReturnValue(
        SENTINEL_SCALE as unknown as Animated.AnimatedInterpolation<number>,
      );

    const { getByTestId } = render(
      <WalletRevealOverlay
        origin={{ x: 10, y: 20 }}
        progress={progress}
        active
      />,
    );

    expect(interpolateSpy).toHaveBeenCalledWith({
      inputRange: [0, 1],
      outputRange: [0, 1],
    });

    const circle = getByTestId("wallet-reveal-circle");
    const transform = getComputedStyle(circle).transform;
    expect(transform).toBe(`scale(${SENTINEL_SCALE})`);
  });
});

function hexToRgb(hex: string): string {
  const [, r, g, b] =
    /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) ?? [];
  if (!r || !g || !b) {
    throw new Error(`hexToRgb: not a #rrggbb hex colour: ${hex}`);
  }
  // happy-dom's computed-style serializer renders backgroundColor as rgba
  // with an explicit two-decimal alpha, even for fully opaque colours.
  return `rgba(${parseInt(r, 16)}, ${parseInt(g, 16)}, ${parseInt(b, 16)}, 1.00)`;
}
