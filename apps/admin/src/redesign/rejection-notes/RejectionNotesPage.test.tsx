// @vitest-environment happy-dom
/**
 * Rejection notes redesign (#4204): one render test per drawn board 1A–1G,
 * the viewer and head-office permission rules, and the server's refusal words.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AdminV2SavedRejectionNote,
  AdminV2UnmappedRejectionNote,
} from "@gogocash/contracts";

const WAITING: AdminV2UnmappedRejectionNote[] = [
  {
    note_key: "due to fraudulent activity detected",
    sample_note: "Due to fraudulent activity detected.",
    source: "involve",
    sightings: 1476,
    first_seen_at: "2026-09-02T03:00:00.000Z",
    last_seen_at: "2026-10-27T09:10:00.000Z",
    example_conversion_ids: [600001, 600002],
  },
  {
    note_key: "duplicate order",
    sample_note: "Duplicate order",
    source: "optimise",
    sightings: 37,
    first_seen_at: "2026-10-01T02:00:00.000Z",
    last_seen_at: "2026-10-25T08:00:00.000Z",
    example_conversion_ids: [600020],
  },
];

const SAVED: AdminV2SavedRejectionNote[] = [
  {
    note_key: "returned item",
    sample_note: "Returned item",
    source: "involve",
    type: "cancelled_or_returned",
    mapped_by: "a2",
    mapped_by_label: "mod@gogocash.co",
    // 12:30 UTC reads as 12/10/2026 in Bangkok, UTC and Los Angeles alike; the
    // kit draws an instant in the viewer's own zone (`npm run test:redesign:tz`).
    mapped_at: "2026-10-12T12:30:00.000Z",
    sightings: 58,
  },
  {
    note_key: "commission not applicable for this product",
    sample_note: null,
    source: null,
    type: "item_no_earn",
    mapped_by: "a1",
    mapped_by_label: null,
    mapped_at: "2026-10-05T10:15:00.000Z",
    sightings: 0,
  },
];

const h = vi.hoisted(() => ({
  waiting: [] as unknown[],
  getUnmappedRejectionNotes: vi.fn(),
  getSavedRejectionNotes: vi.fn(),
  mapRejectionNoteType: vi.fn(),
  perms: {
    apiRole: "approver" as string,
    isHq: true,
    denied: new Set<string>(),
  },
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a
      href={String(href)}
      {...props}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        const next = new URL(String(href), window.location.href);
        const target = `${next.pathname}${next.search}`;
        const here = `${window.location.pathname}${window.location.search}`;
        if (target === here) return;
        window.history.pushState(null, "", target);
      }}
    >
      {children}
    </a>
  ),
}));

vi.mock("@/lib/api/adminV2ConversionsPartnersApi", () => ({
  getUnmappedRejectionNotes: h.getUnmappedRejectionNotes,
  getSavedRejectionNotes: h.getSavedRejectionNotes,
  mapRejectionNoteType: h.mapRejectionNoteType,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.perms.apiRole,
    isHq: h.perms.isHq,
    can: (permission: string) => !h.perms.denied.has(permission),
  }),
}));

import RejectionNotesPage from "./RejectionNotesPage";

import { address, startAt } from "../testing/addressHistory";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedCards";

function renderPage() {
  const client = makeTestQueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <RejectionNotesPage />
    </QueryClientProvider>
  );
  const view = render(tree());
  // Draws the page again with the same cache, as a tab press does.
  return { ...view, redraw: () => view.rerender(tree()) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A save the server answers only when the test says so. */
function holdNextSave() {
  const gate = deferred<void>();
  h.mapRejectionNoteType.mockImplementationOnce(
    async (body: { note: string; type: string }) => {
      await gate.promise;
      h.waiting = (h.waiting as AdminV2UnmappedRejectionNote[]).filter(
        (row) => row.note_key !== body.note,
      );
      return { note_key: body.note, type: body.type, previous_type: null };
    },
  );
  return gate.resolve;
}

function manyWaiting(count: number): AdminV2UnmappedRejectionNote[] {
  return Array.from({ length: count }, (_, index) => ({
    ...WAITING[1],
    note_key: `note ${index}`,
    sample_note: `Note ${index}`,
    sightings: 2,
    example_conversion_ids: [],
  }));
}

function manySaved(count: number): AdminV2SavedRejectionNote[] {
  return Array.from({ length: count }, (_, index) => ({
    ...SAVED[0],
    note_key: `saved ${index}`,
    sample_note: `Saved ${index}`,
  }));
}

const FRAUD_SAVED =
  "Saved as “Repeat order”. Rejected orders with this note get it from now on. The 1,476 already seen keep “Other” until they are re-typed.";
const DUPLICATE_SAVED =
  "Saved as “Repeat order”. Rejected orders with this note get it from now on. The 37 already seen keep “Other” until they are re-typed.";

async function chooseAndSave(
  user: ReturnType<typeof userEvent.setup>,
  note: string,
  type: string,
) {
  await user.selectOptions(
    screen.getByLabelText(`Reason type for “${note}”`),
    type,
  );
  await user.click(
    screen.getByRole("button", { name: `Save the reason type for “${note}”` }),
  );
}

function refusal(status: number, message: string) {
  // The admin axios client rejects with the response itself.
  return { status, data: { statusCode: status, message } };
}

async function waitForList() {
  await screen.findByText("“Due to fraudulent activity detected.”");
}

beforeEach(() => {
  startAt("/conversion/rejection-notes");
  h.perms.apiRole = "approver";
  h.perms.isHq = true;
  h.perms.denied.clear();
  h.waiting = [...WAITING];
  h.getUnmappedRejectionNotes.mockImplementation(async () => ({
    items: h.waiting,
  }));
  h.getSavedRejectionNotes.mockResolvedValue({ items: SAVED });
  h.mapRejectionNoteType.mockImplementation(
    async (body: { note: string; type: string }) => {
      // The server takes a saved note off the waiting list.
      h.waiting = (h.waiting as AdminV2UnmappedRejectionNote[]).filter(
        (row) => row.note_key !== body.note,
      );
      return { note_key: body.note, type: body.type, previous_type: null };
    },
  );
});

afterEach(() => {
  cleanup();
  // Reset, not clear: a test that fails before using a queued
  // mock...Once value must not hand it to the next test.
  vi.resetAllMocks();
});

describe("RejectionNotesPage: drawn boards (#4204)", () => {
  it("1A Rejection notes: frames, filters, the list, and Save grey until a type", async () => {
    renderPage();
    await waitForList();

    expect(
      screen.getByRole("heading", { level: 1, name: "Rejection notes" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Waiting" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByRole("link", { name: "Saved notes" })).toBeTruthy();

    expect(screen.getByText("Notes waiting")).toBeTruthy();
    expect(screen.getByText("Rejected orders behind them")).toBeTruthy();
    expect(screen.getByText("1,513")).toBeTruthy();
    // M1: a saved type does not re-type these stored orders.
    expect(
      screen.getByText("Members see “Other” on these orders"),
    ).toBeTruthy();
    expect(screen.queryByText(/until the note has a type/)).toBe(null);

    expect(screen.getByRole("search")).toBeTruthy();
    expect(screen.getByLabelText("Partner")).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search notes" }),
    ).toBeTruthy();

    expect(
      screen.getByText(/^Involve Asia · 1,476 orders · Last seen /),
    ).toBeTruthy();
    expect(screen.getByText("600001")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy order ID 600001" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open order 600001" })
        .getAttribute("href"),
    ).toBe("/conversion?key=conversion_id&search=600001");

    const select = screen.getByLabelText(
      "Reason type for “Due to fraudulent activity detected.”",
    ) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Choose a type",
      "Cancelled or returned",
      "Bought through another link / not tracked to us",
      "Item doesn't earn cashback",
      "Shop can't find the order",
      "Repeat order",
      "Shop's decision (fraud check)",
      "Other",
    ]);
    const save = screen.getByRole("button", {
      name: "Save the reason type for “Due to fraudulent activity detected.”",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    await userEvent.setup().selectOptions(select, "repeat");
    expect(save.disabled).toBe(false);
  });

  it("1A filters: partner and the note's words narrow the list; no match offers Clear filters", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();

    await user.selectOptions(screen.getByLabelText("Partner"), "optimise");
    expect(screen.queryByText("“Due to fraudulent activity detected.”")).toBe(
      null,
    );
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Partner"), "");
    await user.type(
      screen.getByRole("searchbox", { name: "Search notes" }),
      "fraud",
    );
    expect(
      screen.getByText("“Due to fraudulent activity detected.”"),
    ).toBeTruthy();
    expect(screen.queryByText("“Duplicate order”")).toBe(null);

    await user.type(
      screen.getByRole("searchbox", { name: "Search notes" }),
      "zzz",
    );
    expect(
      await screen.findByText("No notes match these filters"),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();
  });

  it("1B Saved: sends the row's note key, says the type applies from now on, the row leaves, and focus moves to the message", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();

    await user.selectOptions(
      screen.getByLabelText(
        "Reason type for “Due to fraudulent activity detected.”",
      ),
      "repeat",
    );
    await user.click(
      screen.getByRole("button", {
        name: "Save the reason type for “Due to fraudulent activity detected.”",
      }),
    );

    expect(h.mapRejectionNoteType).toHaveBeenCalledWith({
      note: "due to fraudulent activity detected",
      type: "repeat",
    });
    const message = await screen.findByText(FRAUD_SAVED);
    await waitFor(() => {
      expect(screen.queryByText("“Due to fraudulent activity detected.”")).toBe(
        null,
      );
    });
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();
    // L1: the Save pressed has left with its row; focus is not dropped on
    // the page body.
    await waitFor(() => {
      expect(document.activeElement).toBe(message);
    });
  });

  it("1C Could not save: a pop-up says nothing changed, shows the reason, and Try again sends it again", async () => {
    const user = userEvent.setup();
    h.mapRejectionNoteType.mockRejectedValueOnce(
      refusal(500, "Internal server error"),
    );
    renderPage();
    await waitForList();

    await user.selectOptions(
      screen.getByLabelText("Reason type for “Duplicate order”"),
      "repeat",
    );
    await user.click(
      screen.getByRole("button", {
        name: "Save the reason type for “Duplicate order”",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Could not save" }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/Nothing changed/)).toBeTruthy();
    expect(within(dialog).getByText("Internal server error")).toBeTruthy();
    // The row is still waiting.
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(h.mapRejectionNoteType).toHaveBeenCalledTimes(2);
    expect(h.mapRejectionNoteType).toHaveBeenLastCalledWith({
      note: "duplicate order",
      type: "repeat",
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBe(null);
    });
    const message = await screen.findByText(DUPLICATE_SAVED);
    // L1: the pop-up's opener left with its row; focus goes to the message.
    await waitFor(() => {
      expect(document.activeElement).toBe(message);
    });
  });

  it("1C Could not save: Esc closes the pop-up and nothing is sent again", async () => {
    const user = userEvent.setup();
    h.mapRejectionNoteType.mockRejectedValueOnce(
      refusal(500, "Internal server error"),
    );
    renderPage();
    await waitForList();
    await user.selectOptions(
      screen.getByLabelText("Reason type for “Duplicate order”"),
      "repeat",
    );
    await user.click(
      screen.getByRole("button", {
        name: "Save the reason type for “Duplicate order”",
      }),
    );
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBe(null);
    });
    expect(h.mapRejectionNoteType).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(
      screen.getByRole("button", {
        name: "Save the reason type for “Duplicate order”",
      }),
    );
  });

  it("1D Saved notes: who saved each type and when, and Change sends the row's note key", async () => {
    const user = userEvent.setup();
    startAt("/conversion/rejection-notes?tab=saved");
    h.mapRejectionNoteType.mockResolvedValueOnce({
      note_key: "returned item",
      type: "repeat",
      previous_type: "cancelled_or_returned",
    });
    renderPage();

    expect(await screen.findByText("“Returned item”")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Saved notes" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(h.getUnmappedRejectionNotes).not.toHaveBeenCalled();
    expect(screen.getByText(/^mod@gogocash\.co · 12\/10\/2026/)).toBeTruthy();
    // A note typed before it reached the list shows its key.
    expect(
      screen.getByText("“commission not applicable for this product”"),
    ).toBeTruthy();
    expect(screen.getByText(/^Admin a1 \(no longer an admin\)/)).toBeTruthy();

    const select = screen.getByLabelText(
      "Reason type for “Returned item”",
    ) as HTMLSelectElement;
    expect(select.value).toBe("cancelled_or_returned");
    const change = screen.getByRole("button", {
      name: "Change the reason type for “Returned item”",
    }) as HTMLButtonElement;
    expect(change.disabled).toBe(true);

    await user.selectOptions(select, "repeat");
    expect(change.disabled).toBe(false);
    await user.click(change);

    expect(h.mapRejectionNoteType).toHaveBeenCalledWith({
      note: "returned item",
      type: "repeat",
    });
    const message = await screen.findByText(
      "Changed to “Repeat order”. It was “Cancelled or returned”.",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(message);
    });
  });

  it("1D on a server without the saved list: greyed with Waiting on the server, not Could not load", async () => {
    startAt("/conversion/rejection-notes?tab=saved");
    h.getSavedRejectionNotes.mockRejectedValue(
      refusal(404, "Cannot GET /admin/rejection-reasons/mapped"),
    );
    renderPage();

    expect(await screen.findByText("Waiting on the server")).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBe(null);
  });

  it("1D a saved list that fails to load says so, with the reason", async () => {
    startAt("/conversion/rejection-notes?tab=saved");
    h.getSavedRejectionNotes.mockRejectedValue(
      refusal(500, "Internal server error"),
    );
    renderPage();

    expect(await screen.findByText("Could not load saved notes")).toBeTruthy();
    expect(screen.getByText("Internal server error")).toBeTruthy();
  });

  it("1E Nothing waiting", async () => {
    h.waiting = [];
    renderPage();

    expect(await screen.findByText("Nothing waiting")).toBeTruthy();
    expect(
      screen.getByText(
        "Every partner note on a rejected order has a reason type.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "See saved notes" })
        .getAttribute("href"),
    ).toBe("/conversion/rejection-notes?tab=saved");
    expect(screen.queryByRole("search")).toBe(null);
  });

  it("1F Loading", () => {
    h.getUnmappedRejectionNotes.mockReturnValue(new Promise(() => undefined));
    renderPage();

    expect(screen.getByText("Loading rejection notes")).toBeTruthy();
    expect(screen.queryByRole("search")).toBe(null);
  });

  it("1G Could not load, with Try again", async () => {
    const user = userEvent.setup();
    h.getUnmappedRejectionNotes.mockRejectedValueOnce(
      refusal(500, "Internal server error"),
    );
    renderPage();

    expect(
      await screen.findByText("Could not load rejection notes"),
    ).toBeTruthy();
    expect(screen.getByText("Internal server error")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitForList();
    expect(h.getUnmappedRejectionNotes).toHaveBeenCalledTimes(2);
  });
});

describe("RejectionNotesPage: review round 1 (#4204)", () => {
  it("L2 one save at a time: the saving row says Saving…, and the other rows' Save is grey until it is answered", async () => {
    const user = userEvent.setup();
    const answer = holdNextSave();
    renderPage();
    await waitForList();
    await user.selectOptions(
      screen.getByLabelText("Reason type for “Duplicate order”"),
      "other",
    );
    await chooseAndSave(user, "Due to fraudulent activity detected.", "repeat");

    const saving = await screen.findByRole("button", {
      name: "Saving the reason type for “Due to fraudulent activity detected.”",
    });
    expect(saving.textContent).toBe("Saving…");
    expect(saving.getAttribute("aria-disabled")).toBe("true");
    const other = screen.getByRole("button", {
      name: "Save the reason type for “Duplicate order”",
    }) as HTMLButtonElement;
    expect(other.disabled).toBe(true);
    await user.click(other);
    expect(h.mapRejectionNoteType).toHaveBeenCalledTimes(1);

    answer();
    await screen.findByText(FRAUD_SAVED);
    await waitFor(() => {
      expect(other.disabled).toBe(false);
    });
  });

  it("L2 one change at a time on Saved notes", async () => {
    const user = userEvent.setup();
    startAt("/conversion/rejection-notes?tab=saved");
    const answer = holdNextSave();
    renderPage();
    await screen.findByText("“Returned item”");
    await user.selectOptions(
      screen.getByLabelText("Reason type for “Returned item”"),
      "repeat",
    );
    await user.selectOptions(
      screen.getByLabelText(
        "Reason type for “commission not applicable for this product”",
      ),
      "other",
    );
    await user.click(
      screen.getByRole("button", {
        name: "Change the reason type for “Returned item”",
      }),
    );

    const saving = await screen.findByRole("button", {
      name: "Saving the reason type for “Returned item”",
    });
    expect(saving.textContent).toBe("Saving…");
    const other = screen.getByRole("button", {
      name: "Change the reason type for “commission not applicable for this product”",
    }) as HTMLButtonElement;
    expect(other.disabled).toBe(true);
    await user.click(other);
    expect(h.mapRejectionNoteType).toHaveBeenCalledTimes(1);
    answer();
    await screen.findByText(/^Changed to “Repeat order”/);
  });

  it("L3 saved over a type another admin saved first: the message names the type it replaced", async () => {
    const user = userEvent.setup();
    h.mapRejectionNoteType.mockResolvedValueOnce({
      note_key: "duplicate order",
      type: "other",
      previous_type: "repeat",
    });
    renderPage();
    await waitForList();
    await chooseAndSave(user, "Duplicate order", "other");

    expect(
      await screen.findByText(
        "Saved as “Other”. It was “Repeat order”. Rejected orders with this note get it from now on.",
      ),
    ).toBeTruthy();
  });

  it("L4 Waiting at the 200 cap: both frames say they count only the notes shown", async () => {
    h.perms.apiRole = "viewer";
    h.perms.denied.add("conversion:manage");
    h.waiting = manyWaiting(200);
    renderPage();
    await screen.findByText("“Note 0”");

    expect(screen.getByText("Showing the 200 most recently seen")).toBeTruthy();
    expect(screen.getByText("Counted from the 200 notes shown")).toBeTruthy();
    expect(screen.getByText("400")).toBeTruthy();
  });

  it("L4 Saved notes at the 200 cap says only the most recent show; under it, nothing is said", async () => {
    startAt("/conversion/rejection-notes?tab=saved");
    h.getSavedRejectionNotes.mockResolvedValue({ items: manySaved(200) });
    const view = renderPage();
    await screen.findByText("“Saved 0”");
    expect(
      screen.getByText("Showing the 200 most recently saved"),
    ).toBeTruthy();
    view.unmount();

    h.getSavedRejectionNotes.mockResolvedValue({ items: manySaved(199) });
    renderPage();
    await screen.findByText("“Saved 0”");
    expect(screen.queryByText(/most recently saved/)).toBe(null);
  });

  it("1B the row leaves as soon as the save is answered, before the list is read again", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();
    // The re-read never answers, so only the page can take the row off.
    h.getUnmappedRejectionNotes.mockReturnValue(new Promise(() => undefined));
    await chooseAndSave(user, "Due to fraudulent activity detected.", "repeat");

    await screen.findByText(FRAUD_SAVED);
    expect(screen.queryByText("“Due to fraudulent activity detected.”")).toBe(
      null,
    );
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();
  });

  it("1B the last message goes as soon as the next save starts", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();
    await chooseAndSave(user, "Due to fraudulent activity detected.", "repeat");
    await screen.findByText(FRAUD_SAVED);
    const next = screen.getByRole("button", {
      name: "Save the reason type for “Duplicate order”",
    }) as HTMLButtonElement;
    await user.selectOptions(
      screen.getByLabelText("Reason type for “Duplicate order”"),
      "repeat",
    );
    await waitFor(() => {
      expect(next.disabled).toBe(false);
    });

    holdNextSave();
    await user.click(next);
    await waitFor(() => {
      expect(screen.queryByText(/^Saved as/)).toBe(null);
    });
  });

  it("1B the message shows only on the tab it was made from", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();
    await chooseAndSave(user, "Due to fraudulent activity detected.", "repeat");
    await screen.findByText(FRAUD_SAVED);

    await user.click(screen.getByRole("link", { name: "Saved notes" }));
    expect(await screen.findByText("“Returned item”")).toBeTruthy();
    expect(screen.queryByText(/^Saved as/)).toBe(null);
  });

  it("1A a partner whose last note is saved falls back to All partners", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();
    await user.selectOptions(screen.getByLabelText("Partner"), "optimise");
    await chooseAndSave(user, "Duplicate order", "repeat");

    await screen.findByText(DUPLICATE_SAVED);
    expect(
      await screen.findByText("“Due to fraudulent activity detected.”"),
    ).toBeTruthy();
    expect((screen.getByLabelText("Partner") as HTMLSelectElement).value).toBe(
      "",
    );
  });

  it("1D Saved notes, nothing saved yet", async () => {
    startAt("/conversion/rejection-notes?tab=saved");
    h.getSavedRejectionNotes.mockResolvedValue({ items: [] });
    renderPage();

    expect(await screen.findByText("No saved notes yet")).toBeTruthy();
    expect(
      screen.getByText(
        "A note shows here once someone saves a reason type for it.",
      ),
    ).toBeTruthy();
  });

  it("1D Saved notes loading", () => {
    startAt("/conversion/rejection-notes?tab=saved");
    h.getSavedRejectionNotes.mockReturnValue(new Promise(() => undefined));
    renderPage();

    expect(screen.getByText("Loading saved notes")).toBeTruthy();
    expect(h.getUnmappedRejectionNotes).not.toHaveBeenCalled();
  });

  it("1D Could not change: the pop-up says the note keeps the type it had", async () => {
    const user = userEvent.setup();
    startAt("/conversion/rejection-notes?tab=saved");
    h.mapRejectionNoteType.mockRejectedValueOnce(
      refusal(500, "Internal server error"),
    );
    renderPage();
    await screen.findByText("“Returned item”");
    await user.selectOptions(
      screen.getByLabelText("Reason type for “Returned item”"),
      "repeat",
    );
    await user.click(
      screen.getByRole("button", {
        name: "Change the reason type for “Returned item”",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "Nothing changed. “Returned item” keeps the type it had.",
      ),
    ).toBeTruthy();
  });
});

describe("RejectionNotesPage: permissions (#4204)", () => {
  it("a viewer (analyst@gogocash.co) reads the list but gets no type box, Save or Change", async () => {
    h.perms.apiRole = "viewer";
    h.perms.denied.add("conversion:manage");
    renderPage();
    await waitForList();

    expect(screen.queryByRole("combobox", { name: /Reason type for/ })).toBe(
      null,
    );
    expect(screen.queryByRole("button", { name: /^Save/ })).toBe(null);
    expect(
      screen.getByText(/Choosing a reason type needs the Admin role/),
    ).toBeTruthy();
    cleanup();

    startAt("/conversion/rejection-notes?tab=saved");
    renderPage();
    expect(await screen.findByText("“Returned item”")).toBeTruthy();
    expect(screen.getByText("Cancelled or returned")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Reason type for/ })).toBe(
      null,
    );
    expect(screen.queryByRole("button", { name: /^Change/ })).toBe(null);
  });

  it("an editor without conversion management gets no Save either", async () => {
    h.perms.apiRole = "editor";
    h.perms.denied.add("conversion:manage");
    renderPage();
    await waitForList();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBe(null);
  });

  it("a custom role with conversion management gets the type box and Save", async () => {
    h.perms.apiRole = "ops_custom";
    renderPage();
    await waitForList();
    expect(
      screen.getByRole("button", {
        name: "Save the reason type for “Duplicate order”",
      }),
    ).toBeTruthy();
  });

  it("a custom role without conversion management gets no type box or Save", async () => {
    h.perms.apiRole = "ops_custom";
    h.perms.denied.add("conversion:manage");
    renderPage();
    await waitForList();
    expect(screen.queryByRole("combobox", { name: /Reason type for/ })).toBe(
      null,
    );
    expect(screen.queryByRole("button", { name: /^Save/ })).toBe(null);
  });

  it("a country admin sees the head-office rule and nothing is asked of the server", async () => {
    h.perms.isHq = false;
    renderPage();

    expect(
      await screen.findByText(
        "Rejection notes are for head-office admins only.",
      ),
    ).toBeTruthy();
    expect(h.getUnmappedRejectionNotes).not.toHaveBeenCalled();
    expect(h.getSavedRejectionNotes).not.toHaveBeenCalled();
  });

  it("a refused save shows the server's own words", async () => {
    const user = userEvent.setup();
    h.mapRejectionNoteType.mockRejectedValueOnce(
      refusal(
        403,
        "You don't have permission for this action. Ask an administrator if you need access.",
      ),
    );
    renderPage();
    await waitForList();
    await user.selectOptions(
      screen.getByLabelText("Reason type for “Duplicate order”"),
      "other",
    );
    await user.click(
      screen.getByRole("button", {
        name: "Save the reason type for “Duplicate order”",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "You don't have permission for this action. Ask an administrator if you need access.",
      ),
    ).toBeTruthy();
  });

  it("a refused list shows the server's own words", async () => {
    h.getUnmappedRejectionNotes.mockRejectedValue(
      refusal(403, "Unsorted rejection notes are for head-office admins only."),
    );
    renderPage();
    expect(
      await screen.findByText(
        "Unsorted rejection notes are for head-office admins only.",
      ),
    ).toBeTruthy();
  });
});

describe("RejectionNotesPage: on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("waiting notes are cards with the note, its example orders and the same Save control", async () => {
    stubViewport(390);
    const user = userEvent.setup();
    renderPage();
    await waitForList();
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", {
      name: "Notes waiting for a reason type",
    });
    const items = within(list).getAllByRole("listitem");
    // Only the page's h1 is above the list, so each card is an h2 (#5707
    // review round 1, L3).
    const fraud = items.find((item) =>
      within(item).queryByRole("heading", {
        level: 2,
        name: "Note “Due to fraudulent activity detected.”",
      }),
    ) as HTMLElement;
    expect(fraud).toBeTruthy();
    expect(
      within(fraud).getByRole("button", { name: "Copy order ID 600001" }),
    ).toBeTruthy();
    const select = within(fraud).getByRole("combobox", {
      name: "Reason type for “Due to fraudulent activity detected.”",
    }) as HTMLSelectElement;
    const save = within(fraud).getByRole("button", {
      name: "Save the reason type for “Due to fraudulent activity detected.”",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // The reason type control is the card's action, not under More details.
    expect(select.closest("details")).toBeNull();
    expect(save.closest("details")).toBeNull();
    expectReasonTypeOnCard(fraud, select);
    expectOnCardFace(fraud, { note: "Due to fraudulent activity detected." });
    await user.selectOptions(select, "repeat");
    expect(save.disabled).toBe(false);
  });

  it("a viewer's waiting cards have no reason type control, only the note and orders", async () => {
    stubViewport(390);
    h.perms.apiRole = "viewer";
    renderPage();
    await waitForList();
    const list = screen.getByRole("list", {
      name: "Notes waiting for a reason type",
    });
    expect(within(list).queryAllByRole("combobox")).toHaveLength(0);
    expect(
      within(list).queryAllByRole("button", { name: /^Save/ }),
    ).toHaveLength(0);
  });

  it("saved notes are cards with who saved them and the same Change control", async () => {
    stubViewport(390);
    startAt("/conversion/rejection-notes?tab=saved");
    renderPage();
    const list = await screen.findByRole("list", { name: "Saved notes" });
    expect(screen.queryByRole("table")).toBeNull();
    const returned = within(list)
      .getAllByRole("listitem")
      .find((item) =>
        within(item).queryByRole("heading", {
          level: 2,
          name: "Saved note “Returned item”",
        }),
      ) as HTMLElement;
    expect(returned).toBeTruthy();
    expect(
      within(returned)
        .getByRole("button", {
          name: "Change the reason type for “Returned item”",
        })
        .closest("details"),
    ).toBeNull();
    expectReasonTypeOnCard(
      returned,
      within(returned).getByRole("combobox", {
        name: "Reason type for “Returned item”",
      }),
    );
    expectOnCardFace(returned, {
      note: "Returned item",
      // The time is the viewer's own, so only the name is pinned here.
      "saved-by": /^mod@gogocash\.co · /,
    });
  });

  it("a viewer's saved note cards show the reason type as a fact on the face, in words, with no control (#5707 review round 1, L1)", async () => {
    stubViewport(390);
    h.perms.apiRole = "viewer";
    h.perms.denied.add("conversion:manage");
    startAt("/conversion/rejection-notes?tab=saved");
    renderPage();
    const list = await screen.findByRole("list", { name: "Saved notes" });
    const returned = within(list)
      .getAllByRole("listitem")
      .find((item) =>
        within(item).queryByRole("heading", {
          level: 2,
          name: "Saved note “Returned item”",
        }),
      ) as HTMLElement;
    expect(returned).toBeTruthy();
    expectOnCardFace(returned, {
      note: "Returned item",
      // The time is the viewer's own, so only the name is pinned here.
      "saved-by": /^mod@gogocash\.co · /,
      type: "Cancelled or returned",
    });
    expect(within(list).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(returned).queryByRole("group")).toBeNull();
  });
});

/**
 * The reason type box on a phone card (#5707 review round 1, L6): the card's
 * action group draws no column header, so the box shows its own "Reason type"
 * label below 768px (for screen readers only from 768px, where the header
 * names it), and the group lifts it to the 44px phone target. The full name,
 * which says which note, stays the box's accessible name.
 */
function expectReasonTypeOnCard(card: HTMLElement, select: HTMLElement) {
  const label = card.querySelector<HTMLLabelElement>(
    `label[for="${select.id}"]`,
  );
  expect(label).toHaveTextContent(/^Reason type$/);
  expect(label?.classList.contains("sr-only")).toBe(false);
  expect(label?.classList.contains("md:sr-only")).toBe(true);
  const group = select.closest<HTMLElement>('[role="group"]');
  expect(group).toHaveAccessibleName(/^Actions for /);
  expect(group?.className.split(/\s+/)).toContain("[&_select]:min-h-11");
}

describe("Rejection notes: the view in the address (#5707 S13)", () => {
  it("a partner rewrites this entry, and Back stays on it", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();
    const before = window.history.length;

    await user.selectOptions(screen.getByLabelText("Partner"), "optimise");

    expect(address()).toBe("/conversion/rejection-notes?partner=optimise");
    expect(window.history.length).toBe(before);
    expect(screen.queryByText("“Due to fraudulent activity detected.”")).toBe(
      null,
    );
    expect(
      screen.getByRole("link", { name: "Waiting" }).getAttribute("href"),
    ).toBe("/conversion/rejection-notes?partner=optimise");
    expect(
      screen.getByRole("link", { name: "Saved notes" }).getAttribute("href"),
    ).toBe("/conversion/rejection-notes?tab=saved");
  });

  it("Saved notes adds one entry, and Back returns to the partner", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForList();
    await user.selectOptions(screen.getByLabelText("Partner"), "optimise");
    const before = window.history.length;

    await user.click(screen.getByRole("link", { name: "Saved notes" }));
    expect(address()).toBe("/conversion/rejection-notes?tab=saved");
    expect(window.history.length).toBe(before + 1);
    expect(await screen.findByText("“Returned item”")).toBeTruthy();

    window.history.back();
    await waitFor(() =>
      expect(address()).toBe("/conversion/rejection-notes?partner=optimise"),
    );
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();
    expect(screen.queryByText("“Due to fraudulent activity detected.”")).toBe(
      null,
    );
  });

  it("an inbound search fills the box and stays until the words change", async () => {
    startAt("/conversion/rejection-notes?search=fraud");
    const user = userEvent.setup();
    renderPage();
    await waitForList();

    const box = screen.getByRole("searchbox", { name: "Search notes" });
    expect(box).toHaveValue("fraud");
    expect(address()).toBe("/conversion/rejection-notes?search=fraud");
    expect(screen.queryByText("“Duplicate order”")).toBe(null);

    await user.type(box, "z");
    await waitFor(() => expect(address()).toBe("/conversion/rejection-notes"));
    expect(box).toHaveValue("fraudz");
  });

  it("Clear filters drops the partner and an inbound search", async () => {
    startAt("/conversion/rejection-notes?partner=no-such&search=zzz");
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByText("No notes match these filters"),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();
    await waitFor(() => expect(address()).toBe("/conversion/rejection-notes"));
    expect(screen.getByRole("searchbox", { name: "Search notes" })).toHaveValue(
      "",
    );
  });

  it("Clear filters on a listed partner drops that partner", async () => {
    startAt("/conversion/rejection-notes?partner=optimise&search=zzz");
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByText("No notes match these filters"),
    ).toBeTruthy();
    expect(address()).toBe(
      "/conversion/rejection-notes?partner=optimise&search=zzz",
    );

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(address()).toBe("/conversion/rejection-notes"));
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();
  });

  it("an unknown tab reads as Waiting and is stripped", async () => {
    startAt("/conversion/rejection-notes?tab=waiting&partner=optimise");
    const before = window.history.length;
    renderPage();
    expect(await screen.findByText("“Duplicate order”")).toBeTruthy();

    await waitFor(() =>
      expect(address()).toBe("/conversion/rejection-notes?partner=optimise"),
    );
    expect(window.history.length).toBe(before);
    expect(
      screen
        .getByRole("link", { name: "Waiting" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.queryByText("“Due to fraudulent activity detected.”")).toBe(
      null,
    );
  });

  it("an unknown partner is kept while the list loads, then stripped", async () => {
    let release: (value: { items: typeof WAITING }) => void = () => undefined;
    h.getUnmappedRejectionNotes.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    startAt("/conversion/rejection-notes?partner=nope");
    renderPage();

    expect(screen.getByText("Loading rejection notes")).toBeTruthy();
    await actTick();
    expect(address()).toBe("/conversion/rejection-notes?partner=nope");

    release({ items: WAITING });
    await waitForList();
    await waitFor(() => expect(address()).toBe("/conversion/rejection-notes"));
    expect((screen.getByLabelText("Partner") as HTMLSelectElement).value).toBe(
      "",
    );
  });

  it("a partner is kept only in its exact shape", async () => {
    h.waiting = [{ ...WAITING[0], source: "NewNet" }, WAITING[1]];
    startAt("/conversion/rejection-notes?partner=NewNet");
    renderPage();
    await screen.findByText("“Due to fraudulent activity detected.”");
    expect(address()).toBe("/conversion/rejection-notes?partner=NewNet");
    expect((screen.getByLabelText("Partner") as HTMLSelectElement).value).toBe(
      "NewNet",
    );
  });
});

async function actTick() {
  const { act } = await import("@testing-library/react");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
