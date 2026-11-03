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

/** An admin's `transaction.flag` event, as Platform activity answers it. */
function adminEvent(
  id: string,
  flagged: boolean,
  by = "krit.s",
): AdminV2ActivityEvent {
  return {
    _id: `act-${id}-${flagged}`,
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

/** Opens a row's View and waits until the flag is drawn from its record. */
async function openRow(id: string) {
  const cell = await screen.findByText(id);
  const row = cell.closest("tr");
  if (!row) throw new Error(`no table row for ${id}`);
  fireEvent.click(within(row).getByRole("button", { name: "View" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(/^Flagged: /);
  return dialog;
}

function typeNote(dialog: HTMLElement, label: string, text: string) {
  fireEvent.change(within(dialog).getByLabelText(label), {
    target: { value: text },
  });
}

const ADMIN_NOTE = "Partner says this order was cancelled";

beforeEach(() => {
  cleanup();
  setViewport(1280);
  server.records = {};
  server.events = {};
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
    expect(within(dialog).getByLabelText("Reason")).toHaveValue(
      "Member says it was cancelled",
    );
    expect(toastMock.success).not.toHaveBeenCalled();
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
    expect(within(dialog).queryByLabelText("Reason")).toBeNull();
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

  it("given a viewer > then an admin's flag shows who set it, with no Remove flag", async () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    const dialog = await openAdminFlag();
    expect(
      within(dialog).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
    expect(within(dialog).queryByLabelText("Why remove the flag")).toBeNull();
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
    expect(within(dialog).queryByLabelText("Why remove the flag")).toBeNull();
    expect(flagWrites().filter((write) => write.flagged === false)).toEqual([]);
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
    expectNoRemoveFlag(dialog);
  });

  it("given a conversion the system holds until it is priced > then no Remove flag", async () => {
    const dialog = await openFlagged({ ingest_fx_pending: true });
    expect(
      within(dialog).getByText(
        "The system holds this conversion until it can price it in US dollars.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("link", { name: "Open Held conversions" }),
    ).toBeNull();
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
    expectNoRemoveFlag(dialog);
  });

  it("given a flag whose newest event is not an admin's flag > then it is the system's, with no Remove flag", async () => {
    // The newest event removed an admin's flag; the system flagged it since.
    server.events[CONVERSION] = [adminEvent(CONVERSION, false)];
    const dialog = await openFlagged({ flag_reason: "missing_merchant_id" });
    expect(
      within(dialog).getByText(
        "The system flagged this conversion, for example when a partner's postback failed a check.",
      ),
    ).toBeInTheDocument();
    expectNoRemoveFlag(dialog);
  });

  it("given a withdrawal the system flagged > then no Remove flag", async () => {
    store(WITHDRAWAL, { type: "withdrawal", flagged: true });
    serveList([WITHDRAWAL]);
    renderPage();
    const dialog = await openRow(WITHDRAWAL);
    expect(
      await within(dialog).findByText(
        "The system flagged this withdrawal, for example when its on-chain record failed.",
      ),
    ).toBeInTheDocument();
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
  });
});
