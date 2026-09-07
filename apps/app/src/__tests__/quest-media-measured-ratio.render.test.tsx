import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useMeasuredImageRatio } from "@mobile/quest/useMeasuredImageRatio";

/**
 * Both sub banners size to their own artwork rather than to the slot spec.
 *
 * The promo card already did this with the measurement written inline; the
 * how-to-earn card was still locked to the registry's 1216×930 and cropped
 * anything else with `resizeMode="cover"`. Rather than copy forty lines, the
 * measurement lives here once and both cards use it.
 *
 * `null` is the honest answer until a measurement lands, and stays the answer
 * if one never does — the caller pairs it with `questMediaHeight`, which holds
 * the slot ratio as the fallback so the card never lays out at zero.
 */
const mockGetSize = vi.hoisted(() => vi.fn());
const mockResolveAssetSource = vi.hoisted(() => vi.fn());

vi.mock("react-native", () => ({
  Image: {
    getSize: mockGetSize,
    resolveAssetSource: mockResolveAssetSource,
  },
}));

describe("useMeasuredImageRatio", () => {
  it("given a remote upload > then it reports the image's own ratio", async () => {
    mockResolveAssetSource.mockReturnValue(null);
    mockGetSize.mockImplementation(
      (_uri: string, onSize: (w: number, h: number) => void) =>
        onSize(1216, 2400),
    );

    const { result } = renderHook(() =>
      useMeasuredImageRatio({ uri: "https://cdn.example/sub.png" }),
    );

    await waitFor(() => expect(result.current).toBeCloseTo(1216 / 2400, 10));
  });

  it("given a bundled native asset > then it answers without a round trip", async () => {
    // resolveAssetSource exists on native only, and returns dimensions
    // synchronously. Using it avoids a visible reflow on first paint.
    mockResolveAssetSource.mockReturnValue({ width: 1216, height: 930 });
    mockGetSize.mockClear();

    const { result } = renderHook(() => useMeasuredImageRatio(42 as never));

    await waitFor(() => expect(result.current).toBeCloseTo(1216 / 930, 10));
    expect(mockGetSize).not.toHaveBeenCalled();
  });

  it("given a measurement that fails > then it stays null instead of throwing", async () => {
    mockResolveAssetSource.mockReturnValue(null);
    mockGetSize.mockImplementation(
      (_uri: string, _onSize: unknown, onError: () => void) => onError(),
    );

    const { result } = renderHook(() =>
      useMeasuredImageRatio({ uri: "https://cdn.example/missing.png" }),
    );

    await waitFor(() => expect(result.current).toBeNull());
  });

  it("given a source with no measurable uri > then it stays null", async () => {
    mockResolveAssetSource.mockReturnValue(null);
    mockGetSize.mockClear();

    const { result } = renderHook(() => useMeasuredImageRatio(null));

    await waitFor(() => expect(result.current).toBeNull());
    expect(mockGetSize).not.toHaveBeenCalled();
  });

  it("given a zero height > then it refuses the measurement rather than dividing by zero", async () => {
    mockResolveAssetSource.mockReturnValue(null);
    mockGetSize.mockImplementation(
      (_uri: string, onSize: (w: number, h: number) => void) => onSize(1216, 0),
    );

    const { result } = renderHook(() =>
      useMeasuredImageRatio({ uri: "https://cdn.example/flat.png" }),
    );

    await waitFor(() => expect(result.current).toBeNull());
  });

  it("given the source changes > then the stale ratio is dropped before the new one lands", async () => {
    mockResolveAssetSource.mockReturnValue(null);
    mockGetSize.mockImplementation(
      (_uri: string, onSize: (w: number, h: number) => void) =>
        onSize(1216, 1216),
    );

    const { result, rerender } = renderHook(
      ({ uri }: { uri: string }) => useMeasuredImageRatio({ uri }),
      { initialProps: { uri: "https://cdn.example/a.png" } },
    );
    await waitFor(() => expect(result.current).toBeCloseTo(1, 10));

    // A card holding the previous image's height while the next one loads is
    // how a layout jumps twice instead of once.
    mockGetSize.mockImplementation(() => {});
    rerender({ uri: "https://cdn.example/b.png" });
    await waitFor(() => expect(result.current).toBeNull());
  });
});
