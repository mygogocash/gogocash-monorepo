import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const moment = vi.hoisted(() => vi.fn(async (_kind: string) => {}));
vi.mock("@mobile/lib/haptics", () => ({ haptics: { moment } }));

import type { GoLinkResolutionState } from "@mobile/features/useGoLinkResolution";
import { useGoLinkResultHaptic } from "@mobile/features/useGoLinkResultHaptic";

/*
 * GoGoLink's result (haptic language, owner 2026-10-22): success when the
 * pasted link matched a shop, failure when it settled without one. Once per
 * resolution, and only for a resolution actually seen to run: the screen keeps
 * the last paste's status while a new one starts, and that must not buzz.
 */
type Props = { live: boolean; open: boolean; status: GoLinkResolutionState["status"] };

function mount(initial: Props) {
  return renderHook((props: Props) => useGoLinkResultHaptic(props.open, props.live, props.status), {
    initialProps: initial,
  });
}

beforeEach(() => {
  moment.mockClear();
});

describe("useGoLinkResultHaptic", () => {
  it("given a paste that resolves to a matched shop > then one success", () => {
    const view = mount({ live: true, open: true, status: "loading" });
    expect(moment).not.toHaveBeenCalled();
    view.rerender({ live: true, open: true, status: "matched" });
    view.rerender({ live: true, open: true, status: "matched" });
    expect(moment.mock.calls).toEqual([["success"]]);
  });

  it.each(["unmatched", "product_not_covered", "coverage_check_failed", "link_unresolved"] as const)(
    "given a paste that settles as %s > then one failure",
    (status) => {
      const view = mount({ live: true, open: true, status: "loading" });
      view.rerender({ live: true, open: true, status });
      view.rerender({ live: true, open: true, status });
      expect(moment.mock.calls).toEqual([["failure"]]);
    },
  );

  it("given the result reopens on the last paste's status > then nothing until the new resolution settles", () => {
    const view = mount({ live: true, open: false, status: "matched" });
    view.rerender({ live: true, open: true, status: "matched" });
    expect(moment).not.toHaveBeenCalled();
    view.rerender({ live: true, open: true, status: "loading" });
    view.rerender({ live: true, open: true, status: "unmatched" });
    expect(moment.mock.calls).toEqual([["failure"]]);
  });

  it("given a second paste while the result stays open > then a second, separate result", () => {
    const view = mount({ live: true, open: true, status: "loading" });
    view.rerender({ live: true, open: true, status: "matched" });
    view.rerender({ live: true, open: true, status: "loading" });
    view.rerender({ live: true, open: true, status: "unmatched" });
    expect(moment.mock.calls).toEqual([["success"], ["failure"]]);
  });

  it("given fixtures mode (nothing resolved) or a closed result > then nothing", () => {
    const view = mount({ live: false, open: true, status: "loading" });
    view.rerender({ live: false, open: true, status: "matched" });
    view.rerender({ live: true, open: false, status: "loading" });
    view.rerender({ live: true, open: false, status: "matched" });
    expect(moment).not.toHaveBeenCalled();
  });
});
