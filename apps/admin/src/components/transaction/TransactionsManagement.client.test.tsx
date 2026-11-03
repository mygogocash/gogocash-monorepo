// @vitest-environment happy-dom
/**
 * #5304 review round 1, M2: the classic Transactions window through the real
 * API calls (`adminModulesApi.ts` and `adminV2SharedApi.ts`), with only the
 * HTTP client faked. The flag tests answer `getTransactionDetail` with an
 * object already in the shape the window reads; here the answers are the
 * API's own (`TransactionsService.findAll`, `findOne`, `exportCsv` and the
 * activity list), so an adapter that drops a field the flag is read from
 * leaves no flag control and fails.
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

const http = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({ default: http }));

vi.mock("react-hot-toast", () => ({ default: toastMock }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/transactions",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: "super_admin",
    apiRole: "superadmin",
    countrySet: "all",
    isHq: true,
    can: () => true,
  }),
}));

import { formatDateTime } from "@/lib/dateFormat";
import { makeQueryClient } from "@/lib/query/queryClient";

import TransactionsManagement from "./TransactionsManagement";

const CONVERSION = "665f0c0ffee0000000000c01";
const MEMBER = "665f0c0ffee0000000000001";
const FLAGGED_AT = "2026-10-20T03:15:00.000Z";
const ADMIN_NOTE = "Partner says this order was cancelled";

/** A stored conversion, as Mongo keeps it. */
type StoredConversion = {
  _id: string;
  user_id: string;
  payout: number;
  currency: string;
  conversion_status: string;
  datetime_conversion: string;
  offer_name: string;
  flagged: boolean;
  admin_flag_reason?: string;
  flag_reason?: string;
};

const db = {
  conversions: {} as Record<string, StoredConversion>,
  events: {} as Record<string, AdminV2ActivityEvent[]>,
  exportText: "",
};

/** `TransactionsService.mapConversion`: the row the list and the record answer. */
function apiRow(doc: StoredConversion) {
  return {
    _id: doc._id,
    type: "conversion",
    user_id: doc.user_id,
    amount: doc.payout,
    currency: doc.currency,
    status: doc.conversion_status,
    date: doc.datetime_conversion,
    offer_name: doc.offer_name,
    flagged: doc.flagged,
    ...(doc.admin_flag_reason
      ? { admin_flag_reason: doc.admin_flag_reason }
      : {}),
  };
}

function storeConversion(overrides: Partial<StoredConversion>) {
  db.conversions[CONVERSION] = {
    _id: CONVERSION,
    user_id: MEMBER,
    payout: 120,
    currency: "THB",
    conversion_status: "pending",
    datetime_conversion: "2026-10-14T13:41:00.000Z",
    offer_name: "Shopee TH",
    flagged: false,
    ...overrides,
  };
}

let eventSeq = 0;

function adminEvent(flagged: boolean, by: string): AdminV2ActivityEvent {
  eventSeq += 1;
  return {
    _id: `act-${eventSeq}`,
    occurred_at: FLAGGED_AT,
    actor_type: "admin",
    actor_id: "admin-7",
    actor_label: by,
    action: "transaction.flag",
    entity_type: "conversion",
    entity_id: CONVERSION,
    summary: flagged
      ? "Flagged conversion with an admin note"
      : "Unflagged conversion with an admin note",
    metadata: { flagged },
    changes: [],
  };
}

function notFound(message: string) {
  return { status: 404, data: { statusCode: 404, message } };
}

/** The API's routes, as the axios client is asked for them. */
async function answerGet(
  url: string,
  config?: { params?: Record<string, unknown> },
) {
  if (url === "/admin/transactions") {
    const rows = Object.values(db.conversions).map(apiRow);
    return {
      data: {
        data: rows,
        meta: { total: rows.length, page: 1, limit: 12, totalPages: 1 },
      },
    };
  }
  if (url === "/admin/transactions/export") {
    return { data: db.exportText };
  }
  if (url === "/admin/activity") {
    const params = config?.params ?? {};
    const events = (db.events[String(params.entity_id)] ?? []).filter(
      (event) => event.action === params.action,
    );
    const limit = Number(params.limit ?? 20);
    return {
      data: {
        data: events.slice(0, limit),
        total: events.length,
        page: 1,
        limit,
      },
    };
  }
  const record = /^\/admin\/transactions\/([^/]+)$/.exec(url);
  if (record) {
    const doc = db.conversions[decodeURIComponent(record[1])];
    if (!doc) throw notFound(`Transaction ${record[1]} not found`);
    // `findOne`: the mapped row, and the stored record as `raw`.
    return { data: { ...apiRow(doc), raw: structuredClone(doc) } };
  }
  throw notFound(`Cannot GET ${url}`);
}

/** `PUT /admin/transactions/:id/flag`: the DTO needs all three fields. */
async function answerPut(
  url: string,
  body: { type?: unknown; flagged?: unknown; reason?: unknown },
) {
  const flag = /^\/admin\/transactions\/([^/]+)\/flag$/.exec(url);
  const doc = flag ? db.conversions[decodeURIComponent(flag[1])] : undefined;
  if (!doc) throw notFound(`Cannot PUT ${url}`);
  if (body.type !== "conversion" && body.type !== "withdrawal") {
    throw {
      status: 400,
      data: {
        statusCode: 400,
        message: "transaction type must be conversion or withdrawal",
      },
    };
  }
  doc.flagged = body.flagged === true;
  doc.admin_flag_reason = String(body.reason);
  db.events[doc._id] = [
    adminEvent(doc.flagged, "you"),
    ...(db.events[doc._id] ?? []),
  ];
  return { data: apiRow(doc) };
}

function renderPage() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <TransactionsManagement />
    </QueryClientProvider>,
  );
}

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
  fireEvent.change(
    within(dialog).getByRole("textbox", { name: new RegExp(`^${label}\\b`) }),
    { target: { value: text } },
  );
}

function flagPuts() {
  return http.put.mock.calls.filter(([url]) => String(url).endsWith("/flag"));
}

beforeEach(() => {
  cleanup();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  db.conversions = {};
  db.events = {};
  db.exportText = "";
  eventSeq = 0;
  for (const fn of [
    ...Object.values(http),
    toastMock.success,
    toastMock.error,
  ]) {
    fn.mockReset();
  }
  http.get.mockImplementation(answerGet);
  http.put.mockImplementation(answerPut);
});

afterEach(() => {
  cleanup();
});

describe("the classic window on the API's own answers (#5304 review round 1, M2)", () => {
  it("given an admin's flag > then its source is read from the record and the event, and Remove flag sends flagged false with the type", async () => {
    storeConversion({ flagged: true, admin_flag_reason: ADMIN_NOTE });
    db.events[CONVERSION] = [adminEvent(true, "krit.s")];
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(
      await within(dialog).findByText(
        `Flagged by krit.s · ${formatDateTime(FLAGGED_AT)}`,
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(`Note: ${ADMIN_NOTE}`)).toBeInTheDocument();
    expect(within(dialog).getByText("Amount: 120.00 THB")).toBeInTheDocument();

    typeNote(dialog, "Why remove the flag", "Checked: the order is genuine");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove flag" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Yes, remove the flag" }),
    );

    await waitFor(() =>
      expect(flagPuts()).toEqual([
        [
          `/admin/transactions/${CONVERSION}/flag`,
          {
            type: "conversion",
            flagged: false,
            reason: "Checked: the order is genuine",
          },
        ],
      ]),
    );
    expect(await within(dialog).findByText("Flagged: no")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("Flag removed");
  });

  it("given a conversion the system holds for review > then Held by the system, its stored reason, and no Remove flag", async () => {
    storeConversion({
      flagged: true,
      conversion_status: "quarantined",
      flag_reason: "amount_out_of_range",
    });
    renderPage();

    const dialog = await openRow(CONVERSION);
    expect(
      await within(dialog).findByText("Held by the system"),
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
      within(dialog).queryByRole("button", { name: "Remove flag" }),
    ).toBeNull();
  });

  it("given a row that is not flagged > then Flag dispute sends the type, the flag and the note, and the new flag is the admin's", async () => {
    storeConversion({ flagged: false });
    renderPage();

    const dialog = await openRow(CONVERSION);
    typeNote(dialog, "Reason", "Member says it was cancelled");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Flag dispute" }),
    );

    await waitFor(() =>
      expect(flagPuts()).toEqual([
        [
          `/admin/transactions/${CONVERSION}/flag`,
          {
            type: "conversion",
            flagged: true,
            reason: "Member says it was cancelled",
          },
        ],
      ]),
    );
    expect(
      await within(dialog).findByText(
        `Flagged by you · ${formatDateTime(FLAGGED_AT)}`,
      ),
    ).toBeInTheDocument();
  });

  it("given the API's text/csv, with its own byte-order mark or none > then the file holds exactly one", async () => {
    const saved: Blob[] = [];
    const created = URL.createObjectURL;
    const revoked = URL.revokeObjectURL;
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      saved.push(blob as Blob);
      return "blob:transactions";
    };
    URL.revokeObjectURL = () => {};
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    try {
      storeConversion({});
      db.exportText = `\uFEFF_id,type,offer_name\n${CONVERSION},conversion,ช้อปปี้`;
      renderPage();

      fireEvent.click(
        await screen.findByRole("button", { name: "Export CSV" }),
      );
      await waitFor(() => expect(saved).toHaveLength(1));
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await saved[0].arrayBuffer(),
      );
      expect(text).toBe(
        `\uFEFF_id,type,offer_name\n${CONVERSION},conversion,ช้อปปี้`,
      );
      expect(http.get).toHaveBeenCalledWith("/admin/transactions/export");
    } finally {
      URL.createObjectURL = created;
      URL.revokeObjectURL = revoked;
      click.mockRestore();
    }
  });
});
