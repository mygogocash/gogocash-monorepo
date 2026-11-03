// @vitest-environment happy-dom
/**
 * Page 22's "Refresh these conversion IDs" box (#4207) when the switch greys
 * it, for a screen reader and a keyboard (review round 1, L3): the reason is
 * the disabled field's and button's description, the greying is announced,
 * and focus never drops to the page body when the field it sat in is
 * disabled. Since #5211 the box checks the IDs with the server and asks for a
 * reason first; where focus goes after each of those outcomes is pinned here
 * too.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn() }));

vi.mock("./refreshApi", () => ({
  previewIdsReread: api.preview,
  applyIdsReread: api.apply,
}));

import RefreshByIds from "./RefreshByIds";

const OFF = {
  switchName: "Nightly partner re-read",
  reason: "Partner changes are not read again at night until it is back on.",
};

const REASON =
  "Partner changes are not read again at night until it is back on. Reading these IDs again waits until it is back on.";

afterEach(() => {
  cleanup();
  api.preview.mockReset();
  api.apply.mockReset();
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

  it("given IDs were sent with Enter and the switch goes off while the server checks them > then focus leaves the field for the reason, and nothing is read", async () => {
    let release: (token: string) => void = () => {};
    api.preview.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    const { rerender } = render(<Page off={null} />);
    await user.type(box().field, "670041412 | 671101377{Enter}");
    expect(api.preview).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box().field);
    rerender(<Page off={OFF} />);
    const active = document.activeElement as HTMLElement;
    expect(active).not.toBe(box().field);
    expect(active.textContent).toContain(REASON);
    release("ids-preview-token-0001");
    expect(
      await within(box().section).findByText(
        "Stopped: Nightly partner re-read is switched off. 0 of 2 IDs read again; the rest were not read.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.apply).not.toHaveBeenCalled();
  });
});

describe("RefreshByIds: focus after each outcome (#5211)", () => {
  const TOKEN = "ids-preview-token-0001";
  const WHY = "Involve fixed these approvals (ticket IA-88213).";

  /** Types two IDs, presses Read these again, and waits for the dialog. */
  async function openReason(user: ReturnType<typeof userEvent.setup>) {
    await user.type(box().field, "670041412 | 671101377");
    await user.click(box().button);
    return screen.findByRole("dialog");
  }

  it("given the server refuses the IDs > then its words are an alert that takes focus, no dialog opens, and nothing is read", async () => {
    api.preview.mockRejectedValueOnce({
      status: 403,
      data: {
        statusCode: 403,
        message: "Money and attribution decisions are HQ-only.",
      },
    });
    const user = userEvent.setup();
    render(<Page off={null} />);
    await user.type(box().field, "670041412");
    await user.click(box().button);
    const alert = await within(box().section).findByRole("alert");
    expect(alert.textContent).toBe(
      "Money and attribution decisions are HQ-only.",
    );
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.apply).not.toHaveBeenCalled();
    expect(box().button.disabled).toBe(false);
  });

  it("given the reason dialog is cancelled > then focus goes back to Read these again, and nothing is read", async () => {
    api.preview.mockResolvedValueOnce(TOKEN);
    const user = userEvent.setup();
    render(<Page off={null} />);
    const dialog = await openReason(user);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(box().button));
    expect(api.apply).not.toHaveBeenCalled();
  });

  it("given the batch is read > then focus goes to the line that says how it ended, even when Enter sent it from the field", async () => {
    api.preview.mockResolvedValueOnce(TOKEN);
    api.apply.mockResolvedValueOnce({
      results: [
        { conversion_id: "670041412", ok: true },
        { conversion_id: "671101377", ok: true },
      ],
      read: 2,
      operation_status: "completed",
      replayed: false,
    });
    const user = userEvent.setup();
    render(<Page off={null} />);
    // Enter keeps focus in the field, so the dialog would hand it back there.
    await user.type(box().field, "670041412 | 671101377{Enter}");
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), WHY);
    await user.click(
      within(dialog).getByRole("button", { name: "Read again" }),
    );
    const done = await within(box().section).findByText(
      "Finished: 2 of 2 IDs read again. Saved in Platform activity.",
    );
    expect(done.getAttribute("role")).toBe("status");
    await waitFor(() => expect(document.activeElement).toBe(done));
  });
});
