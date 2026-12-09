// @vitest-environment happy-dom
/**
 * The repair block of a member's Referrals section (`MemberRepairInviter`):
 * the history read and the preview, apply and undo writes draw their failures
 * with the error kit (#5710 E5), each in the API's own words with its support
 * code and Ref. The component is rendered alone; the Referrals page that
 * draws it has its own tests.
 */
import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";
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

import MemberRepairInviter from "./MemberRepairInviter";
import { memberLinks } from "./memberLinks";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { httpFailure } from "@/redesign/testing/errorKit";

const h = vi.hoisted(() => ({
  getAttributionRepairs: vi.fn(),
  previewAttributionRepair: vi.fn(),
  applyAttributionRepair: vi.fn(),
  undoAttributionRepair: vi.fn(),
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api/referralRepairApi", () => ({
  getAttributionRepairs: h.getAttributionRepairs,
  previewAttributionRepair: h.previewAttributionRepair,
  applyAttributionRepair: h.applyAttributionRepair,
  undoAttributionRepair: h.undoAttributionRepair,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: h.apiRole }),
}));

beforeEach(() => {
  h.apiRole = "superadmin";
  h.getAttributionRepairs.mockResolvedValue([
    {
      id: "r1",
      seq: 1,
      action: "set",
      friend_id: "u1",
      from_inviter: null,
      to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
      actor_label: "nok.s",
      reason: "Ticket 4410 \u00b7 wrong code given by support",
      occurred_at: "2026-09-20T09:40:00.000Z",
      reverts: null,
      hash_ok: true,
      undone: true,
    },
  ]);
  h.previewAttributionRepair.mockResolvedValue({
    friend: { id: "u1", username: "somchai.p" },
    current_inviter: null,
    proposed_inviter: {
      id: "66e9a0b1c2d3e4f5a6b7c8d9",
      username: "Mali Thongdee",
    },
    credited: { count: 0, total: 0 },
    allowed: true,
    blocked: null,
    effects: {
      pays_now: 0,
      future_paying_conversions: 5,
      summary: ["Nothing is paid now."],
    },
  });
  h.applyAttributionRepair.mockResolvedValue({ status: "applied" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderInviter() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberRepairInviter
        userId="u1"
        listHref={memberLinks("u1", null, true).hub}
      />
    </QueryClientProvider>,
  );
}

/** What the admin client throws when no answer comes back at all. */
const NO_ANSWER =
  "Couldn't reach the server. Check your connection and try again.";
const REF_ID = "11111111-1111-4111-8111-111111111111";

const HISTORY_ABOUT = "Could not load the repair history.";
const PREVIEW_ABOUT = "Could not preview this repair.";
const APPLY_ABOUT = "Could not apply this repair.";
const UNDO_ABOUT = "Could not undo this repair.";

function sectionOf(name: string): HTMLElement {
  const block = screen.getByRole("heading", { name }).closest("section");
  if (!block) throw new Error(`no ${name} block`);
  return block as HTMLElement;
}

describe("MemberRepairInviter: repair history and repair writes use the error kit (#5710 E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a history 403 is the server's words, with no Try again", async () => {
    h.getAttributionRepairs.mockRejectedValue(
      httpFailure(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    renderInviter();
    const block = sectionOf("Repair history");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    expect(alert.textContent?.startsWith(HISTORY_ABOUT)).toBe(true);
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a history 500 the server wrote names the problem and a Ref, and Try again reads again", async () => {
    h.getAttributionRepairs
      .mockRejectedValueOnce(
        httpFailure(503, "Counting timed out", { "x-request-id": REF_ID }),
      )
      .mockResolvedValue([]);
    renderInviter();
    const block = sectionOf("Repair history");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).toContain("Counting timed out");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    await userEvent
      .setup()
      .click(within(block).getByRole("button", { name: "Try again" }));
    expect(
      await within(block).findByText("No repairs for this member."),
    ).toBeTruthy();
    expect(h.getAttributionRepairs).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "a 504 with an empty body",
      { status: 504, data: "" },
      "Could not load. No answer came back.",
    ],
    [
      "no status at all",
      new Error(NO_ANSWER),
      "Could not load. No answer came back.",
    ],
  ])("history %s is a read with no answer", async (_what, error, title) => {
    h.getAttributionRepairs.mockRejectedValueOnce(error).mockResolvedValue([]);
    renderInviter();
    const block = sectionOf("Repair history");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(title);
    expect(alert.textContent?.startsWith(HISTORY_ABOUT)).toBe(true);
    expect(screen.queryByText(NO_ANSWER)).toBeNull();
  });

  it("a history 400 is validation, with the server's words and no Try again", async () => {
    h.getAttributionRepairs.mockRejectedValue(
      httpFailure(400, "userId must be a mongo id"),
    );
    renderInviter();
    const block = sectionOf("Repair history");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load. The server did not accept the request.",
    );
    expect(alert.textContent).toContain("userId must be a mongo id");
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a history 404 offers Back to the list and no Try again", async () => {
    h.getAttributionRepairs.mockRejectedValue(
      httpFailure(404, "User u1 not found"),
    );
    renderInviter();
    const block = sectionOf("Repair history");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain("It was moved or removed.");
    expect(alert.textContent).toContain("User u1 not found");
    expect(
      within(block).getByRole("link", { name: "Back to the list" }),
    ).toBeTruthy();
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a history 409 offers Reload and no Try again", async () => {
    h.getAttributionRepairs.mockRejectedValue(
      httpFailure(409, "The repair list changed."),
    );
    renderInviter();
    const block = sectionOf("Repair history");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "Someone changed it since you opened it.",
    );
    expect(within(block).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a history 401 says the session ended", async () => {
    h.getAttributionRepairs.mockRejectedValue(httpFailure(401, "jwt expired"));
    renderInviter();
    const alert = await within(sectionOf("Repair history")).findByRole("alert");
    expect(alert.textContent).toContain("Your session ended.");
    expect(alert.textContent).toContain("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
  });

  it("a history 429 stays in the status region that was already there", async () => {
    let fail: (error: unknown) => void = () => {};
    h.getAttributionRepairs.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    renderInviter();
    const block = sectionOf("Repair history");
    const before = within(block).getAllByRole("status");
    screen.getByRole("textbox", { name: "Inviter ID or code" }).focus();
    fail({ status: 429, data: "" });
    await waitFor(() => {
      expect(
        before.some((node) =>
          node.textContent?.includes("Too many requests right now."),
        ),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
    expect(within(block).queryByRole("alert")).toBeNull();
  });

  it("a history read while offline says so in the status region", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    let fail: (error: unknown) => void = () => {};
    h.getAttributionRepairs.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    renderInviter();
    const block = sectionOf("Repair history");
    const before = within(block).getAllByRole("status");
    screen.getByRole("textbox", { name: "Inviter ID or code" }).focus();
    fail(new Error("Network Error"));
    await waitFor(() => {
      expect(
        before.some((node) => node.textContent?.includes("You are offline.")),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
  });

  async function preview(user: ReturnType<typeof userEvent.setup>) {
    await user.type(
      screen.getByRole("textbox", { name: "Inviter ID or code" }),
      "M8XK2P",
    );
    await user.click(screen.getByRole("button", { name: "Preview" }));
  }

  it("a preview 403 is the server's words in the repair block, with no Try again and no toast", async () => {
    h.previewAttributionRepair.mockRejectedValue(
      httpFailure(403, "No such inviter."),
    );
    const user = userEvent.setup();
    renderInviter();
    await preview(user);
    const block = sectionOf("Repair inviter");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain("No such inviter.");
    expect(alert.textContent?.startsWith(PREVIEW_ABOUT)).toBe(true);
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(screen.queryByText("Something went wrong")).toBeNull();
  });

  it("a preview 500 the server wrote says it may have been saved, with a Ref", async () => {
    h.previewAttributionRepair.mockRejectedValue(
      httpFailure(500, "Counting timed out", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    renderInviter();
    await preview(user);
    const block = sectionOf("Repair inviter");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).toContain("Counting timed out");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(within(block).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(screen.queryByText("Internal server error")).toBeNull();
  });

  it("a preview 422 names the field and focuses it", async () => {
    h.previewAttributionRepair.mockRejectedValue(
      httpFailure(422, "inviter must be a code"),
    );
    const user = userEvent.setup();
    renderInviter();
    await preview(user);
    const block = sectionOf("Repair inviter");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "Not done: Inviter ID or code needs a fix.",
    );
    expect(alert.textContent).toContain("inviter must be a code");
    expect(
      screen.getByRole("textbox", { name: "Inviter ID or code" }),
    ).toHaveFocus();
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a preview 409 offers Reload and no Try again", async () => {
    h.previewAttributionRepair.mockRejectedValue(
      httpFailure(409, "The inviter changed."),
    );
    const user = userEvent.setup();
    renderInviter();
    await preview(user);
    const block = sectionOf("Repair inviter");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "Someone changed it since you opened it.",
    );
    expect(within(block).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a preview 404 offers Back to the list", async () => {
    h.previewAttributionRepair.mockRejectedValue(
      httpFailure(404, "User u1 not found"),
    );
    const user = userEvent.setup();
    renderInviter();
    await preview(user);
    const block = sectionOf("Repair inviter");
    expect((await within(block).findByRole("alert")).textContent).toContain(
      "It was moved or removed.",
    );
    expect(
      within(block).getByRole("link", { name: "Back to the list" }),
    ).toBeTruthy();
  });

  it("a preview 401 says the session ended", async () => {
    h.previewAttributionRepair.mockRejectedValue(
      httpFailure(401, "jwt expired"),
    );
    const user = userEvent.setup();
    renderInviter();
    await preview(user);
    const alert = await within(sectionOf("Repair inviter")).findByRole("alert");
    expect(alert.textContent).toContain("Your session ended.");
    expect(alert.textContent).toContain("Your draft stays on this page.");
    expect(
      screen.getByRole("textbox", { name: "Inviter ID or code" }),
    ).toHaveValue("M8XK2P");
  });

  it("a preview 429 stays in the status region", async () => {
    let fail: (error: unknown) => void = () => {};
    h.previewAttributionRepair.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const user = userEvent.setup();
    renderInviter();
    const block = sectionOf("Repair inviter");
    const before = within(block).getAllByRole("status");
    const field = screen.getByRole("textbox", { name: "Inviter ID or code" });
    await user.type(field, "M8XK2P");
    await user.click(screen.getByRole("button", { name: "Preview" }));
    field.focus();
    fail({ status: 429, data: "" });
    await waitFor(() => {
      expect(
        before.some((node) =>
          node.textContent?.includes("Too many requests right now."),
        ),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
    expect(within(block).queryByRole("alert")).toBeNull();
  });

  it("a preview while offline says so", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    let fail: (error: unknown) => void = () => {};
    h.previewAttributionRepair.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const user = userEvent.setup();
    renderInviter();
    const block = sectionOf("Repair inviter");
    const before = within(block).getAllByRole("status");
    const field = screen.getByRole("textbox", { name: "Inviter ID or code" });
    await user.type(field, "M8XK2P");
    await user.click(screen.getByRole("button", { name: "Preview" }));
    field.focus();
    fail(new Error("Network Error"));
    await waitFor(() => {
      expect(
        before.some((node) => node.textContent?.includes("You are offline.")),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
  });

  it("an apply 422 focuses the reason, and a 500 says it may have been saved", async () => {
    const user = userEvent.setup();
    renderInviter();
    await preview(user);
    await screen.findByText("Nothing is paid now.");
    const reason = screen.getByRole("textbox", { name: "Reason (required)" });
    await user.type(reason, "Ticket 4410");
    h.applyAttributionRepair.mockRejectedValueOnce(
      httpFailure(422, "reason must be longer"),
    );
    await user.click(screen.getByRole("button", { name: "Apply repair" }));
    const block = sectionOf("Repair inviter");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent?.startsWith(APPLY_ABOUT)).toBe(true);
    expect(alert.textContent).toContain("Not done: Reason needs a fix.");
    expect(reason).toHaveFocus();
    h.applyAttributionRepair.mockRejectedValueOnce(
      httpFailure(500, "Internal server error", { "x-request-id": REF_ID }),
    );
    await user.click(screen.getByRole("button", { name: "Apply repair" }));
    const again = await within(block).findByRole("alert");
    expect(again.textContent).toContain(
      "The server had a problem. It may have been saved.",
    );
    expect(within(block).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(reason).toHaveValue("Ticket 4410");
  });

  it("an undo 403 is the server's words with no Try again, and the history stays", async () => {
    h.getAttributionRepairs.mockResolvedValue([
      {
        id: "r1",
        seq: 1,
        action: "set",
        friend_id: "u1",
        from_inviter: null,
        to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
        actor_label: "nok.s",
        reason: "Ticket 4410",
        occurred_at: "2026-09-20T09:40:00.000Z",
        reverts: null,
        hash_ok: true,
        undone: false,
      },
    ]);
    const user = userEvent.setup();
    renderInviter();
    const table = await screen.findByRole("table", { name: "Repair history" });
    await user.click(within(table).getByRole("button", { name: "Undo" }));
    await user.type(
      screen.getByRole("textbox", { name: "Undo reason (required)" }),
      "Wrong member",
    );
    h.undoAttributionRepair.mockRejectedValue(
      httpFailure(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    await user.click(screen.getByRole("button", { name: "Undo repair" }));
    const block = sectionOf("Repair history");
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent?.startsWith(UNDO_ABOUT)).toBe(true);
    expect(alert.textContent).toContain(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(table).toBeTruthy();
  });
});

describe("MemberRepairInviter: the history chip never says 0 for a count it does not have", () => {
  it("is a dash while the history loads", () => {
    h.getAttributionRepairs.mockReturnValue(new Promise(() => {}));
    renderInviter();
    const block = sectionOf("Repair history");
    expect(within(block).getByText("— repairs")).toBeTruthy();
    expect(within(block).queryByText("0 repairs")).toBeNull();
  });

  it("stays a dash after the history read failed", async () => {
    h.getAttributionRepairs.mockRejectedValue(
      httpFailure(500, "Counting timed out"),
    );
    renderInviter();
    const block = sectionOf("Repair history");
    await within(block).findByRole("alert");
    expect(within(block).getByText("— repairs")).toBeTruthy();
    expect(within(block).queryByText("0 repairs")).toBeNull();
  });

  it("counts the repairs once the history is read", async () => {
    renderInviter();
    const block = sectionOf("Repair history");
    expect(await within(block).findByText("1 repair")).toBeTruthy();
    const table = await screen.findByRole("table", { name: "Repair history" });
    expect(
      within(table).getByRole("columnheader", { name: "Changed by" }),
    ).toBeTruthy();
  });
});
