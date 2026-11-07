// @vitest-environment happy-dom
/**
 * #5707 S10: below 768px the side panel opens as a full-screen sheet with a
 * Back button. The list behind is inert and focus stays in the sheet; Back and
 * Escape close it and focus returns to the row that opened it. From 768px it
 * is the side panel it always was.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PHONE_WIDTH, stubViewportWidth } from "../testing/narrowViewport";
import DetailPanel from "./DetailPanel";
import DetailPanelDock, { DetailPanelLayer } from "./DetailPanelDock";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TITLES: Record<string, string> = {
  a: "Shopee TH · 1,290.00 THB",
  b: "Lazada TH · 860.00 THB",
};

/**
 * A framed list page in miniature: a top bar, the list with its row buttons,
 * the panel in its dock, and the phone dock, as AdminFrame lays them out.
 */
function FramedList({
  openId: controlledId,
  lockedPart = false,
}: {
  /** Opens the panel from outside, with no press: a deep link. */
  openId?: string | null;
  /** A part of the page that is inert of its own accord. */
  lockedPart?: boolean;
}) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const openId = controlledId === undefined ? pickedId : controlledId;
  return (
    <div data-testid="frame">
      <header data-testid="top-bar">
        <button type="button">Search</button>
      </header>
      <DetailPanelLayer>
        <div data-testid="list">
          <button type="button">Sort by date</button>
          <button type="button" onClick={() => setPickedId("a")}>
            Review Shopee
          </button>
          <button type="button" onClick={() => setPickedId("b")}>
            Review Lazada
          </button>
        </div>
        {/* Beside the list, so the sheet's walk meets it on its way up. */}
        {lockedPart ? (
          <div data-testid="locked" inert>
            <button type="button">Locked</button>
          </div>
        ) : null}
        <DetailPanelDock>
          <DetailPanel
            open={openId !== null}
            recordId={openId ?? undefined}
            title={openId ? TITLES[openId] : ""}
            closeLabel="Close claim"
            onClose={() => setPickedId(null)}
            footer={<button type="button">Approve</button>}
          >
            <button type="button">Add note</button>
          </DetailPanel>
        </DetailPanelDock>
      </DetailPanelLayer>
      <nav data-testid="dock">
        <button type="button">More</button>
      </nav>
    </div>
  );
}

/**
 * A part drawn straight at the body, beside the page's root, as a Dialog or a
 * Toast is. Removed after the test.
 */
function addBodyPart(): HTMLElement {
  const part = document.createElement("div");
  part.dataset.testid = "body-part";
  part.innerHTML = '<button type="button">Undo</button>';
  document.body.append(part);
  return part;
}

const FOCUSABLE = "button, a[href], input, select, textarea, [tabindex]";

/** Every control outside the sheet that is not under an inert part. */
function liveControlsBehind(sheet: HTMLElement): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((node) => !sheet.contains(node) && !node.closest("[inert]"))
    .map((node) => node.textContent || node.getAttribute("aria-label") || "");
}

describe("DetailPanel below 768px: a full-screen sheet (#5707 S10)", () => {
  it("given a phone > when a row opens the panel > then it is a modal sheet named by its title, with Back in place of the close icon and focus inside", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));

    const sheet = screen.getByRole("dialog", { name: TITLES.a });
    expect(sheet).toHaveAttribute("aria-modal", "true");
    expect(sheet).toHaveFocus();
    expect(within(sheet).getByRole("button", { name: "Back" })).toBeTruthy();
    expect(
      within(sheet).queryByRole("button", { name: "Close claim" }),
    ).toBeNull();
  });

  it("given a phone > when the sheet is open > then the list, the top bar and the dock behind it are inert, and nothing in the sheet is", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));

    const sheet = screen.getByRole("dialog");
    for (const part of ["list", "top-bar", "dock"]) {
      expect(screen.getByTestId(part).closest("[inert]")).not.toBeNull();
    }
    expect(sheet.closest("[inert]")).toBeNull();
    // Focus stays in the sheet: no control behind it can take focus.
    expect(liveControlsBehind(sheet)).toEqual([]);
    const row = screen.getByRole("button", { name: "Review Lazada" });
    row.focus();
    expect(row).not.toHaveFocus();
    // Tab moves through the sheet's own controls, Back first.
    await user.tab();
    expect(within(sheet).getByRole("button", { name: "Back" })).toHaveFocus();
    await user.tab();
    expect(
      within(sheet).getByRole("button", { name: "Add note" }),
    ).toHaveFocus();
  });

  it("given a phone > when Back is pressed > then the sheet closes, nothing behind stays inert, and focus is back on the row that opened it", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Lazada" });

    await user.click(row);
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("given a phone > when Escape is pressed > then the sheet closes and focus is back on the row that opened it", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Shopee" });

    await user.click(row);
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("given a tap that never focuses the row (Safari) > when Back is pressed > then focus still lands on the row that was tapped", () => {
    stubViewportWidth(PHONE_WIDTH);
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Lazada" });

    // fireEvent.click presses without moving focus, as a tap in Safari does.
    fireEvent.click(row);
    expect(screen.getByRole("dialog")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(row).toHaveFocus();
  });

  it("given a control pressed earlier, in another task > when the panel opens with no press (a deep link) > then that control is not taken for its opener", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const { rerender } = render(<FramedList openId={null} />);
    const sort = screen.getByRole("button", { name: "Sort by date" });
    fireEvent.click(sort);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    rerender(<FramedList openId="a" />);
    expect(screen.getByRole("dialog")).toHaveFocus();
    rerender(<FramedList openId={null} />);

    expect(sort).not.toHaveFocus();
  });

  it("given a part drawn at the body (a dialog or a toast) > when the sheet is open > then it stays live", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    const bodyPart = addBodyPart();
    try {
      render(<FramedList />);

      await user.click(screen.getByRole("button", { name: "Review Shopee" }));

      expect(bodyPart.closest("[inert]")).toBeNull();
      expect(screen.getByTestId("frame").closest("[inert]")).toBeNull();
    } finally {
      bodyPart.remove();
    }
  });

  it("given a part the page made inert itself > when the sheet closes > then it is still inert", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList lockedPart />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByTestId("locked")).toHaveAttribute("inert");
    expect(screen.getByTestId("list").closest("[inert]")).toBeNull();
  });

  it("given a window from 768px > when a row opens the panel > then it is the side panel as before: the close icon, no Back, not modal, and the list stays live", async () => {
    stubViewportWidth(768);
    const user = userEvent.setup();
    render(<FramedList />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));

    const panel = screen.getByRole("dialog", { name: TITLES.a });
    expect(panel).not.toHaveAttribute("aria-modal");
    expect(within(panel).getByRole("button", { name: "Close claim" })).toBe(
      within(panel).getAllByRole("button")[0],
    );
    expect(within(panel).queryByRole("button", { name: "Back" })).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    // A second row still opens straight from the list.
    await user.click(screen.getByRole("button", { name: "Review Lazada" }));
    expect(screen.getByRole("dialog", { name: TITLES.b })).toHaveFocus();
  });

  it("given the panel open from 768px > when the window narrows past 768px with focus in the list > then the sheet takes hold and focus moves into it; widened again, the list is live and the close icon is back", async () => {
    const viewport = stubViewportWidth(1024);
    const user = userEvent.setup();
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Shopee" });
    await user.click(row);
    const sort = screen.getByRole("button", { name: "Sort by date" });
    sort.focus();
    expect(sort).toHaveFocus();

    act(() => viewport.resize(PHONE_WIDTH));

    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveAttribute("aria-modal", "true");
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    expect(sheet.contains(document.activeElement)).toBe(true);
    expect(within(sheet).getByRole("button", { name: "Back" })).toBeTruthy();

    act(() => viewport.resize(1024));

    expect(sheet).not.toHaveAttribute("aria-modal");
    expect(document.querySelector("[inert]")).toBeNull();
    expect(
      within(sheet).getByRole("button", { name: "Close claim" }),
    ).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "Back" })).toBeNull();
    // The row that opened it is still the one focus returns to.
    await user.keyboard("{Escape}");
    expect(row).toHaveFocus();
  });
});
