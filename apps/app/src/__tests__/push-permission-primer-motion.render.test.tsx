import { act, render, screen } from "@testing-library/react";
import { Activity, createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { PushPermissionPrimer } from "@mobile/components/PushPermissionPrimer";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";

function host(open: boolean, handlers: { onCancel: () => void; onContinue: () => void }) {
  return createElement(GuideSheetPresence, null, open ? createElement(PushPermissionPrimer, handlers) : null);
}

// Review (2026-10-23): the primer fades out before it is dropped, and its
// "Continue" opens the system permission prompt, so it must not take a tap
// while it is leaving.
describe("PushPermissionPrimer motion", () => {
  it("close > given the primer is fading out > then its buttons take no taps, then it goes", () => {
    const handlers = { onCancel: vi.fn(), onContinue: vi.fn() };
    const view = render(host(true, handlers));
    const overlay = () => screen.getByRole("dialog").parentElement as HTMLElement;
    expect(getComputedStyle(overlay()).pointerEvents).not.toBe("none");
    const flush = holdAnimationCallbacks();
    view.rerender(host(false, handlers));
    expect(getComputedStyle(overlay()).pointerEvents).toBe("none");
    act(() => flush());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("activity > given the screen was hidden and shown again > then the primer still goes once it has faded out", () => {
    const handlers = { onCancel: vi.fn(), onContinue: vi.fn() };
    const at = (mode: "hidden" | "visible", open: boolean) => createElement(Activity, { children: host(open, handlers), mode });
    const view = render(at("visible", true));
    view.rerender(at("hidden", true));
    view.rerender(at("visible", true));
    view.rerender(at("visible", false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
