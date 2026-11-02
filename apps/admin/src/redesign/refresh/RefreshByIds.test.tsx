// @vitest-environment happy-dom
/**
 * Page 22's "Refresh these conversion IDs" box (#4207) when the switch greys
 * it, for a screen reader and a keyboard (review round 1, L3): the reason is
 * the disabled field's and button's description, the greying is announced,
 * and focus never drops to the page body when the field it sat in is
 * disabled.
 */
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const reread = vi.hoisted(() => vi.fn());

vi.mock("./refreshApi", () => ({ rereadConversion: reread }));

import RefreshByIds from "./RefreshByIds";

const OFF = {
  switchName: "Nightly partner re-read",
  reason: "Partner changes are not read again at night until it is back on.",
};

const REASON =
  "Partner changes are not read again at night until it is back on. Reading these IDs again waits until it is back on.";

afterEach(() => {
  cleanup();
  reread.mockReset();
});

function box() {
  const section = screen.getByRole("region", {
    name: "Refresh these conversion IDs",
  });
  return {
    section,
    field: within(section).getByRole("textbox", {
      name: "Conversion IDs, one or many",
    }) as HTMLInputElement,
    button: within(section).getByRole("button", {
      name: "Read these again",
    }) as HTMLButtonElement,
  };
}

/** The box with a focusable control outside it, as the page has. */
function Page({ off }: { off: typeof OFF | null }) {
  return (
    <>
      <button type="button">Elsewhere</button>
      <RefreshByIds switchedOff={off} />
    </>
  );
}

describe("RefreshByIds: the switch greys the box, for a screen reader and a keyboard (r1 L3)", () => {
  it("given the switch is off > then the reason describes the disabled field and the disabled button", () => {
    render(<Page off={OFF} />);
    const { field, button } = box();
    expect(field.disabled).toBe(true);
    expect(button.disabled).toBe(true);
    expect(field).toHaveAccessibleDescription(expect.stringContaining(REASON));
    expect(field).toHaveAccessibleDescription(
      expect.stringContaining("Switched off: Nightly partner re-read"),
    );
    expect(button).toHaveAccessibleDescription(expect.stringContaining(REASON));
  });

  it("given the switch is on > then the field keeps only its own help, and the button no description", () => {
    render(<Page off={null} />);
    const { field, button } = box();
    expect(field).toHaveAccessibleDescription(
      "Up to 20 at a time; separate them with |, a comma or a space.",
    );
    expect(button).not.toHaveAccessibleDescription();
  });

  it("given the switch goes off while idle > then the reason lands in a live region that was already mounted, so it is announced", () => {
    const { rerender } = render(<Page off={null} />);
    const before = within(box().section).getAllByRole("status");
    rerender(<Page off={OFF} />);
    const after = within(box().section).getAllByRole("status");
    const notice = after.find((region) => region.textContent?.includes(REASON));
    expect(notice).toBeDefined();
    expect(before).toContain(notice);
    expect(notice?.textContent).toContain(
      "Switched off: Nightly partner re-read",
    );
  });

  it("given focus is in the field when the switch goes off > then focus moves to the reason, not to the page body", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Page off={null} />);
    await user.click(box().field);
    expect(document.activeElement).toBe(box().field);
    rerender(<Page off={OFF} />);
    const active = document.activeElement as HTMLElement;
    expect(active).not.toBe(document.body);
    expect(active).not.toBe(box().field);
    expect(active.textContent).toContain(REASON);
    expect(box().section.contains(active)).toBe(true);
  });

  it("given focus is on the button when the switch goes off > then focus moves to the reason", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Page off={null} />);
    box().button.focus();
    expect(document.activeElement).toBe(box().button);
    rerender(<Page off={OFF} />);
    const active = document.activeElement as HTMLElement;
    expect(active).not.toBe(box().button);
    expect(active.textContent).toContain(REASON);
    // Tab carries on from the box, not from the top of the page.
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Elsewhere" }),
    );
  });

  it("given focus is elsewhere on the page when the switch goes off > then focus stays where it is", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Page off={null} />);
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    await user.click(elsewhere);
    rerender(<Page off={OFF} />);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("given a batch was sent with Enter and the switch goes off mid-batch > then focus leaves the field for the reason", async () => {
    let release: () => void = () => {};
    reread.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    const { rerender } = render(<Page off={null} />);
    await user.type(box().field, "670041412 | 671101377{Enter}");
    expect(reread).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box().field);
    rerender(<Page off={OFF} />);
    const active = document.activeElement as HTMLElement;
    expect(active).not.toBe(box().field);
    expect(active.textContent).toContain(REASON);
    release();
    expect(
      await within(box().section).findByText(
        "Stopped: Nightly partner re-read is switched off. 1 of 2 IDs read again; the rest were not read.",
      ),
    ).toBeTruthy();
    expect(reread).toHaveBeenCalledTimes(1);
  });
});
