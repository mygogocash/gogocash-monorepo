import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { ScrollView, Text } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RefreshControl } from "@mobile/components/RefreshControl";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { getOnlyRefreshControl } from "@mobile/test-support/refreshControls";

vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: vi.fn() }));

/*
 * The app's pull to refresh: one `refreshStart` tick when a pull is let go,
 * then the page's own onRefresh, whose result still reaches the caller (the
 * spinner tests await it). Nothing plays while the list just sits there.
 */
function Page({ onRefresh }: { onRefresh?: () => unknown }) {
  return createElement(
    ScrollView,
    {
      refreshControl: createElement(RefreshControl, {
        onRefresh: onRefresh as (() => void) | undefined,
        refreshing: false,
        tintColor: "#00aa55",
      }),
    },
    createElement(Text, null, "list"),
  );
}

beforeEach(() => {
  vi.mocked(playHaptic).mockClear();
});

describe("RefreshControl", () => {
  it("pull > ticks once, then runs the page's refresh and hands back its result", async () => {
    const settled = Promise.resolve("done");
    const onRefresh = vi.fn(() => settled);
    const { container } = render(createElement(Page, { onRefresh }));

    expect(playHaptic).not.toHaveBeenCalled();
    let result: unknown;
    await act(async () => {
      result = await getOnlyRefreshControl(container).onRefresh?.();
    });

    expect(vi.mocked(playHaptic).mock.calls).toEqual([["refreshStart"]]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(result).toBe("done");
  });

  it("passes every other prop straight through", () => {
    const { container } = render(createElement(Page, { onRefresh: () => undefined }));

    expect(getOnlyRefreshControl(container).tintColor).toBe("#00aa55");
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("without an onRefresh > offers no refresh and plays nothing", () => {
    const { container } = render(createElement(Page, {}));

    expect(getOnlyRefreshControl(container).onRefresh).toBeUndefined();
    expect(playHaptic).not.toHaveBeenCalled();
  });
});
