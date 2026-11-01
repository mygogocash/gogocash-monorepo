// @vitest-environment happy-dom
/**
 * Rejection notes redesign (#4204): one render test per drawn board 1A–1G,
 * the viewer and head-office permission rules, and the server's refusal words.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
    mapped_at: "2026-10-12T03:30:00.000Z",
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
  search: "",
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

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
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

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RejectionNotesPage />
    </QueryClientProvider>,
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
  h.search = "";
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

  it("1B Saved: sends the row's note key, names the type and the order count, and the row leaves", async () => {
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
    expect(
      await screen.findByText(
        "Saved as “Repeat order”. 1,476 rejected orders with this note now show it.",
      ),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText("“Due to fraudulent activity detected.”")).toBe(
        null,
      );
    });
    expect(screen.getByText("“Duplicate order”")).toBeTruthy();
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
    expect(
      await screen.findByText(
        "Saved as “Repeat order”. 37 rejected orders with this note now show it.",
      ),
    ).toBeTruthy();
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
  });

  it("1D Saved notes: who saved each type and when, and Change sends the row's note key", async () => {
    const user = userEvent.setup();
    h.search = "tab=saved";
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
    expect(
      await screen.findByText(
        "Changed to “Repeat order”. It was “Cancelled or returned”.",
      ),
    ).toBeTruthy();
  });

  it("1D on a server without the saved list: greyed with Waiting on the server, not Could not load", async () => {
    h.search = "tab=saved";
    h.getSavedRejectionNotes.mockRejectedValue(
      refusal(404, "Cannot GET /admin/rejection-reasons/mapped"),
    );
    renderPage();

    expect(await screen.findByText("Waiting on the server")).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBe(null);
  });

  it("1D a saved list that fails to load says so, with the reason", async () => {
    h.search = "tab=saved";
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

    h.search = "tab=saved";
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
