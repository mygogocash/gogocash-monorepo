import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { RefreshControl, ScrollView, Text } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { findRefreshControls, getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

/*
 * The one pull-to-refresh hook the pages share: a pull re-reads the page's own
 * data, the native spinner stays up until that data settles (and at least a
 * beat, so a cached answer does not flash it), a second pull while one is
 * running is ignored, and a failed read never escapes as an unhandled promise.
 */

function Page({ minimumMs, refetch }: { minimumMs?: number; refetch: () => unknown }) {
  const { onRefresh, refreshing } = usePullToRefresh(refetch, minimumMs);
  return createElement(
    ScrollView,
    { refreshControl: createElement(RefreshControl, { onRefresh, refreshing }), testID: "page-scroll" },
    createElement(Text, null, refreshing ? "refreshing" : "idle"),
  );
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("usePullToRefresh", () => {
  it("pull > given the page's refetch > calls it once and settles the spinner", async () => {
    const refetch = vi.fn(async () => undefined);
    const { container } = render(createElement(Page, { minimumMs: 0, refetch }));
    expect(findRefreshControls(container)).toHaveLength(1);
    expect(getOnlyRefreshControl(container).element?.contains(container.querySelector('[data-testid="page-scroll"]'))).toBe(true);
    await pullToRefresh(container);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("spinner > given a refetch still running > stays up until the data settles", async () => {
    const pending = deferred();
    const { container } = render(createElement(Page, { minimumMs: 0, refetch: () => pending.promise }));
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = Promise.resolve(getOnlyRefreshControl(container).onRefresh?.());
    });
    expect(getOnlyRefreshControl(container).refreshing).toBe(true);
    await act(async () => {
      pending.resolve();
      await done;
    });
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("spinner > given data that settles at once > holds for the minimum so it never flashes", async () => {
    vi.useFakeTimers();
    const { container } = render(createElement(Page, { minimumMs: 400, refetch: () => undefined }));
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => {
      done = Promise.resolve(getOnlyRefreshControl(container).onRefresh?.());
      await vi.advanceTimersByTimeAsync(399);
    });
    expect(getOnlyRefreshControl(container).refreshing).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await done;
    });
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("pull > given a second pull while one runs > ignores it", async () => {
    const pending = deferred();
    const refetch = vi.fn(() => pending.promise);
    const { container } = render(createElement(Page, { minimumMs: 0, refetch }));
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = Promise.resolve(getOnlyRefreshControl(container).onRefresh?.());
    });
    await act(async () => {
      await getOnlyRefreshControl(container).onRefresh?.();
    });
    expect(refetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve();
      await first;
    });
  });

  it("pull > given a refetch that fails > settles the spinner and warns instead of throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { container } = render(
      createElement(Page, { minimumMs: 0, refetch: () => Promise.reject(new Error("offline")) }),
    );
    await pullToRefresh(container);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("pull > given the page re-rendered with a new refetch > uses the latest one", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { container, rerender } = render(createElement(Page, { minimumMs: 0, refetch: first }));
    rerender(createElement(Page, { minimumMs: 0, refetch: second }));
    await pullToRefresh(container);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
