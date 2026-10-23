import { act, render, screen } from "@testing-library/react";
import { createElement, useState } from "react";
import { describe, expect, it } from "vitest";

import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";

let mounts = 0;

/** A sheet wrapped in its own component, as the screens draw them (BankSheet, InviteFaqSheet …). */
function WrappedSheet({ text }: { text: string }) {
  const [mount] = useState(() => ++mounts);
  return createElement(GuideSheet, {
    children: createElement(GText, { size: 14 }, `${text} #${mount}`),
    onClose: () => {},
    title: "Sheet",
    visible: true,
  });
}

function host(open: boolean, text: string) {
  return createElement(GuideSheetPresence, null, open ? createElement(WrappedSheet, { text }) : null);
}

// A sheet the screen closes by removing it still slides out (founder option B,
// 2026-10-23): the presence keeps the last sheet on screen until its exit ends.
describe("GuideSheetPresence", () => {
  it("exit > given the screen removes the sheet > then the last sheet stays, frozen, until it has slid out", () => {
    mounts = 0;
    const view = render(host(true, "A"));
    expect(screen.getByText("A #1")).toBeTruthy();
    const flush = holdAnimationCallbacks();
    view.rerender(host(false, "B"));
    expect(screen.getByTestId("guide-sheet-panel")).toBeTruthy();
    expect(screen.getByText("A #1")).toBeTruthy();
    act(() => flush());
    expect(screen.queryByTestId("guide-sheet-panel")).toBeNull();
  });

  it("reopen > given it opens again after it has gone > then a fresh sheet mounts, as before", () => {
    mounts = 0;
    const view = render(host(true, "A"));
    view.rerender(host(false, "A"));
    expect(screen.queryByTestId("guide-sheet-panel")).toBeNull();
    view.rerender(host(true, "A"));
    expect(screen.getByText("A #2")).toBeTruthy();
  });

  it("reopen mid-exit > given it opens again while still sliding out > then it stays open with the new content", () => {
    mounts = 0;
    const view = render(host(true, "A"));
    const flush = holdAnimationCallbacks();
    view.rerender(host(false, "A"));
    view.rerender(host(true, "C"));
    act(() => flush());
    expect(screen.getByTestId("guide-sheet-panel")).toBeTruthy();
    expect(screen.getByText("C #1")).toBeTruthy();
  });

  it("no sheet > given nothing was ever opened > then nothing is drawn", () => {
    render(host(false, "A"));
    expect(screen.queryByTestId("guide-sheet-panel")).toBeNull();
  });
});
