import { act, renderHook } from "@testing-library/react";
import { PixelRatio } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FoldFeatureSnapshot } from "@mobile/design/webDesignParity";

const windowSize = vi.hoisted(() => ({ width: 1024, height: 768 }));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ ...windowSize, fontScale: 1, scale: 2 }),
  };
});

import { useWindowLayout } from "@mobile/hooks/useWindowLayout";

type FoldListener = (snapshot: FoldFeatureSnapshot | null) => void;

/**
 * A fold event source shaped like the Android bridge: it reports fold bounds
 * in window pixels, at mount and whenever the posture changes.
 */
function foldSource() {
  let listener: FoldListener = () => undefined;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((callback: FoldListener) => {
    listener = callback;
    return unsubscribe;
  });
  const send = (snapshot: FoldFeatureSnapshot | null) => {
    act(() => {
      listener(snapshot);
    });
  };
  return { send, subscribe, unsubscribe };
}

describe("useWindowLayout fold events", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("given a fold reported after mount > then the layout carries its hinge in dp", () => {
    vi.spyOn(PixelRatio, "get").mockReturnValue(2);
    const source = foldSource();
    const { result } = renderHook(() => useWindowLayout(source.subscribe));

    expect(source.subscribe).toHaveBeenCalledTimes(1);
    expect(result.current.posture).toBe("unknown");
    expect(result.current.hingeBounds).toBeNull();

    // A vertical hinge down the middle of a 1024 dp window, in 2x pixels.
    source.send({
      bounds: { height: 1536, width: 0, x: 1024, y: 0 },
      isSeparating: true,
      orientation: "VERTICAL",
      state: "HALF_OPENED",
    });

    expect(result.current.posture).toBe("book");
    expect(result.current.isSeparating).toBe(true);
    expect(result.current.hingeBounds).toEqual({
      height: 768,
      width: 0,
      x: 512,
      y: 0,
    });
  });

  it("given the posture changes again > then the layout follows each event, and a cleared fold drops the hinge", () => {
    vi.spyOn(PixelRatio, "get").mockReturnValue(2);
    const source = foldSource();
    const { result } = renderHook(() => useWindowLayout(source.subscribe));

    source.send({
      bounds: { height: 1536, width: 0, x: 1024, y: 0 },
      isSeparating: false,
      orientation: "VERTICAL",
      state: "FLAT",
    });
    expect(result.current.posture).toBe("flat");
    expect(result.current.canDualPane).toBe(true);

    // Half open with the hinge across the window: tabletop shows one pane (D7).
    source.send({
      bounds: { height: 0, width: 2048, x: 0, y: 768 },
      isSeparating: true,
      orientation: "HORIZONTAL",
      state: "HALF_OPENED",
    });
    expect(result.current.posture).toBe("tabletop");
    expect(result.current.canDualPane).toBe(false);
    expect(result.current.hingeBounds).toEqual({
      height: 0,
      width: 1024,
      x: 0,
      y: 384,
    });

    source.send(null);
    expect(result.current.posture).toBe("unknown");
    expect(result.current.hingeBounds).toBeNull();
    expect(result.current.canDualPane).toBe(true);
  });

  it("given the window layout unmounts > then its fold subscription is released", () => {
    const source = foldSource();
    const { unmount } = renderHook(() => useWindowLayout(source.subscribe));

    expect(source.unsubscribe).not.toHaveBeenCalled();
    unmount();
    expect(source.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
