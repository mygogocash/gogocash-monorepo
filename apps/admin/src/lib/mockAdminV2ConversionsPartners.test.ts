import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_V2_CONVERSION_EXPORT_COLUMNS } from "@gogocash/contracts";
import type { MockApiResult } from "@/lib/mockApiCore";
import {
  __resetMockAdminV2ConversionsPartnersForTest,
  tryMockAdminV2ConversionsPartnersRequest,
} from "@/lib/mockAdminV2ConversionsPartners";

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const HQ_ONLY = "Unsorted rejection notes are for head-office admins only.";
const INTERNAL = { statusCode: 500, message: "Internal server error" };

/** Calls the hook the way `handleMockApiRequest` does; `path` has slashes. */
function call(
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: unknown,
  role = "super_admin",
): MockApiResult | null {
  return tryMockAdminV2ConversionsPartnersRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
}

function answer(result: MockApiResult | null): MockApiResult {
  expect(result, "the mock owns this route").not.toBeNull();
  return result!;
}

function bodyOf<T>(result: MockApiResult | null): T {
  return answer(result).body as T;
}

function setState(key: string, state: string) {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", `${key}:${state}`);
}

/** The data rows of an export: no BOM, no header, no trailing newline. */
function csvRows(csv: string): string[] {
  return csv.slice(0, -1).split("\n").slice(1);
}

/** The conversion ID cell of each row (it never contains a comma). */
function conversionIds(rows: string[]): string[] {
  return rows.map((row) => row.slice(0, row.indexOf(",")));
}

beforeEach(() => __resetMockAdminV2ConversionsPartnersForTest());
afterEach(() => vi.unstubAllEnvs());

describe("GET admin/rejection-reasons/unmapped (rejection-notes)", () => {
  const unmapped = (query: Record<string, string> = {}) =>
    call("GET", "admin/rejection-reasons/unmapped", query);

  it("lists the four unsorted notes, newest first", () => {
    const result = answer(unmapped());
    expect(result.status).toBe(200);
    const { items } = result.body as { items: { note_key: string }[] };
    expect(items).toHaveLength(4);
    expect(items[0].note_key).toBe("due to fraudulent activity detected");
  });

  it("cuts limit to 1..500 and reads a missing limit as 100", () => {
    expect(
      bodyOf<{ items: unknown[] }>(unmapped({ limit: "2" })).items,
    ).toHaveLength(2);
    expect(
      bodyOf<{ items: unknown[] }>(unmapped({ limit: "0" })).items,
    ).toHaveLength(1);
    expect(bodyOf<{ items: unknown[] }>(unmapped()).items).toHaveLength(4);
  });

  it("answers an empty list", () => {
    setState("rejection-notes", "empty");
    expect(answer(unmapped())).toEqual({ status: 200, body: { items: [] } });
  });

  it("answers the drawn error", () => {
    setState("rejection-notes", "error");
    expect(answer(unmapped())).toEqual({ status: 500, body: INTERNAL });
  });

  it("refuses a non-head-office reader with the HQ words", () => {
    setState("rejection-notes", "refused");
    expect(answer(unmapped())).toEqual({
      status: 403,
      body: { statusCode: 403, message: HQ_ONLY, error: "Forbidden" },
    });
  });
});

describe("GET admin/rejection-reasons/mapped (saved-rejection-notes)", () => {
  const mapped = () => call("GET", "admin/rejection-reasons/mapped");

  it("lists the three saved notes, newest save first", () => {
    const result = answer(mapped());
    expect(result.status).toBe(200);
    const { items } = result.body as {
      items: { note_key: string; sample_note: string | null }[];
    };
    expect(items).toHaveLength(3);
    expect(items[0].note_key).toBe("not match with advertiser report");
    expect(items[2].sample_note).toBeNull();
  });

  it("answers an empty list", () => {
    setState("saved-rejection-notes", "empty");
    expect(answer(mapped())).toEqual({ status: 200, body: { items: [] } });
  });

  it("answers the drawn error", () => {
    setState("saved-rejection-notes", "error");
    expect(answer(mapped())).toEqual({ status: 500, body: INTERNAL });
  });

  it("refuses a non-head-office reader with the HQ words", () => {
    setState("saved-rejection-notes", "refused");
    expect(answer(mapped())).toEqual({
      status: 403,
      body: { statusCode: 403, message: HQ_ONLY, error: "Forbidden" },
    });
  });
});

describe("POST admin/rejection-reasons/map (rejection-note-map)", () => {
  const save = (body: unknown, role?: string) =>
    call("POST", "admin/rejection-reasons/map", {}, body, role);
  const itemsAt = (path: string) =>
    bodyOf<{ items: Record<string, unknown>[] }>(call("GET", path)).items;

  it("saves a first type and moves the note from unsorted to saved", () => {
    expect(answer(save({ note: "Duplicate order.", type: "repeat" }))).toEqual({
      status: 200,
      body: {
        note_key: "duplicate order",
        type: "repeat",
        previous_type: null,
      },
    });
    expect(itemsAt("admin/rejection-reasons/unmapped")).toHaveLength(3);
    const saved = itemsAt("admin/rejection-reasons/mapped");
    expect(saved).toHaveLength(4);
    expect(saved[0]).toMatchObject({
      note_key: "duplicate order",
      sample_note: "Duplicate order",
      source: "optimise",
      sightings: 37,
    });
  });

  it("changes a saved type and reports the one it replaces", () => {
    expect(answer(save({ note: "returned item", type: "other" })).body).toEqual(
      {
        note_key: "returned item",
        type: "other",
        previous_type: "cancelled_or_returned",
      },
    );
  });

  it("refuses a blank note or an unknown type with the route's message", () => {
    for (const body of [
      { note: "   ", type: "repeat" },
      { note: "x", type: "nope" },
    ]) {
      expect(answer(save(body))).toEqual({
        status: 400,
        body: {
          message: "Enter the partner note and one of the reason types.",
        },
      });
    }
  });

  it("refuses an editor, whom the API refuses on rank", () => {
    expect(answer(save({ note: "x", type: "repeat" }, "editor"))).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });

  it("answers a refused map write with the API's words, not the head-office ones", () => {
    setState("rejection-note-map", "refused");
    expect(answer(save({ note: "Duplicate order.", type: "repeat" }))).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });

  it("lets an admin (rank approver) save", () => {
    expect(
      answer(save({ note: "Duplicate order.", type: "repeat" }, "admin"))
        .status,
    ).toBe(200);
  });

  it("answers the drawn error and saves nothing", () => {
    setState("rejection-note-map", "error");
    expect(answer(save({ note: "Duplicate order.", type: "repeat" }))).toEqual({
      status: 500,
      body: INTERNAL,
    });
    vi.unstubAllEnvs();
    expect(itemsAt("admin/rejection-reasons/mapped")).toHaveLength(3);
  });
});

describe("GET admin/affiliate/stuck-reservations (stuck-links)", () => {
  const stuck = () => call("GET", "admin/affiliate/stuck-reservations");

  it("falls through to today's handler without a state", () => {
    expect(stuck()).toBeNull();
  });

  it("answers an empty list", () => {
    setState("stuck-links", "empty");
    expect(answer(stuck())).toEqual({ status: 200, body: { rows: [] } });
  });

  it("answers the drawn error", () => {
    setState("stuck-links", "error");
    expect(answer(stuck())).toEqual({ status: 500, body: INTERNAL });
  });

  it("refuses a non-superadmin with the API words", () => {
    setState("stuck-links", "refused");
    expect(answer(stuck())).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });
});

describe("POST admin/affiliate/stuck-reservations/clear (stuck-links-clear)", () => {
  const clear = () =>
    call(
      "POST",
      "admin/affiliate/stuck-reservations/clear",
      {},
      {
        reservation_ids: ["rsv_missing"],
      },
    );

  it("falls through to today's handler without a state", () => {
    expect(clear()).toBeNull();
  });

  it("answers the drawn error", () => {
    setState("stuck-links-clear", "error");
    expect(answer(clear())).toEqual({ status: 500, body: INTERNAL });
  });

  it("refuses a non-superadmin with the API words", () => {
    setState("stuck-links-clear", "refused");
    expect(answer(clear())).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });

  it("ignores an empty state, because a write has no empty answer", () => {
    setState("stuck-links-clear", "empty");
    expect(clear()).toBeNull();
  });
});

describe("GET admin/conversion-all/export (conversions-export)", () => {
  const exportCall = (query: Record<string, string> = {}, role?: string) =>
    call("GET", "admin/conversion-all/export", query, undefined, role);
  const exportCsv = (query: Record<string, string> = {}) =>
    answer(exportCall(query)).body as string;

  it("refuses a viewer and an accountant, both rank viewer", () => {
    for (const role of ["viewer", "accountant"]) {
      expect(answer(exportCall({}, role))).toEqual({
        status: 403,
        body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
      });
    }
  });

  it("lets an editor (rank support) export", () => {
    expect(answer(exportCall({}, "editor")).status).toBe(200);
  });

  it("writes the BOM, the header and one line per conversion, newest first", () => {
    const csv = exportCsv();
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.endsWith("\n")).toBe(true);
    const lines = csv.slice(1, -1).split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe(ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(","));
    expect(lines[1].startsWith("600101,")).toBe(true);
  });

  it("guards a formula cell, quotes a comma and cuts money without rounding", () => {
    const lines = exportCsv().slice(1, -1).split("\n");
    const promo = lines.find((line) => line.startsWith("600105,"));
    const agoda = lines.find((line) => line.startsWith("600104,"));
    expect(promo).toContain("'=Promo shop");
    expect(promo).toContain(",350.99,17.55,14.04,pending");
    expect(agoda).toContain('"Agoda, Thailand"');
    expect(agoda?.endsWith(",approved")).toBe(true);
  });

  it("filters by status, where paid reads as approved", () => {
    expect(conversionIds(csvRows(exportCsv({ status: "approved" })))).toEqual([
      "600101",
      "600104",
    ]);
    expect(conversionIds(csvRows(exportCsv({ status: "paid" })))).toEqual([
      "600101",
      "600104",
    ]);
  });

  it("searches one key", () => {
    expect(
      conversionIds(
        csvRows(exportCsv({ key: "conversion_id", search: "600103" })),
      ),
    ).toEqual(["600103"]);
    expect(
      conversionIds(
        csvRows(exportCsv({ key: "aff_sub1", search: "0000000000001" })),
      ),
    ).toEqual(["600101", "600104"]);
  });

  it("refuses an unknown search key with 400", () => {
    expect(answer(exportCall({ key: "bad", search: "x" }))).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        message:
          "search key must be one of aff_sub1, conversion_id, adv_sub1, adv_sub2, adv_sub3, adv_sub4",
        error: "Bad Request",
      },
    });
  });

  it("filters by market", () => {
    expect(conversionIds(csvRows(exportCsv({ market: "VN" })))).toEqual([
      "600103",
    ]);
  });

  it("answers the header only when nothing matches", () => {
    setState("conversions-export", "empty");
    expect(exportCsv()).toBe(
      `\uFEFF${ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(",")}\n`,
    );
  });

  it("answers the drawn error", () => {
    setState("conversions-export", "error");
    expect(answer(exportCall())).toEqual({ status: 500, body: INTERNAL });
  });

  it("refuses with the API words", () => {
    setState("conversions-export", "refused");
    expect(answer(exportCall())).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });
});

describe("GET admin/missing-orders (missing-orders)", () => {
  const list = (query: Record<string, string> = {}) =>
    bodyOf<{
      data: { id: string; trackedConversions: unknown[] }[];
      meta: Record<string, number>;
    }>(call("GET", "admin/missing-orders", query));
  const claimIds = (query: Record<string, string> = {}) =>
    list(query).data.map((claim) => claim.id);

  it("lists the seven claims, newest filed first", () => {
    const page = list();
    expect(page.data).toHaveLength(7);
    expect(page.data[0].id).toBe("mo_new");
  });

  it("carries trackedConversions on every row", () => {
    for (const claim of list().data) {
      expect(Array.isArray(claim.trackedConversions)).toBe(true);
    }
    expect(
      list({ search: "LZ-88812" }).data[0].trackedConversions,
    ).toHaveLength(1);
  });

  it("filters by stage", () => {
    expect(claimIds({ stage: "to_send" })).toEqual(["mo_new", "mo_tracking"]);
    expect(claimIds({ stage: "submitted" })).toEqual([
      "mo_submitted",
      "mo_no_answer",
    ]);
    expect(claimIds({ stage: "approved" })).toEqual(["mo_approved"]);
    expect(claimIds({ stage: "paid" })).toEqual(["mo_paid"]);
    expect(claimIds({ stage: "rejected" })).toEqual(["mo_rejected"]);
    expect(claimIds({ stage: "no_answer" })).toEqual(["mo_no_answer"]);
  });

  it("filters by a status list", () => {
    expect(claimIds({ status: "pending,under_review" })).toHaveLength(4);
  });

  it("answers an empty page when the stage and status are disjoint", () => {
    expect(list({ stage: "paid", status: "pending" }).data).toEqual([]);
  });

  it("searches the order ID, a member's email and the partner", () => {
    expect(claimIds({ search: "LZ-88812" })).toEqual(["mo_tracking"]);
    expect(claimIds({ search: "nok@" })).toEqual(["mo_approved", "mo_paid"]);
    expect(claimIds({ partner: "optimise" })).toEqual(["mo_paid"]);
  });

  it("pages like the API and cuts limit to 1..100", () => {
    const page2 = list({ limit: "2", page: "2" });
    expect(page2.data.map((claim) => claim.id)).toEqual([
      "mo_submitted",
      "mo_approved",
    ]);
    expect(page2.meta).toEqual({ total: 7, page: 2, limit: 2, totalPages: 4 });
    expect(list({ limit: "500" }).meta.limit).toBe(100);
  });

  it("refuses a status word outside the four statuses with 400", () => {
    expect(
      answer(call("GET", "admin/missing-orders", { status: "paid" })),
    ).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        message: [
          "status must be pending, under_review, approved or rejected, or a comma list of them",
        ],
        error: "Bad Request",
      },
    });
  });

  it("refuses an unknown stage with 400", () => {
    expect(
      answer(call("GET", "admin/missing-orders", { stage: "late" })),
    ).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        message: [
          "stage must be one of the following values: to_send, submitted, approved, paid, rejected, no_answer",
        ],
        error: "Bad Request",
      },
    });
  });

  it("answers an empty page", () => {
    setState("missing-orders", "empty");
    expect(list().data).toEqual([]);
    expect(list().meta).toMatchObject({ total: 0, totalPages: 0 });
  });

  it("answers the drawn error", () => {
    setState("missing-orders", "error");
    expect(answer(call("GET", "admin/missing-orders"))).toEqual({
      status: 500,
      body: INTERNAL,
    });
  });

  it("refuses with the API words", () => {
    setState("missing-orders", "refused");
    expect(answer(call("GET", "admin/missing-orders"))).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });
});

describe("GET admin/missing-orders/stats (missing-order-stats)", () => {
  const stats = () =>
    bodyOf<Record<string, unknown>>(call("GET", "admin/missing-orders/stats"));

  it("counts the seven claims by status and by stage", () => {
    const body = stats();
    expect(body.byStatus).toEqual({
      pending: 2,
      under_review: 2,
      approved: 2,
      rejected: 1,
    });
    expect(body).toMatchObject({
      totalOpen: 4,
      pendingReview: 4,
      approvedWeek: 2,
      rejectedWeek: 1,
      avgResolutionHours: 488,
      stageCountCapped: false,
    });
    expect(body.byStage).toEqual({
      toSend: 2,
      submitted: 2,
      approved: 1,
      paid: 1,
      rejected: 1,
      noAnswer: 1,
    });
  });

  it("names the oldest pending claim by its filing day", () => {
    const tracking = bodyOf<{ submittedDate: string }>(
      call("GET", "admin/missing-orders/mo_tracking"),
    );
    expect(stats().oldestPendingAt).toBe(tracking.submittedDate);
  });

  it("answers zeros and nulls when empty", () => {
    setState("missing-order-stats", "empty");
    expect(stats()).toEqual({
      byStatus: {},
      totalOpen: 0,
      pendingReview: 0,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: null,
      oldestPendingAt: null,
      byStage: {
        toSend: 0,
        submitted: 0,
        approved: 0,
        paid: 0,
        rejected: 0,
        noAnswer: 0,
      },
      stageCountCapped: false,
    });
  });

  it("answers the drawn error", () => {
    setState("missing-order-stats", "error");
    expect(answer(call("GET", "admin/missing-orders/stats"))).toEqual({
      status: 500,
      body: INTERNAL,
    });
  });

  it("refuses with the API words", () => {
    setState("missing-order-stats", "refused");
    expect(answer(call("GET", "admin/missing-orders/stats"))).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });
});

describe("GET admin/missing-orders/:id (missing-order)", () => {
  const claim = (id: string) => call("GET", `admin/missing-orders/${id}`);

  it("answers the claim with its partner settlement", () => {
    const body = bodyOf<{ partnerSettlement: { partnerPaid: boolean } }>(
      claim("mo_paid"),
    );
    expect(body.partnerSettlement.partnerPaid).toBe(true);
  });

  it("answers 404 for an unknown claim", () => {
    expect(answer(claim("nope"))).toEqual({
      status: 404,
      body: {
        statusCode: 404,
        message: "Missing order nope not found",
        error: "Not Found",
      },
    });
  });

  it("answers 404 when the list is empty", () => {
    setState("missing-order", "empty");
    expect(answer(claim("mo_paid")).status).toBe(404);
  });

  it("answers the drawn error", () => {
    setState("missing-order", "error");
    expect(answer(claim("mo_paid"))).toEqual({ status: 500, body: INTERNAL });
  });

  it("refuses with the API words", () => {
    setState("missing-order", "refused");
    expect(answer(claim("mo_paid"))).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });
});

describe("PUT admin/missing-orders/:id/submit (missing-order-submit)", () => {
  const submit = (id: string) =>
    call("PUT", `admin/missing-orders/${id}/submit`, {}, {});

  it("sends a New claim to the partner and answers the write shape", () => {
    const result = answer(submit("mo_new"));
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      id: "mo_new",
      status: "under_review",
      partnerSubmittedTo: "involve",
    });
    expect(result.body).not.toHaveProperty("trackedConversions");
  });

  it("refuses a second submit: only a New claim can be submitted", () => {
    submit("mo_new");
    expect(answer(submit("mo_new"))).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message: "Only a New claim can be submitted.",
        error: "Conflict",
      },
    });
  });

  it("refuses an order the member already tracks", () => {
    expect(answer(submit("mo_tracking"))).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message:
          "This order is already tracked as conversion 600102 (pending). Do not send it to the partner again.",
        error: "Conflict",
      },
    });
  });

  it("answers 404 for an unknown claim", () => {
    expect(answer(submit("nope"))).toEqual({
      status: 404,
      body: {
        statusCode: 404,
        message: "Missing order nope not found",
        error: "Not Found",
      },
    });
  });

  it("answers the drawn error", () => {
    setState("missing-order-submit", "error");
    expect(answer(submit("mo_new"))).toEqual({ status: 500, body: INTERNAL });
  });

  it("refuses with the API words", () => {
    setState("missing-order-submit", "refused");
    expect(answer(submit("mo_new"))).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });

  it("ignores an empty state, because a write always answers", () => {
    setState("missing-order-submit", "empty");
    expect(answer(submit("mo_new")).status).toBe(200);
  });
});

describe("POST admin/missing-orders/:id/notes (missing-order-note)", () => {
  const note = (id: string, body: unknown) =>
    call("POST", `admin/missing-orders/${id}/notes`, {}, body);

  it("adds the note as the mock admin and answers the write shape", () => {
    const result = answer(note("mo_rejected", { text: "Called the member" }));
    expect(result.status).toBe(200);
    const { notes } = result.body as {
      notes: { adminName: string; note: string }[];
    };
    expect(notes[notes.length - 1]).toMatchObject({
      adminName: "mock-admin@gogocash.co",
      note: "Called the member",
    });
  });

  it("refuses a blank note", () => {
    expect(answer(note("mo_rejected", { text: "" }))).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        message: ["text must be a string"],
        error: "Bad Request",
      },
    });
  });

  it("answers the drawn error", () => {
    setState("missing-order-note", "error");
    expect(answer(note("mo_rejected", { text: "Called the member" }))).toEqual({
      status: 500,
      body: INTERNAL,
    });
  });

  it("refuses with the API words", () => {
    setState("missing-order-note", "refused");
    expect(answer(note("mo_rejected", { text: "Called the member" }))).toEqual({
      status: 403,
      body: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
  });
});

describe("routes it does not own", () => {
  it("returns null for routes it does not own", () => {
    expect(call("GET", "admin/withdraw-all")).toBeNull();
    expect(call("GET", "admin/conversion-all")).toBeNull();
    expect(call("GET", "admin/rejection-reasons")).toBeNull();
  });
});
