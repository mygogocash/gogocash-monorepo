// @vitest-environment happy-dom
/**
 * #5304: the classic Transactions page's Flag dispute and Remove flag.
 *
 * The API refused the classic Flag dispute with a 400 because it sent no
 * `type`. Clearing a flag releases a hold (#5298 review round 1, H1), and the
 * server does not refuse to clear a system hold yet (#5305), so this page
 * offers Remove flag only on an admin's flag, by the redesign page's rule
 * (`flagSource` and `mayStillRemove` in `redesign/transactions`), and never
 * sends an unflag for a system flag. A refused write shows the server's words.
 */
import type { AdminV2ActivityEvent } from "@gogocash/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getTransactions: vi.fn(),
  getTransactionDetail: vi.fn(),
  getTransactionExport: vi.fn(),
  putTransactionFlag: vi.fn(),
  getPlatformActivity: vi.fn(),
}));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

/**
 * The server behind `GET /admin/transactions/:id` and Platform activity: the
 * stored answer per transaction, each as the flag writes it accepted left
 * it, and the `transaction.flag` events per transaction, newest first.
 */
const server = vi.hoisted(() => ({
  records: {} as Record<string, Record<string, unknown>>,
  events: {} as Record<string, AdminV2ActivityEvent[]>,
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  role: "super_admin" as string,
  countrySet: "all" as string | string[],
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getTransactions: api.getTransactions,
  getTransactionDetail: api.getTransactionDetail,
  getTransactionExport: api.getTransactionExport,
  putTransactionFlag: api.putTransactionFlag,
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getPlatformActivity: api.getPlatformActivity,
}));

vi.mock("react-hot-toast", () => ({ default: toastMock }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/transactions",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: perms.role,
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
    isHq: perms.countrySet === "all",
    can: (permission: string) =>
      perms.role === "viewer" ? permission.endsWith(":view") : true,
  }),
}));

import { formatDateTime } from "@/lib/dateFormat";
import { makeQueryClient } from "@/lib/query/queryClient";

import TransactionsManagement from "./TransactionsManagement";

const CONVERSION = "665f0c0ffee0000000000c01";
const WITHDRAWAL = "665f0c0ffee0000000000d01";
const MEMBER = "665f0c0ffee0000000000001";
const FLAGGED_AT = "2026-10-20T03:15:00.000Z";

type Stored = {
  type: "conversion" | "withdrawal";
  flagged: boolean;
  status?: string;
  admin_flag_reason?: string;
  /** The system's own reason on the stored record. */
  flag_reason?: string;
  ingest_fx_pending?: boolean;
};

/**
 * `GET /admin/transactions/:id` as `getTransactionDetail` answers it: the
 * API's mapped row with the classic names added, and the stored record as
 * `raw`.
 */
function store(id: string, stored: Stored) {
  server.records[id] = {
    id,
    _id: id,
    type: stored.type,
    user_id: MEMBER,
    userId: MEMBER,
    amount: 120,
    currency: "THB",
    status: stored.status ?? "pending",
    date: "2026-10-14T13:41:00.000Z",
    merchantName: "Shopee TH",
    flagged: stored.flagged,
    isFlagged: stored.flagged,
    ...(stored.admin_flag_reason
      ? { admin_flag_reason: stored.admin_flag_reason }
      : {}),
    raw: {
      _id: id,
      flagged: stored.flagged,
      ...(stored.flag_reason ? { flag_reason: stored.flag_reason } : {}),
      ...(stored.ingest_fx_pending ? { ingest_fx_pending: true } : {}),
    },
  };
}

/** Each event's own id, as Platform activity stores one per entry. */
let eventSeq = 0;

/** An admin's `transaction.flag` event, as Platform activity answers it. */
function adminEvent(
  id: string,
  flagged: boolean,
  by = "krit.s",
): AdminV2ActivityEvent {
  eventSeq += 1;
  return {
    _id: `act-${eventSeq}`,
    occurred_at: FLAGGED_AT,
    actor_type: "admin",
    actor_id: "admin-7",
    actor_label: by,
    action: "transaction.flag",
    entity_type: "conversion",
    entity_id: id,
    summary: flagged
      ? "Flagged conversion with an admin note"
      : "Unflagged conversion with an admin note",
    metadata: { flagged },
    changes: [],
  };
}

function apiError(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}

/** The list the page shows: one row per stored transaction. */
function serveList(ids: string[]) {
  api.getTransactions.mockResolvedValue({
    data: ids.map((id) => ({
      id,
      userName: "Somchai",
      merchantName: "Shopee TH",
      amount: 120,
      cashbackEarned: 0,
      type: server.records[id]?.type,
      status: "pending",
    })),
    page: 1,
    totalPages: 1,
    total: ids.length,
    limit: 12,
  });
}

function flagWrites() {
  return api.putTransactionFlag.mock.calls.map((call) => call[0]);
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

/** The app's own query client: answers kept 2 minutes, no re-read on mount. */
function renderPage() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <TransactionsManagement />
    </QueryClientProvider>,
  );
}

/** Opens a row's View, without waiting for its record. */
async function openWindow(id: string) {
  const cell = await screen.findByText(id);
  const row = cell.closest("tr");
  if (!row) throw new Error(`no table row for ${id}`);
  fireEvent.click(within(row).getByRole("button", { name: "View" }));
  return screen.findByRole("dialog");
}

/** Opens a row's View and waits until the flag is drawn from its record. */
async function openRow(id: string) {
  const dialog = await openWindow(id);
  await within(dialog).findByText(/^Flagged: /);
  return dialog;
}

/**
 * A note box by its label. Matched from the start, so the label's required
 * mark does not hide it, and a box that is gone is never matched by accident.
 */
function noteBoxName(label: string): RegExp {
  return new RegExp(`^${label}\\b`);
}

function noteBox(dialog: HTMLElement, label: string): HTMLElement {
  return within(dialog).getByRole("textbox", { name: noteBoxName(label) });
}

function queryNoteBox(dialog: HTMLElement, label: string): HTMLElement | null {
  return within(dialog).queryByRole("textbox", { name: noteBoxName(label) });
}

function typeNote(dialog: HTMLElement, label: string, text: string) {
  fireEvent.change(noteBox(dialog, label), {
    target: { value: text },
  });
}

/** A flag write the test lets the server answer when it chooses. */
function holdFlagWrites() {
  const held: {
    resolve: (value: unknown) => void;
    reject: (error: unknown) => void;
  }[] = [];
  api.putTransactionFlag.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        held.push({ resolve, reject });
      }),
  );
  return held;
}

const ADMIN_NOTE = "Partner says this order was cancelled";

beforeEach(() => {
  cleanup();
  setViewport(1280);
  server.records = {};
  server.events = {};
  eventSeq = 0;
  perms.apiRole = "superadmin";
  perms.role = "super_admin";
  perms.countrySet = "all";
  for (const fn of [
    ...Object.values(api),
    toastMock.success,
    toastMock.error,
  ]) {
    fn.mockReset();
  }
  api.getTransactionDetail.mockImplementation(async (id: string) => {
    const stored = server.records[id];
    if (!stored) throw apiError(404, `Transaction ${id} not found`);
    return structuredClone(stored);
  });
  api.getPlatformActivity.mockImplementation(
    async (query: { entity_id?: string }) => {
      const events = server.events[query.entity_id ?? ""] ?? [];
      return {
        data: events.slice(0, 1),
        total: events.length,
        page: 1,
        limit: 1,
      };
    },
  );
  // A write the server accepts is what the record and Platform activity
  // answer from then on.
  api.putTransactionFlag.mockImplementation(
    async (input: { id: string; flagged: boolean; reason: string }) => {
      const stored = server.records[input.id];
      stored.flagged = input.flagged;
      stored.isFlagged = input.flagged;
      stored.admin_flag_reason = input.reason;
      (stored.raw as Record<string, unknown>).flagged = input.flagged;
      server.events[input.id] = [
        adminEvent(input.id, input.flagged, "you"),
        ...(server.events[input.id] ?? []),
      ];
      return { _id: input.id, flagged: input.flagged };
    },
  );
});

afterEach(() => {
  cleanup();
});

describe("Flag dispute (#5304)", () => {
  it("given a conversion that is not flagged > then Flag dispute sends its type, the flag and the note, trimmed", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(within(dialog).getByText("Flagged: no")).toBeInTheDocument();
    typeNote(dialog, "Reason", "  Member says it was cancelled  ");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    await waitFor(() =>
      expect(flagWrites()).toEqual([
        {
          id: CONVERSION,
          type: "conversion",
          flagged: true,
          reason: "Member says it was cancelled",
        },
      ]),
    );
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Flag saved"),
    );
    // The flag is drawn again from the record, now the admin's own flag.
    expect(await within(dialog).findByText("Flagged: yes")).toBeInTheDocument();
  });

  it("given a withdrawal > then Flag dispute sends it as a withdrawal", async () => {
    store(WITHDRAWAL, { type: "withdrawal", flagged: false });
    serveList([WITHDRAWAL]);
    renderPage();

    const dialog = await openRow(WITHDRAWAL);
    typeNote(dialog, "Reason", "Member says the bank never paid it");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    await waitFor(() =>
      expect(flagWrites()).toEqual([
        {
          id: WITHDRAWAL,
          type: "withdrawal",
          flagged: true,
          reason: "Member says the bank never paid it",
        },
      ]),
    );
  });

  it("given no note, or only spaces > then Flag dispute stays off and nothing is sent with a made-up reason", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    const flag = within(dialog).getByRole("button", { name: "Flag dispute" });
    expect(flag).toBeDisabled();
    typeNote(dialog, "Reason", "   ");
    expect(flag).toBeDisabled();
    fireEvent.click(flag);
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
  });

  it("given the server refuses the flag > then its words are shown, and the note stays", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    api.putTransactionFlag.mockRejectedValue(
      apiError(400, "transaction type must be conversion or withdrawal"),
    );
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. transaction type must be conversion or withdrawal",
    );
    expect(noteBox(dialog, "Reason")).toHaveValue(
      "Member says it was cancelled",
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    // The open window says it; no toast says it twice.
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("given Flag dispute pressed twice before the window draws the first as running > then one write is sent", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    const held = holdFlagWrites();
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    const flag = within(dialog).getByRole("button", { name: "Flag dispute" });
    fireEvent.click(flag);
    fireEvent.click(flag);

    await waitFor(() => expect(held).toHaveLength(1));
    // The second look and the write are both past; still one write.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.putTransactionFlag).toHaveBeenCalledTimes(1);
    held[0].resolve({});
  });

  it("given a write running > then the note box and the button stay off until it ends", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    const held = holdFlagWrites();
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    await waitFor(() => expect(held).toHaveLength(1));
    expect(noteBox(dialog, "Reason")).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    ).toBeDisabled();
    held[0].reject(apiError(500, "Internal server error"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. Internal server error",
    );
    expect(noteBox(dialog, "Reason")).toBeEnabled();
  });

  it("given a row that is not flagged with a stored note > then the note is the last admin note, never why a flag went", async () => {
    store(CONVERSION, {
      type: "conversion",
      flagged: false,
      admin_flag_reason: ADMIN_NOTE,
    });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(
      within(dialog).getByText(`Last admin note: ${ADMIN_NOTE}`),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(`Note: ${ADMIN_NOTE}`)).toBeNull();
  });

  it("given a note with spaces around it > then the count reads the trimmed note", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "   Checked   ");
    expect(
      within(dialog).getByText(
        "7 of 500 characters. Kept with the flag and in Platform activity.",
      ),
    ).toBeInTheDocument();
  });

  it("given the system flagged the row after the window opened > then Flag dispute sends nothing, says so, and draws the flag again", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    // A partner's postback failed a check while the window was open.
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      flag_reason: "postback_integrity_failed",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. It changed while this window was open, so nothing was sent. The flag is shown again as stored now.",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
    expect(
      await within(dialog).findByText(/Held by the system/),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given the second look cannot read the record > then Flag dispute sends nothing, and the server's words are shown", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    api.getTransactionDetail.mockRejectedValue(
      apiError(503, "Service unavailable"),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. Service unavailable",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
    expect(noteBox(dialog, "Reason")).toHaveValue(
      "Member says it was cancelled",
    );
  });

  it("given the second look answers with another transaction's record > then Flag dispute sends nothing", async () => {
    const OTHER = "665f0c0ffee0000000000c02";
    store(CONVERSION, { type: "conversion", flagged: false });
    store(OTHER, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    api.getTransactionDetail.mockResolvedValueOnce(
      structuredClone(server.records[OTHER]),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "nothing was sent",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
  });

  it("given a flagged row > then it offers no Flag dispute, so no admin flag is stacked on another flag", async () => {
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      status: "quarantined",
      flag_reason: "amount_out_of_range",
    });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    await within(dialog).findByText(/Held by the system/);
    expect(
      within(dialog).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    expect(queryNoteBox(dialog, "Reason")).toBeNull();
  });

  it("given a viewer > then no Flag dispute, and it says who can flag", async () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(
      within(dialog).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    expect(
      within(dialog).getByText(
        "Only an approver with conversion rights can flag a transaction.",
      ),
    ).toBeInTheDocument();
  });
});

describe("Remove flag: only on an admin's flag (#5304, #5298 H1)", () => {
  async function openAdminFlag(stored: Partial<Stored> = {}) {
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      admin_flag_reason: ADMIN_NOTE,
      ...stored,
    });
    server.events[CONVERSION] = [adminEvent(CONVERSION, true)];
    serveList([CONVERSION]);
    renderPage();
    const dialog = await openRow(CONVERSION);
    await within(dialog).findByText(
      `Flagged by krit.s · ${formatDateTime(FLAGGED_AT)}`,
    );
    return dialog;
  }

  it("given an admin's flag > then Remove flag asks first, reads the flag again, then sends flagged false with the type and the note", async () => {
    const dialog = await openAdminFlag();
    expect(within(dialog).getByText(`Note: ${ADMIN_NOTE}`)).toBeInTheDocument();

    typeNote(dialog, "Why remove the flag", "  Checked: the order is genuine ");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );

    // Asking is not sending.
    const question = within(dialog).getByRole("group", {
      name: "Remove the flag?",
    });
    expect(question).toHaveTextContent(
      "This releases the hold on the order, so it can count toward the member's withdrawable cashback and quest score again.",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();

    const recordReads = api.getTransactionDetail.mock.calls.length;
    const activityReads = api.getPlatformActivity.mock.calls.length;
    fireEvent.click(
      within(question).getByRole("button", { name: "Yes, remove the flag" }),
    );

    await waitFor(() =>
      expect(flagWrites()).toEqual([
        {
          id: CONVERSION,
          type: "conversion",
          flagged: false,
          reason: "Checked: the order is genuine",
        },
      ]),
    );
    // The second look read the record and the newest flag event again.
    expect(api.getTransactionDetail.mock.calls.length).toBeGreaterThan(
      recordReads,
    );
    expect(api.getPlatformActivity.mock.calls.length).toBeGreaterThan(
      activityReads,
    );
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Flag removed"),
    );
    expect(await within(dialog).findByText("Flagged: no")).toBeInTheDocument();
  });

  it("given the note is emptied while the question is open > then the yes stays off", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    typeNote(dialog, "Why remove the flag", "   ");

    const yes = within(dialog).getByRole("button", {
      name: "Yes, remove the flag",
    });
    expect(yes).toBeDisabled();
    expect(yes).toHaveAccessibleDescription(
      "Write a note. The server keeps it with the flag.",
    );
    fireEvent.click(yes);
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
  });

  it("given Cancel on the question > then nothing is sent", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(
      within(dialog).queryByRole("group", { name: "Remove the flag?" }),
    ).toBeNull();
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
  });

  it("given an admin's flag on a record that keeps a reason of the system's > then the box and the question name it, and the yes still sends while that reason is unchanged", async () => {
    const dialog = await openAdminFlag({ flag_reason: "missing_merchant_id" });
    expect(
      within(dialog).getByText(
        "The record also keeps a reason the system stored with an earlier flag: missing_merchant_id. This page cannot tell whether that flag is still on. If it is, Remove flag clears it too.",
      ),
    ).toBeInTheDocument();

    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    const question = within(dialog).getByRole("group", {
      name: "Remove the flag?",
    });
    expect(question).toHaveTextContent(
      "If the system's flag (missing_merchant_id) is still on, this clears it too.",
    );

    // The second look compares the reason it read with the one shown.
    fireEvent.click(
      within(question).getByRole("button", { name: "Yes, remove the flag" }),
    );
    await waitFor(() =>
      expect(flagWrites()).toEqual([
        {
          id: CONVERSION,
          type: "conversion",
          flagged: false,
          reason: "Checked",
        },
      ]),
    );
  });

  it("given the server refuses Remove flag > then its words are shown", async () => {
    const dialog = await openAdminFlag();
    api.putTransactionFlag.mockRejectedValue(
      apiError(403, "Forbidden resource"),
    );
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. Forbidden resource",
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    // The question closed on the yes; the note stays for another try.
    expect(
      within(dialog).queryByRole("group", { name: "Remove the flag?" }),
    ).toBeNull();
    expect(noteBox(dialog, "Why remove the flag")).toHaveValue("Checked");
    expect(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    ).toBeEnabled();
  });

  it("given the system held the conversion after the window opened > then the yes sends nothing, says so, and draws the flag again", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    server.records[CONVERSION].status = "quarantined";
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. It changed while this window was open, so nothing was sent. The flag is shown again as stored now.",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
    expect(
      await within(dialog).findByText(/Held by the system/),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given the system stored a reason after the window opened > then the yes sends nothing", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    (server.records[CONVERSION].raw as Record<string, unknown>).flag_reason =
      "postback_integrity_failed";
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It changed while this window was open, so nothing was sent.",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
  });

  it("given the second look cannot read who flagged it > then the yes sends nothing, and the server's words are shown", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    api.getPlatformActivity.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. Internal server error",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("given the second look cannot read the record > then the yes sends nothing, and the server's words are shown", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    api.getTransactionDetail.mockRejectedValue(
      apiError(503, "Service unavailable"),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save the flag. Service unavailable",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("given a viewer > then an admin's flag shows who set it, with no Remove flag", async () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    const dialog = await openAdminFlag();
    expect(
      within(dialog).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(queryNoteBox(dialog, "Why remove the flag")).toBeNull();
  });

  it("given no note > then Remove flag stays off and says why, and the question never opens", async () => {
    const dialog = await openAdminFlag();
    const remove = within(dialog).getByRole("button", { name: "Remove flag" });
    expect(remove).toBeDisabled();
    expect(remove).toHaveAccessibleDescription(
      "Write a note. The server keeps it with the flag.",
    );
    fireEvent.click(remove);
    expect(
      within(dialog).queryByRole("group", { name: "Remove the flag?" }),
    ).toBeNull();

    typeNote(dialog, "Why remove the flag", "Checked");
    expect(remove).toBeEnabled();
    expect(
      within(dialog).queryByText(
        "Write a note. The server keeps it with the flag.",
      ),
    ).toBeNull();
  });

  it("given an admin's flag on a withdrawal > then the question says what removing it does to a withdrawal, never the order's hold", async () => {
    store(WITHDRAWAL, {
      type: "withdrawal",
      flagged: true,
      admin_flag_reason: ADMIN_NOTE,
    });
    server.events[WITHDRAWAL] = [adminEvent(WITHDRAWAL, true)];
    serveList([WITHDRAWAL]);
    renderPage();
    const dialog = await openRow(WITHDRAWAL);
    await within(dialog).findByText(
      `Flagged by krit.s · ${formatDateTime(FLAGGED_AT)}`,
    );

    typeNote(dialog, "Why remove the flag", "Checked with the bank");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    const question = within(dialog).getByRole("group", {
      name: "Remove the flag?",
    });
    expect(question).toHaveTextContent(
      "The withdrawal is no longer marked as disputed. Your note is kept with the flag and in Platform activity.",
    );
    expect(question).not.toHaveTextContent(/hold on the order/);

    fireEvent.click(
      within(question).getByRole("button", { name: "Yes, remove the flag" }),
    );
    await waitFor(() =>
      expect(flagWrites()).toEqual([
        {
          id: WITHDRAWAL,
          type: "withdrawal",
          flagged: false,
          reason: "Checked with the bank",
        },
      ]),
    );
  });

  it("given another admin flagged it again after the window opened > then the yes sends nothing, since the flag shown is not the one stored now", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    // Removed and flagged again elsewhere: still an admin's flag, but not
    // the one this window drew.
    server.events[CONVERSION] = [
      adminEvent(CONVERSION, true, "nok.p"),
      adminEvent(CONVERSION, false, "nok.p"),
      ...server.events[CONVERSION],
    ];
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It changed while this window was open, so nothing was sent.",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
    expect(
      await within(dialog).findByText(
        `Flagged by nok.p · ${formatDateTime(FLAGGED_AT)}`,
      ),
    ).toBeInTheDocument();
  });

  it("given the admin's flag event the window drew names no id > then the yes sends nothing, since the second look cannot tell it is the same flag", async () => {
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      admin_flag_reason: ADMIN_NOTE,
    });
    server.events[CONVERSION] = [{ ...adminEvent(CONVERSION, true), _id: "" }];
    serveList([CONVERSION]);
    renderPage();
    const dialog = await openRow(CONVERSION);
    await within(dialog).findByText(
      `Flagged by krit.s · ${formatDateTime(FLAGGED_AT)}`,
    );

    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "It changed while this window was open, so nothing was sent.",
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
  });

  it("given Remove flag and then Flag dispute in one opening, on the app's own query client > then the new flag is drawn as the admin's own, read fresh, never as the system's", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );
    await within(dialog).findByText("Flagged: no");

    typeNote(dialog, "Reason", "Member disputes it again");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );
    await within(dialog).findByText("Flagged: yes");

    expect(
      await within(dialog).findByText(
        `Flagged by you · ${formatDateTime(FLAGGED_AT)}`,
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/Held by the system/)).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    ).toBeInTheDocument();
  });

  it("given the window is closed while Remove flag runs and the server refuses it > then a toast says so, naming the transaction", async () => {
    const dialog = await openAdminFlag();
    const held = holdFlagWrites();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );
    await waitFor(() => expect(held).toHaveLength(1));

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    held[0].reject(apiError(403, "Forbidden resource"));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        `Could not save the flag on ${CONVERSION}. Forbidden resource`,
      ),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("given the window is closed while Remove flag runs and the server accepts it > then the toast says so, naming the transaction", async () => {
    const dialog = await openAdminFlag();
    const held = holdFlagWrites();
    typeNote(dialog, "Why remove the flag", "Checked");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );
    await waitFor(() => expect(held).toHaveLength(1));

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    held[0].resolve({ _id: CONVERSION, flagged: false });

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        `Flag removed from ${CONVERSION}`,
      ),
    );
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});

describe("a write that ends after its window closed (#5304 review round 2, L1)", () => {
  const OTHER = "665f0c0ffee0000000000c02";

  /** How often a row's record and its flag events were read. */
  function readsOf(id: string) {
    return {
      record: api.getTransactionDetail.mock.calls.filter(
        ([readId]) => readId === id,
      ).length,
      activity: api.getPlatformActivity.mock.calls.filter(
        ([query]) => (query as { entity_id?: string }).entity_id === id,
      ).length,
    };
  }

  it("given another row's window is open with Remove flag's question > then that window is not read again: its note, its question and focus stay; the list is read again, and the toast names the row written", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    store(OTHER, {
      type: "conversion",
      flagged: true,
      admin_flag_reason: ADMIN_NOTE,
    });
    server.events[OTHER] = [adminEvent(OTHER, true)];
    serveList([CONVERSION, OTHER]);
    const held = holdFlagWrites();
    renderPage();

    const first = await openRow(CONVERSION);
    typeNote(first, "Reason", "Member says it was cancelled");
    fireEvent.click(
      within(first).getByRole("button", { name: "Flag dispute" }),
    );
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(within(first).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const second = await openRow(OTHER);
    await within(second).findByText(
      `Flagged by krit.s · ${formatDateTime(FLAGGED_AT)}`,
    );
    typeNote(
      second,
      "Why remove the flag",
      "Checked the order with the partner",
    );
    fireEvent.click(
      within(second).getByRole("button", { name: "Remove flag" }),
    );
    const question = within(second).getByRole("group", {
      name: "Remove the flag?",
    });
    await waitFor(() => expect(document.activeElement).toBe(question));
    const before = readsOf(OTHER);
    const listReads = api.getTransactions.mock.calls.length;
    // From now on a read answers late, as on a slow network.
    api.getTransactionDetail.mockImplementation(() => new Promise(() => {}));
    api.getPlatformActivity.mockImplementation(() => new Promise(() => {}));

    // The first window's write ends now, accepted by the server.
    held[0].resolve({ _id: CONVERSION, flagged: true });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    // The list's pages are read again, as every write did before this fix.
    await waitFor(() =>
      expect(api.getTransactions.mock.calls.length).toBeGreaterThan(listReads),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(readsOf(OTHER)).toEqual(before);
    expect(
      within(second).getByRole("group", { name: "Remove the flag?" }),
    ).toBe(question);
    expect(document.activeElement).toBe(question);
    expect(noteBox(second, "Why remove the flag")).toHaveValue(
      "Checked the order with the partner",
    );
    expect(toastMock.success).toHaveBeenCalledWith(
      `Flag saved on ${CONVERSION}`,
    );
    expect(api.putTransactionFlag).toHaveBeenCalledTimes(1);
  });

  it("given the window is closed while Flag dispute's second look runs, and the system flagged the row meanwhile > then nothing is sent, and the toast says it changed while its window was open", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    // The second look's read answers when the test says so.
    const looks: ((answer: unknown) => void)[] = [];
    api.getTransactionDetail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          looks.push(resolve);
        }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );
    await waitFor(() => expect(looks).toHaveLength(1));

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      flag_reason: "postback_integrity_failed",
    });
    looks[0](structuredClone(server.records[CONVERSION]));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        `Could not save the flag on ${CONVERSION}. It changed while its window was open, so nothing was sent.`,
      ),
    );
    expect(api.putTransactionFlag).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});

describe("the window's focus and names (#5304 review round 1, L1 to L3)", () => {
  async function openAdminFlag() {
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      admin_flag_reason: ADMIN_NOTE,
    });
    server.events[CONVERSION] = [adminEvent(CONVERSION, true)];
    serveList([CONVERSION]);
    renderPage();
    const dialog = await openRow(CONVERSION);
    await within(dialog).findByText(
      `Flagged by krit.s · ${formatDateTime(FLAGGED_AT)}`,
    );
    return dialog;
  }

  it("given the window opens > then the dialog is named by its heading", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(dialog).toHaveAccessibleName(`Transaction ${CONVERSION}`);
  });

  it("given the window opens > then focus is not moved to the flag; only a write that ends moves it there", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(document.activeElement).not.toBe(
      within(dialog).getByRole("group", { name: "Flag" }),
    );
  });

  it("given Remove flag is pressed > then focus moves into the question, which is read with what it does; Cancel brings focus back to Remove flag", async () => {
    const dialog = await openAdminFlag();
    typeNote(dialog, "Why remove the flag", "Checked");
    const remove = within(dialog).getByRole("button", { name: "Remove flag" });
    remove.focus();
    fireEvent.click(remove);

    const question = within(dialog).getByRole("group", {
      name: "Remove the flag?",
    });
    await waitFor(() => expect(document.activeElement).toBe(question));
    expect(question).toHaveAccessibleDescription(
      /^This releases the hold on the order/,
    );

    fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole("button", { name: "Remove flag" }),
      ),
    );
  });

  it("given a saved Flag dispute takes the pressed button away > then focus moves to the flag, never to the page", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    const flag = within(dialog).getByRole("button", { name: "Flag dispute" });
    flag.focus();
    fireEvent.click(flag);

    await within(dialog).findByText("Flagged: yes");
    await waitFor(() =>
      expect(within(dialog).queryByText("Checking who flagged it…")).toBeNull(),
    );
    expect(document.activeElement).toBe(
      within(dialog).getByRole("group", { name: "Flag" }),
    );
  });

  it("given a write the server refuses > then focus is on the flag, beside the server's words", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    api.putTransactionFlag.mockRejectedValue(
      apiError(403, "Forbidden resource"),
    );
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    const alert = await within(dialog).findByRole("alert");
    const area = within(dialog).getByRole("group", { name: "Flag" });
    await waitFor(() => expect(document.activeElement).toBe(area));
    expect(area).toContainElement(alert);
  });

  it("given a note box > then it is marked required, its count is read with it, and the button says why it is off", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    const box = noteBox(dialog, "Reason");
    expect(box).toBeRequired();
    expect(box).toHaveAccessibleName("Reason (required)");
    expect(box).toHaveAccessibleDescription(
      "0 of 500 characters. Kept with the flag and in Platform activity.",
    );
    const flag = within(dialog).getByRole("button", { name: "Flag dispute" });
    expect(flag).toBeDisabled();
    expect(flag).toHaveAccessibleDescription(
      "Write a note. The server keeps it with the flag.",
    );

    typeNote(dialog, "Reason", "Member says it was cancelled");
    expect(flag).toBeEnabled();
    expect(flag).not.toHaveAccessibleDescription();
  });
});

describe("Remove flag: never on a system flag (#5304, #5305 not built)", () => {
  async function openFlagged(stored: Partial<Stored>) {
    store(CONVERSION, { type: "conversion", flagged: true, ...stored });
    serveList([CONVERSION]);
    renderPage();
    const dialog = await openRow(CONVERSION);
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenCalledWith({
        action: "transaction.flag",
        entity_id: CONVERSION,
        limit: 1,
      }),
    );
    await waitFor(() =>
      expect(within(dialog).queryByText("Checking who flagged it…")).toBeNull(),
    );
    return dialog;
  }

  function expectNoRemoveFlag(dialog: HTMLElement) {
    expect(
      within(dialog).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(queryNoteBox(dialog, "Why remove the flag")).toBeNull();
    expect(flagWrites().filter((write) => write.flagged === false)).toEqual([]);
  }

  function expectNoHeldLink(dialog: HTMLElement) {
    expect(
      within(dialog).queryByRole("link", { name: "Open Held conversions" }),
    ).toBeNull();
  }

  it("given a conversion the system holds for review > then no Remove flag, and it points to Held conversions", async () => {
    const dialog = await openFlagged({
      status: "quarantined",
      flag_reason: "amount_out_of_range",
    });
    expect(within(dialog).getByText(/Held by the system/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "The system holds this conversion for review, for example after a failed integrity check. Review and release it on Held conversions, which checks it first.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Reason stored on the record: amount_out_of_range",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: "Open Held conversions" }),
    ).toHaveAttribute("href", "/conversion/held");
    expect(
      within(dialog).getByText(
        "Remove flag is off here, because it would release the system's hold too.",
      ),
    ).toBeInTheDocument();
    expectNoRemoveFlag(dialog);
  });

  it("given a conversion the system holds until it is priced > then no Remove flag", async () => {
    const dialog = await openFlagged({ ingest_fx_pending: true });
    expect(
      within(dialog).getByText(
        "The system holds this conversion until it can price it in US dollars.",
      ),
    ).toBeInTheDocument();
    expectNoHeldLink(dialog);
    expectNoRemoveFlag(dialog);
  });

  it("given an admin's flag stacked on a system hold > then no Remove flag, since it would release the hold too", async () => {
    server.events[CONVERSION] = [adminEvent(CONVERSION, true)];
    const dialog = await openFlagged({
      status: "quarantined",
      admin_flag_reason: ADMIN_NOTE,
    });
    expect(
      within(dialog).getByText(
        `An admin also flagged it: krit.s · ${formatDateTime(FLAGGED_AT)}.`,
      ),
    ).toBeInTheDocument();
    // The note may be that admin's, or an earlier removal's: never the hold's reason.
    expect(
      within(dialog).getByText(`Last admin note: ${ADMIN_NOTE}`),
    ).toBeInTheDocument();
    expectNoRemoveFlag(dialog);
  });

  it("given a flag whose newest event is not an admin's flag > then it is the system's, with no Remove flag and no Held conversions link", async () => {
    // The newest event removed an admin's flag; the system flagged it since.
    server.events[CONVERSION] = [adminEvent(CONVERSION, false)];
    const dialog = await openFlagged({ flag_reason: "missing_merchant_id" });
    expect(
      within(dialog).getByText(
        "The system flagged this conversion, for example when a partner's postback failed a check.",
      ),
    ).toBeInTheDocument();
    // Held conversions lists only a conversion held for review (#5298 round 2, F4).
    expectNoHeldLink(dialog);
    expectNoRemoveFlag(dialog);
  });

  it("given a withdrawal the system flagged > then no Remove flag and no Held conversions link", async () => {
    store(WITHDRAWAL, { type: "withdrawal", flagged: true });
    serveList([WITHDRAWAL]);
    renderPage();
    const dialog = await openRow(WITHDRAWAL);
    expect(
      await within(dialog).findByText(
        "The system flagged this withdrawal, for example when its on-chain record failed.",
      ),
    ).toBeInTheDocument();
    expectNoHeldLink(dialog);
    expectNoRemoveFlag(dialog);
  });

  it("given a country-scoped admin who sees no flag event > then no Remove flag, and it says why", async () => {
    perms.countrySet = ["TH"];
    const dialog = await openFlagged({ admin_flag_reason: ADMIN_NOTE });
    expect(
      within(dialog).getByText(
        "Who flagged it is not shown for your country scope, so Remove flag is off here. An HQ admin can check it in Platform activity and remove it.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(`Last admin note: ${ADMIN_NOTE}`),
    ).toBeInTheDocument();
    expectNoRemoveFlag(dialog);
  });

  it("given who flagged it cannot be read > then no Remove flag, the server's words, and Try again", async () => {
    api.getPlatformActivity.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      admin_flag_reason: ADMIN_NOTE,
    });
    serveList([CONVERSION]);
    renderPage();
    const dialog = await openRow(CONVERSION);

    expect(
      await within(dialog).findByText(
        "Could not check who flagged it. Internal server error",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Remove flag is off until it is known who flagged it.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(`Last admin note: ${ADMIN_NOTE}`),
    ).toBeInTheDocument();
    expectNoRemoveFlag(dialog);

    server.events[CONVERSION] = [adminEvent(CONVERSION, true)];
    api.getPlatformActivity.mockImplementation(async () => ({
      data: server.events[CONVERSION],
      total: 1,
      page: 1,
      limit: 1,
    }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(
      await within(dialog).findByRole("button", { name: "Remove flag" }),
    ).toBeInTheDocument();
  });
});

describe("who may remove a flag, said the same in every flagged state (#5304 review round 2, L2)", () => {
  const ONLY_APPROVER =
    "Only an approver with conversion rights can remove a flag.";

  const FLAGGED_STATES = [
    {
      state: "an admin's flag",
      shown: `Flagged by krit.s · ${formatDateTime(FLAGGED_AT)}`,
      arrange: () => {
        store(CONVERSION, {
          type: "conversion",
          flagged: true,
          admin_flag_reason: ADMIN_NOTE,
        });
        server.events[CONVERSION] = [adminEvent(CONVERSION, true)];
      },
    },
    {
      state: "a hold of the system's",
      shown: "Held by the system",
      arrange: () => {
        store(CONVERSION, {
          type: "conversion",
          flagged: true,
          status: "quarantined",
          flag_reason: "amount_out_of_range",
        });
      },
    },
    {
      state: "a flag whose source the country scope hides",
      shown: /^Who flagged it is not shown for your country scope/,
      arrange: () => {
        perms.countrySet = ["TH"];
        store(CONVERSION, {
          type: "conversion",
          flagged: true,
          admin_flag_reason: ADMIN_NOTE,
        });
      },
    },
    {
      state: "a flag whose source cannot be read",
      shown: "Could not check who flagged it. Internal server error",
      arrange: () => {
        api.getPlatformActivity.mockRejectedValue(
          apiError(500, "Internal server error"),
        );
        store(CONVERSION, {
          type: "conversion",
          flagged: true,
          admin_flag_reason: ADMIN_NOTE,
        });
      },
    },
  ];

  it.each(FLAGGED_STATES)(
    "given a viewer on $state > then one line says who can remove a flag, and nothing says why Remove flag is off",
    async ({ shown, arrange }) => {
      perms.apiRole = "viewer";
      perms.role = "viewer";
      arrange();
      serveList([CONVERSION]);
      renderPage();

      const dialog = await openRow(CONVERSION);
      expect(await within(dialog).findByText(shown)).toBeInTheDocument();
      expect(within(dialog).getAllByText(ONLY_APPROVER)).toHaveLength(1);
      expect(
        within(dialog).queryAllByText(/Remove flag is off|An HQ admin can/),
      ).toEqual([]);
      expect(
        within(dialog).queryByRole("button", { name: "Remove flag" }),
      ).toBeNull();
      expect(queryNoteBox(dialog, "Why remove the flag")).toBeNull();
    },
  );

  it.each(FLAGGED_STATES)(
    "given an approver on $state > then no line says only an approver can remove it",
    async ({ shown, arrange }) => {
      arrange();
      serveList([CONVERSION]);
      renderPage();

      const dialog = await openRow(CONVERSION);
      expect(await within(dialog).findByText(shown)).toBeInTheDocument();
      expect(within(dialog).queryByText(ONLY_APPROVER)).toBeNull();
    },
  );
});

describe("reads are announced (#5304 review round 2, L3)", () => {
  /** The next read of `fn` fails when the test says so. */
  function holdNextRead(fn: typeof api.getTransactionDetail) {
    const reads: ((error: unknown) => void)[] = [];
    fn.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          reads.push(reject);
        }),
    );
    return reads;
  }

  it("given the record is being read > then Loading is a status; given the read fails > then its words are an alert", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    const reads = holdNextRead(api.getTransactionDetail);
    renderPage();

    const dialog = await openWindow(CONVERSION);
    expect(within(dialog).getByRole("status")).toHaveTextContent("Loading…");
    await waitFor(() => expect(reads).toHaveLength(1));
    reads[0](apiError(500, "Internal server error"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not load this transaction. Internal server error",
    );
  });

  it("given who flagged it is being read > then that line is a status; given the read fails > then its words are an alert", async () => {
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      admin_flag_reason: ADMIN_NOTE,
    });
    serveList([CONVERSION]);
    const reads = holdNextRead(api.getPlatformActivity);
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Checking who flagged it…",
    );
    await waitFor(() => expect(reads).toHaveLength(1));
    reads[0](apiError(500, "Internal server error"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not check who flagged it. Internal server error",
    );
  });

  it("given an answer that is not this transaction's record > then its words are an alert", async () => {
    serveList([CONVERSION]);
    server.records[CONVERSION] = {
      id: CONVERSION,
      amount: 120,
      isFlagged: true,
    };
    renderPage();

    const dialog = await openWindow(CONVERSION);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The server's answer did not carry this transaction's record, so its flag is not shown.",
    );
  });
});

describe("the transaction's record (#5304)", () => {
  it("given a row opened again > then its record is read again, never drawn from the earlier answer", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    renderPage();

    const first = await openRow(CONVERSION);
    expect(within(first).getByText("Flagged: no")).toBeInTheDocument();
    fireEvent.click(within(first).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The system held it while the window was closed.
    store(CONVERSION, {
      type: "conversion",
      flagged: true,
      status: "quarantined",
      flag_reason: "amount_out_of_range",
    });
    const again = await openRow(CONVERSION);
    expect(within(again).getByText("Flagged: yes")).toBeInTheDocument();
    expect(
      await within(again).findByText(/Held by the system/),
    ).toBeInTheDocument();
    expect(
      within(again).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
  });

  it("given the record cannot be read > then the server's words and Try again, never an endless Loading", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    serveList([CONVERSION]);
    api.getTransactionDetail.mockRejectedValueOnce(
      apiError(500, "Internal server error"),
    );
    renderPage();

    const cell = await screen.findByText(CONVERSION);
    fireEvent.click(
      within(cell.closest("tr") as HTMLElement).getByRole("button", {
        name: "View",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "Could not load this transaction. Internal server error",
      ),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText("Flagged: no")).toBeInTheDocument();
  });

  it("given an answer that is not this transaction's record > then no flag control is drawn on a guess", async () => {
    serveList([CONVERSION]);
    server.records[CONVERSION] = {
      id: CONVERSION,
      amount: 120,
      isFlagged: true,
    };
    renderPage();

    const cell = await screen.findByText(CONVERSION);
    fireEvent.click(
      within(cell.closest("tr") as HTMLElement).getByRole("button", {
        name: "View",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "The server's answer did not carry this transaction's record, so its flag is not shown.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    // An amount from an answer that is not this record is not shown either.
    expect(within(dialog).queryByText(/^Amount:/)).toBeNull();

    // Try again reads the record again.
    store(CONVERSION, { type: "conversion", flagged: false });
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText("Flagged: no")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    ).toBeInTheDocument();
  });

  it("given a record that names no type > then no flag control is drawn, so no write is sent without one", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    delete server.records[CONVERSION].type;
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openWindow(CONVERSION);
    expect(
      await within(dialog).findByText(
        "The server's answer did not carry this transaction's record, so its flag is not shown.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Flag dispute" }),
    ).toBeNull();
    expect(queryNoteBox(dialog, "Reason")).toBeNull();
  });

  it("given a conversion's amount > then it is cut to 2 decimals, never rounded, with its currency", async () => {
    store(CONVERSION, { type: "conversion", flagged: false });
    server.records[CONVERSION].amount = 1290.559;
    serveList([CONVERSION]);
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(
      within(dialog).getByText("Amount: 1,290.55 THB"),
    ).toBeInTheDocument();
  });

  it("given a token withdrawal's amount > then it keeps up to 6 decimals, cut, with its currency", async () => {
    store(WITHDRAWAL, { type: "withdrawal", flagged: false });
    server.records[WITHDRAWAL].amount = 10.5555559;
    server.records[WITHDRAWAL].currency = "USDT";
    serveList([WITHDRAWAL]);
    renderPage();

    const dialog = await openRow(WITHDRAWAL);
    expect(
      within(dialog).getByText("Amount: 10.555555 USDT"),
    ).toBeInTheDocument();
  });
});
