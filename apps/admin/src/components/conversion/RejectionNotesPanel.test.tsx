// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDateTime } from "@/lib/dateFormat";

const api = vi.hoisted(() => ({
  listUnmappedRejectionNotes: vi.fn(),
  mapRejectionNote: vi.fn(),
}));
const permissions = vi.hoisted(() => ({
  apiRole: "approver" as string | undefined,
  granted: ["conversion:view", "conversion:manage"] as string[],
  isHq: true,
}));
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/rejectionReasonsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/rejectionReasonsApi")>()),
  ...api,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: permissions.apiRole,
    can: (permission: string) => permissions.granted.includes(permission),
    isHq: permissions.isHq,
  }),
}));
vi.mock("react-hot-toast", () => ({ default: toastMock }));

import RejectionNotesPanel from "./RejectionNotesPanel";

const changedMind = {
  noteKey: "customer changed mind",
  sampleNote: "Customer changed mind.",
  source: "involve",
  sightings: 4,
  firstSeenAt: "2026-10-01T02:00:00.000Z",
  lastSeenAt: "2026-10-20T09:30:00.000Z",
  exampleConversionIds: [101, 102],
};
const promoAbuse = {
  noteKey: "promo abuse",
  sampleNote: "Promo abuse",
  source: "involve",
  sightings: 1,
  firstSeenAt: "2026-10-18T05:00:00.000Z",
  lastSeenAt: "2026-10-18T05:00:00.000Z",
  exampleConversionIds: [],
};

/**
 * #3131 — Conversion management → Rejection notes. Partner notes on rejected
 * orders the rules could not sort, and the action that gives one a type.
 * The list is HQ `viewer`; saving mirrors the API's `approver` +
 * conversion:manage floor (the API stays the enforcement).
 */
describe("RejectionNotesPanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    permissions.apiRole = "approver";
    permissions.granted = ["conversion:view", "conversion:manage"];
    permissions.isHq = true;
  });

  function renderPanel() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <RejectionNotesPanel />
      </QueryClientProvider>,
    );
  }

  function rowFor(note: string): HTMLElement {
    const row = screen.getByText(note).closest("tr");
    if (!row) throw new Error(`no row for ${note}`);
    return row as HTMLElement;
  }

  it("lists each unsorted note with its partner, count and first and last seen", async () => {
    api.listUnmappedRejectionNotes.mockResolvedValue([changedMind, promoAbuse]);
    renderPanel();

    await screen.findByText("Customer changed mind.");
    const row = within(rowFor("Customer changed mind."));
    expect(row.getByText("Involve Asia")).toBeTruthy();
    expect(row.getByText("4")).toBeTruthy();
    expect(
      row.getByText(
        formatDateTime(changedMind.firstSeenAt, { seconds: false }),
      ),
    ).toBeTruthy();
    expect(
      row.getByText(formatDateTime(changedMind.lastSeenAt, { seconds: false })),
    ).toBeTruthy();
    expect(row.getByRole("link", { name: "101" })).toHaveAttribute(
      "href",
      "/ops-search?q=101",
    );
    expect(screen.getByText("Promo abuse")).toBeTruthy();
    expect(screen.getByText("2 notes waiting for a reason type.")).toBeTruthy();
  });

  it("saves the chosen type for a note through the API and reloads the list", async () => {
    api.listUnmappedRejectionNotes
      .mockResolvedValueOnce([changedMind, promoAbuse])
      .mockResolvedValueOnce([promoAbuse]);
    api.mapRejectionNote.mockResolvedValue({
      noteKey: "customer changed mind",
      type: "cancelled_or_returned",
      previousType: null,
    });
    renderPanel();

    await screen.findByText("Customer changed mind.");
    const row = within(rowFor("Customer changed mind."));
    const save = row.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    fireEvent.change(row.getByRole("combobox", { name: "Reason type" }), {
      target: { value: "cancelled_or_returned" },
    });
    expect(save).not.toBeDisabled();
    fireEvent.click(save);

    await waitFor(() => expect(api.mapRejectionNote).toHaveBeenCalledTimes(1));
    expect(api.mapRejectionNote).toHaveBeenCalledWith({
      note: "customer changed mind",
      type: "cancelled_or_returned",
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText("Customer changed mind.")).toBeNull(),
    );
    expect(api.listUnmappedRejectionNotes).toHaveBeenCalledTimes(2);
  });

  it("shows the API's reason when a save is refused and keeps the row", async () => {
    api.listUnmappedRejectionNotes.mockResolvedValue([changedMind]);
    api.mapRejectionNote.mockRejectedValue({
      response: {
        data: {
          message: "Enter the partner note and one of the reason types.",
        },
      },
    });
    renderPanel();

    await screen.findByText("Customer changed mind.");
    const row = within(rowFor("Customer changed mind."));
    fireEvent.change(row.getByRole("combobox", { name: "Reason type" }), {
      target: { value: "repeat" },
    });
    fireEvent.click(row.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Enter the partner note and one of the reason types.",
      ),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(screen.getByText("Customer changed mind.")).toBeTruthy();
  });

  it.each([
    ["viewer", "viewer", ["conversion:view"]],
    ["support", "support", ["conversion:view", "conversion:manage"]],
    [
      "custom role without conversion:manage",
      "ops_reader",
      ["conversion:view"],
    ],
    ["no role on the session", undefined, ["conversion:view"]],
  ])(
    "hides the save action below approver (%s)",
    async (_label, apiRole, granted) => {
      permissions.apiRole = apiRole;
      permissions.granted = granted;
      api.listUnmappedRejectionNotes.mockResolvedValue([changedMind]);
      renderPanel();

      await screen.findByText("Customer changed mind.");
      expect(
        screen.queryByRole("combobox", { name: "Reason type" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(
        screen.getByText(
          "Choosing a reason type needs the Admin role (approver) or a role with conversion management.",
        ),
      ).toBeTruthy();
      expect(api.mapRejectionNote).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["superadmin", "superadmin", []],
    ["custom role with conversion:manage", "ops_lead", ["conversion:manage"]],
  ])("shows the save action for %s", async (_label, apiRole, granted) => {
    permissions.apiRole = apiRole;
    permissions.granted = granted;
    api.listUnmappedRejectionNotes.mockResolvedValue([changedMind]);
    renderPanel();

    await screen.findByText("Customer changed mind.");
    expect(
      screen.getByRole("combobox", { name: "Reason type" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("is head-office only: a market admin sees why and nothing is fetched", () => {
    permissions.isHq = false;
    renderPanel();

    expect(
      screen.getByText(
        "Unsorted rejection notes are for head-office admins only.",
      ),
    ).toBeTruthy();
    expect(api.listUnmappedRejectionNotes).not.toHaveBeenCalled();
  });

  it("says so when every note is sorted", async () => {
    api.listUnmappedRejectionNotes.mockResolvedValue([]);
    renderPanel();

    expect(
      await screen.findByText(
        "No unsorted notes. Every partner note on a rejected order has a reason type.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows a load error with a retry", async () => {
    api.listUnmappedRejectionNotes
      .mockRejectedValueOnce({
        response: {
          data: {
            message:
              "Unsorted rejection notes are for head-office admins only.",
          },
        },
      })
      .mockResolvedValueOnce([changedMind]);
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "Unsorted rejection notes are for head-office admins only.",
    );
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Customer changed mind.")).toBeTruthy();
  });

  it("shows a loading line while the list is on its way", () => {
    api.listUnmappedRejectionNotes.mockReturnValue(new Promise(() => {}));
    renderPanel();

    expect(screen.getByText("Loading unsorted notes…")).toBeTruthy();
  });
});
