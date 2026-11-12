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
const INTERNAL_MESSAGE = "Internal server error";
const BOM = String.fromCharCode(0xfeff);
const EMOJI = String.fromCodePoint(0x1f600);
const MAP_PATH = "/admin/rejection-reasons/map";
const EXPORT_PATH = "/admin/conversion-all/export";
const LIST_PATH = "/admin/missing-orders";
const CLAIM_PATH = "/admin/missing-orders/665f0c0ffee00000000000c6";
const UNKNOWN_CLAIM = "665f0c0ffee00000000000ff";
const TYPE_MESSAGE =
  "type must be one of the following values: cancelled_or_returned, another_link, item_no_earn, shop_cant_find, repeat, shop_decided, other";

/**
 * The API's error envelope (`SanitisedExceptionFilter`): `statusCode`,
 * `message` (one string, a list joined with ", "), `timestamp` and `path`.
 * There is no `error` key.
 */
function apiError(
  statusCode: number,
  message: string | string[],
  path: string,
) {
  return {
    statusCode,
    message: Array.isArray(message) ? message.join(", ") : message,
    timestamp: expect.any(String),
    path,
  };
}

function internal(path: string) {
  return apiError(500, INTERNAL_MESSAGE, path);
}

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

describe("the error envelope (SanitisedExceptionFilter)", () => {
  it("answers exactly four keys on every error, and never an error key", () => {
    setState("missing-orders", "refused");
    const forbidden = answer(call("GET", "admin/missing-orders"));
    expect(forbidden.status).toBe(403);
    expect(Object.keys(forbidden.body as object).sort()).toEqual([
      "message",
      "path",
      "statusCode",
      "timestamp",
    ]);
  });

  it("redacts each query value in the path and keeps the names", () => {
    setState("conversions-export", "error");
    expect(
      answer(
        call("GET", "admin/conversion-all/export", {
          status: "approved",
          market: "VN",
        }),
      ),
    ).toEqual({
      status: 500,
      body: internal(`${EXPORT_PATH}?status=[redacted]&market=[redacted]`),
    });
  });
});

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
    expect(answer(unmapped())).toEqual({
      status: 500,
      body: internal("/admin/rejection-reasons/unmapped"),
    });
  });

  it("refuses a non-head-office reader with the HQ words", () => {
    setState("rejection-notes", "refused");
    expect(answer(unmapped())).toEqual({
      status: 403,
      body: apiError(403, HQ_ONLY, "/admin/rejection-reasons/unmapped"),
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
    expect(answer(mapped())).toEqual({
      status: 500,
      body: internal("/admin/rejection-reasons/mapped"),
    });
  });

  it("refuses a non-head-office reader with the HQ words", () => {
    setState("saved-rejection-notes", "refused");
    expect(answer(mapped())).toEqual({
      status: 403,
      body: apiError(403, HQ_ONLY, "/admin/rejection-reasons/mapped"),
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

  it("answers a blank note with the validation pipe's message", () => {
    expect(answer(save({ note: "", type: "repeat" }))).toEqual({
      status: 400,
      body: apiError(
        400,
        "note must be longer than or equal to 1 characters",
        MAP_PATH,
      ),
    });
  });

  it("answers an empty body with the pipe's messages in the DTO's decorator order", () => {
    expect(answer(save({}))).toEqual({
      status: 400,
      body: apiError(
        400,
        [
          "note must be shorter than or equal to 1000 characters",
          "note must be longer than or equal to 1 characters",
          "note must be a string",
          TYPE_MESSAGE,
          "type must be a string",
        ],
        MAP_PATH,
      ),
    });
  });

  it("answers a note over 1000 characters with the validation pipe's message", () => {
    expect(answer(save({ note: "x".repeat(1001), type: "repeat" }))).toEqual({
      status: 400,
      body: apiError(
        400,
        "note must be shorter than or equal to 1000 characters",
        MAP_PATH,
      ),
    });
  });

  it("counts a note's length in characters the way class-validator does, so 600 emoji pass", () => {
    expect(
      answer(save({ note: EMOJI.repeat(600), type: "repeat" })).status,
    ).toBe(200);
    expect(answer(save({ note: EMOJI.repeat(1001), type: "repeat" }))).toEqual({
      status: 400,
      body: apiError(
        400,
        "note must be shorter than or equal to 1000 characters",
        MAP_PATH,
      ),
    });
  });

  it("answers an unknown type with the validation pipe's list of types", () => {
    expect(answer(save({ note: "x", type: "nope" }))).toEqual({
      status: 400,
      body: apiError(400, TYPE_MESSAGE, MAP_PATH),
    });
  });

  it("answers a whitespace-only note with the route's own message", () => {
    expect(answer(save({ note: "   ", type: "repeat" }))).toEqual({
      status: 400,
      body: apiError(
        400,
        "Enter the partner note and one of the reason types.",
        MAP_PATH,
      ),
    });
  });

  it("refuses an editor, whom the API refuses on rank", () => {
    expect(answer(save({ note: "x", type: "repeat" }, "editor"))).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, MAP_PATH),
    });
  });

  it("answers a refused map write with the head-office words, as the list reads do", () => {
    setState("rejection-note-map", "refused");
    expect(answer(save({ note: "Duplicate order.", type: "repeat" }))).toEqual({
      status: 403,
      body: apiError(403, HQ_ONLY, MAP_PATH),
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
      body: internal(MAP_PATH),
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
    expect(answer(stuck())).toEqual({
      status: 500,
      body: internal("/admin/affiliate/stuck-reservations"),
    });
  });

  it("refuses a non-superadmin with the API words", () => {
    setState("stuck-links", "refused");
    expect(answer(stuck())).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, "/admin/affiliate/stuck-reservations"),
    });
  });
});

describe("POST admin/affiliate/stuck-reservations/clear (stuck-links-clear)", () => {
  const clearPath = "/admin/affiliate/stuck-reservations/clear";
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
    expect(answer(clear())).toEqual({
      status: 500,
      body: internal(clearPath),
    });
  });

  it("refuses a non-superadmin with the API words", () => {
    setState("stuck-links-clear", "refused");
    expect(answer(clear())).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, clearPath),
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
        body: apiError(403, FORBIDDEN, EXPORT_PATH),
      });
    }
  });

  it("lets an editor (rank support) export", () => {
    expect(answer(exportCall({}, "editor")).status).toBe(200);
  });

  it("writes the BOM, the header and one line per conversion, newest first", () => {
    const csv = exportCsv();
    expect(csv.startsWith(BOM)).toBe(true);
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

  it("refuses an unknown search key with the list's words, only with a search term", () => {
    expect(answer(exportCall({ key: "bad", search: "x" }))).toEqual({
      status: 400,
      body: apiError(
        400,
        "The search key you provided is not valid.",
        `${EXPORT_PATH}?key=[redacted]&search=[redacted]`,
      ),
    });
    expect(answer(exportCall({ key: "bad" })).status).toBe(200);
  });

  it("reads one ISO-2 market, as the API's parseIso2 does", () => {
    expect(conversionIds(csvRows(exportCsv({ market: "VN" })))).toEqual([
      "600103",
    ]);
    expect(conversionIds(csvRows(exportCsv({ market: "vn" })))).toEqual([
      "600103",
    ]);
  });

  it("drops the market filter for a comma list, which parseIso2 cannot read", () => {
    expect(conversionIds(csvRows(exportCsv({ market: "VN,XX" })))).toEqual([
      "600101",
      "600102",
      "600103",
      "600104",
      "600105",
    ]);
  });

  it("answers the header only when nothing matches", () => {
    setState("conversions-export", "empty");
    expect(exportCsv()).toBe(
      `${BOM}${ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(",")}\n`,
    );
  });

  it("answers the drawn error", () => {
    setState("conversions-export", "error");
    expect(answer(exportCall())).toEqual({
      status: 500,
      body: internal(EXPORT_PATH),
    });
  });

  it("refuses with the API words", () => {
    setState("conversions-export", "refused");
    expect(answer(exportCall())).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, EXPORT_PATH),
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
  const listError = (query: Record<string, string>) =>
    answer(call("GET", "admin/missing-orders", query));
  const pathWith = (...names: string[]) =>
    `${LIST_PATH}?${names.map((name) => `${name}=[redacted]`).join("&")}`;

  it("lists the seven claims, newest filed first", () => {
    const page = list();
    expect(page.data).toHaveLength(7);
    expect(page.data[0].id).toBe("665f0c0ffee00000000000c1");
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
    expect(claimIds({ stage: "to_send" })).toEqual([
      "665f0c0ffee00000000000c1",
      "665f0c0ffee00000000000c2",
    ]);
    expect(claimIds({ stage: "submitted" })).toEqual([
      "665f0c0ffee00000000000c3",
      "665f0c0ffee00000000000c4",
    ]);
    expect(claimIds({ stage: "approved" })).toEqual([
      "665f0c0ffee00000000000c5",
    ]);
    expect(claimIds({ stage: "paid" })).toEqual(["665f0c0ffee00000000000c6"]);
    expect(claimIds({ stage: "rejected" })).toEqual([
      "665f0c0ffee00000000000c7",
    ]);
    expect(claimIds({ stage: "no_answer" })).toEqual([
      "665f0c0ffee00000000000c4",
    ]);
  });

  it("filters by a status list", () => {
    expect(claimIds({ status: "pending,under_review" })).toHaveLength(4);
  });

  it("answers an empty page when the stage and status are disjoint", () => {
    expect(list({ stage: "paid", status: "pending" }).data).toEqual([]);
  });

  it("searches the order ID, a member's email and the partner", () => {
    expect(claimIds({ search: "LZ-88812" })).toEqual([
      "665f0c0ffee00000000000c2",
    ]);
    expect(claimIds({ search: "nok@" })).toEqual([
      "665f0c0ffee00000000000c5",
      "665f0c0ffee00000000000c6",
    ]);
    expect(claimIds({ partner: "optimise" })).toEqual([
      "665f0c0ffee00000000000c6",
    ]);
  });

  it("pages like the API and cuts limit to 1..100", () => {
    const page2 = list({ limit: "2", page: "2" });
    expect(page2.data.map((claim) => claim.id)).toEqual([
      "665f0c0ffee00000000000c3",
      "665f0c0ffee00000000000c5",
    ]);
    expect(page2.meta).toEqual({ total: 7, page: 2, limit: 2, totalPages: 4 });
    expect(list({ limit: "500" }).meta.limit).toBe(100);
  });

  it("reads a limit of 0 as the default page size, as the API does", () => {
    expect(list({ limit: "0" }).meta.limit).toBe(20);
  });

  it("refuses a status word outside the four statuses with 400", () => {
    expect(listError({ status: "paid" })).toEqual({
      status: 400,
      body: apiError(
        400,
        "status must be pending, under_review, approved or rejected, or a comma list of them",
        pathWith("status"),
      ),
    });
  });

  it("refuses an unknown stage with 400", () => {
    expect(listError({ stage: "late" })).toEqual({
      status: 400,
      body: apiError(
        400,
        "stage must be one of the following values: to_send, submitted, approved, paid, rejected, no_answer",
        pathWith("stage"),
      ),
    });
  });

  it("refuses a search longer than 120 characters with the validation pipe's words", () => {
    expect(listError({ search: "x".repeat(121) })).toEqual({
      status: 400,
      body: apiError(
        400,
        "search must be shorter than or equal to 120 characters",
        pathWith("search"),
      ),
    });
  });

  it("counts the search in characters at the pipe and in UTF-16 units at the service, so 60 emoji pass, 61 to 120 get the service's words and 121 the pipe's", () => {
    const serviceRefusal = {
      status: 400,
      body: apiError(
        400,
        "The search you provided is not valid.",
        pathWith("search"),
      ),
    };
    expect(list({ search: EMOJI.repeat(60) }).data).toEqual([]);
    expect(listError({ search: EMOJI.repeat(61) })).toEqual(serviceRefusal);
    expect(listError({ search: EMOJI.repeat(120) })).toEqual(serviceRefusal);
    expect(listError({ search: EMOJI.repeat(121) })).toEqual({
      status: 400,
      body: apiError(
        400,
        "search must be shorter than or equal to 120 characters",
        pathWith("search"),
      ),
    });
  });

  it("measures the service's search length after trimming, as the API does", () => {
    expect(list({ search: ` ${EMOJI.repeat(60)} ` }).data).toEqual([]);
  });

  it("answers an empty page when the status and the stage share no status, before it reads the search or the dates", () => {
    const emptyPage = (page: number, limit: number) => ({
      data: [],
      meta: { total: 0, page, limit, totalPages: 0 },
    });
    expect(list({ status: "pending", stage: "paid" })).toEqual(
      emptyPage(1, 20),
    );
    expect(
      list({ status: "pending", stage: "paid", page: "3", limit: "5" }),
    ).toEqual(emptyPage(3, 5));
    expect(
      list({ status: "pending", stage: "paid", search: EMOJI.repeat(61) }),
    ).toEqual(emptyPage(1, 20));
    expect(
      list({ status: "pending", stage: "paid", from: "2026-W44" }),
    ).toEqual(emptyPage(1, 20));
  });

  it("still answers the pipe's words and a bad offerId before the status and stage overlap", () => {
    expect(
      listError({ status: "pending", stage: "paid", from: "garbage" }),
    ).toEqual({
      status: 400,
      body: apiError(
        400,
        "from must be a valid ISO 8601 date string",
        pathWith("status", "stage", "from"),
      ),
    });
    expect(
      listError({ offerId: "nope", status: "pending", stage: "paid" }),
    ).toEqual({
      status: 400,
      body: apiError(
        400,
        "The offerId you provided is not valid.",
        pathWith("offerId", "status", "stage"),
      ),
    });
  });

  it("frames each stage with the status the API stores for it (STAGE_STORED_STATUS)", () => {
    const framedBy = {
      to_send: "pending",
      submitted: "under_review",
      approved: "approved",
      paid: "approved",
      rejected: "rejected",
      no_answer: "under_review",
    } as const;
    for (const [stage, framed] of Object.entries(framedBy)) {
      for (const status of [
        "pending",
        "under_review",
        "approved",
        "rejected",
      ]) {
        // The pipe passes this date and the service refuses it, so a 400
        // means the request got past the overlap check.
        const result = answer(
          call("GET", "admin/missing-orders", {
            status,
            stage,
            from: "2026-W44",
          }),
        );
        expect(result.status, `status=${status}&stage=${stage}`).toBe(
          status === framed ? 400 : 200,
        );
      }
    }
  });

  it("keeps a stage's claims when the status list includes the stage's status", () => {
    const toSend = claimIds({ stage: "to_send" });
    expect(toSend.length).toBeGreaterThan(0);
    expect(claimIds({ status: "approved,pending", stage: "to_send" })).toEqual(
      toSend,
    );
  });

  it("answers the pipe's number-string messages for page and limit, in declaration order", () => {
    expect(listError({ page: "x", limit: "" })).toEqual({
      status: 400,
      body: apiError(
        400,
        ["page must be a number string", "limit must be a number string"],
        pathWith("page", "limit"),
      ),
    });
    expect(listError({ limit: "" })).toEqual({
      status: 400,
      body: apiError(400, "limit must be a number string", pathWith("limit")),
    });
  });

  it("joins every failing DTO check in declaration order, as the pipe does", () => {
    expect(
      listError({
        status: "paid",
        search: "x".repeat(121),
        stage: "late",
      }),
    ).toEqual({
      status: 400,
      body: apiError(
        400,
        [
          "status must be pending, under_review, approved or rejected, or a comma list of them",
          "search must be shorter than or equal to 120 characters",
          "stage must be one of the following values: to_send, submitted, approved, paid, rejected, no_answer",
        ],
        pathWith("status", "search", "stage"),
      ),
    });
  });

  it("compares a from or to bound as a full timestamp, and a date-only to as the whole day", () => {
    const submitted = bodyOf<{ submittedDate: string }>(
      call("GET", "admin/missing-orders/665f0c0ffee00000000000c3"),
    ).submittedDate;
    const aSecondLater = new Date(Date.parse(submitted) + 1000).toISOString();
    expect(claimIds({ from: aSecondLater })).toEqual([
      "665f0c0ffee00000000000c1",
      "665f0c0ffee00000000000c2",
    ]);
    expect(claimIds({ from: submitted })).toEqual([
      "665f0c0ffee00000000000c1",
      "665f0c0ffee00000000000c2",
      "665f0c0ffee00000000000c3",
    ]);
    expect(claimIds({ to: submitted.slice(0, 10) })).toEqual([
      "665f0c0ffee00000000000c3",
      "665f0c0ffee00000000000c5",
      "665f0c0ffee00000000000c7",
      "665f0c0ffee00000000000c6",
      "665f0c0ffee00000000000c4",
    ]);
  });

  it("accepts the date forms the pipe's ISO 8601 check accepts, as the API does", () => {
    expect(list({ from: "2000" }).data).toHaveLength(7);
    expect(list({ from: "2000-01" }).data).toHaveLength(7);
    expect(list({ from: "2000-01-01 00:00" }).data).toHaveLength(7);
    expect(list({ from: "2000-01-01T00:00:00z" }).data).toHaveLength(7);
    expect(list({ to: "2000" }).data).toEqual([]);
  });

  it("answers the service's date words when the pipe passes a date that does not read", () => {
    expect(listError({ from: "2026-W44" })).toEqual({
      status: 400,
      body: apiError(400, "The from date is not valid.", pathWith("from")),
    });
    expect(listError({ to: "20261028" })).toEqual({
      status: 400,
      body: apiError(400, "The to date is not valid.", pathWith("to")),
    });
    expect(listError({ from: "2026-W44", to: "20261028" })).toEqual({
      status: 400,
      body: apiError(
        400,
        "The from date is not valid.",
        pathWith("from", "to"),
      ),
    });
  });

  it("refuses a from or to that is not an ISO 8601 date, with the validation pipe's words", () => {
    expect(listError({ from: "garbage" })).toEqual({
      status: 400,
      body: apiError(
        400,
        "from must be a valid ISO 8601 date string",
        pathWith("from"),
      ),
    });
    expect(listError({ to: "2026-13-45" })).toEqual({
      status: 400,
      body: apiError(
        400,
        "to must be a valid ISO 8601 date string",
        pathWith("to"),
      ),
    });
  });

  it("refuses an offerId that is not an ObjectId, with the API's words", () => {
    expect(listError({ offerId: "nope" })).toEqual({
      status: 400,
      body: apiError(
        400,
        "The offerId you provided is not valid.",
        pathWith("offerId"),
      ),
    });
  });

  it("answers a member's claims for the mock member id, so member pages show them", () => {
    expect(claimIds({ userId: "u1" })).toEqual([
      "665f0c0ffee00000000000c1",
      "665f0c0ffee00000000000c2",
      "665f0c0ffee00000000000c3",
      "665f0c0ffee00000000000c7",
      "665f0c0ffee00000000000c4",
    ]);
    expect(claimIds({ userId: "u2" })).toEqual([
      "665f0c0ffee00000000000c5",
      "665f0c0ffee00000000000c6",
    ]);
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
      body: internal(LIST_PATH),
    });
  });

  it("refuses with the API words", () => {
    setState("missing-orders", "refused");
    expect(answer(call("GET", "admin/missing-orders"))).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, LIST_PATH),
    });
  });
});

describe("GET admin/missing-orders/stats (missing-order-stats)", () => {
  const statsPath = "/admin/missing-orders/stats";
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
      call("GET", "admin/missing-orders/665f0c0ffee00000000000c2"),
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
      body: internal(statsPath),
    });
  });

  it("refuses with the API words", () => {
    setState("missing-order-stats", "refused");
    expect(answer(call("GET", "admin/missing-orders/stats"))).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, statsPath),
    });
  });
});

describe("GET admin/missing-orders/:id (missing-order)", () => {
  const claim = (id: string) => call("GET", `admin/missing-orders/${id}`);

  it("answers the claim with its partner settlement", () => {
    const body = bodyOf<{ partnerSettlement: { partnerPaid: boolean } }>(
      claim("665f0c0ffee00000000000c6"),
    );
    expect(body.partnerSettlement.partnerPaid).toBe(true);
  });

  it("answers 400 for an id that is not an ObjectId, as the API does", () => {
    expect(answer(claim("nope"))).toEqual({
      status: 400,
      body: apiError(
        400,
        "The missing order id you provided is not valid.",
        "/admin/missing-orders/nope",
      ),
    });
  });

  it("answers 404 for an unknown ObjectId", () => {
    expect(answer(claim(UNKNOWN_CLAIM))).toEqual({
      status: 404,
      body: apiError(
        404,
        `Missing order ${UNKNOWN_CLAIM} not found`,
        `/admin/missing-orders/${UNKNOWN_CLAIM}`,
      ),
    });
  });

  it("answers 404 when the list is empty", () => {
    setState("missing-order", "empty");
    expect(answer(claim("665f0c0ffee00000000000c6")).status).toBe(404);
  });

  it("answers the drawn error", () => {
    setState("missing-order", "error");
    expect(answer(claim("665f0c0ffee00000000000c6"))).toEqual({
      status: 500,
      body: internal(CLAIM_PATH),
    });
  });

  it("refuses with the API words", () => {
    setState("missing-order", "refused");
    expect(answer(claim("665f0c0ffee00000000000c6"))).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, CLAIM_PATH),
    });
  });
});

describe("PUT admin/missing-orders/:id/submit (missing-order-submit)", () => {
  const submit = (id: string) =>
    call("PUT", `admin/missing-orders/${id}/submit`, {}, {});
  const submitPath = (id: string) => `/admin/missing-orders/${id}/submit`;

  it("sends a New claim to the partner and answers the write shape", () => {
    const result = answer(submit("665f0c0ffee00000000000c1"));
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      id: "665f0c0ffee00000000000c1",
      status: "under_review",
      partnerSubmittedTo: "involve",
    });
    expect(result.body).not.toHaveProperty("trackedConversions");
  });

  it("refuses a second submit: only a New claim can be submitted", () => {
    submit("665f0c0ffee00000000000c1");
    expect(answer(submit("665f0c0ffee00000000000c1"))).toEqual({
      status: 409,
      body: apiError(
        409,
        "Only a New claim can be submitted.",
        submitPath("665f0c0ffee00000000000c1"),
      ),
    });
  });

  it("refuses an order the member already tracks", () => {
    expect(answer(submit("665f0c0ffee00000000000c2"))).toEqual({
      status: 409,
      body: apiError(
        409,
        "This order is already tracked as conversion 600102 (pending). Do not send it to the partner again.",
        submitPath("665f0c0ffee00000000000c2"),
      ),
    });
  });

  it("answers 400 for an id that is not an ObjectId, as the API does", () => {
    expect(answer(submit("nope"))).toEqual({
      status: 400,
      body: apiError(
        400,
        "The missing order id you provided is not valid.",
        "/admin/missing-orders/nope/submit",
      ),
    });
  });

  it("answers 404 for an unknown ObjectId", () => {
    expect(answer(submit(UNKNOWN_CLAIM))).toEqual({
      status: 404,
      body: apiError(
        404,
        `Missing order ${UNKNOWN_CLAIM} not found`,
        submitPath(UNKNOWN_CLAIM),
      ),
    });
  });

  it("answers the drawn error", () => {
    setState("missing-order-submit", "error");
    expect(answer(submit("665f0c0ffee00000000000c1"))).toEqual({
      status: 500,
      body: internal(submitPath("665f0c0ffee00000000000c1")),
    });
  });

  it("refuses with the API words", () => {
    setState("missing-order-submit", "refused");
    expect(answer(submit("665f0c0ffee00000000000c1"))).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, submitPath("665f0c0ffee00000000000c1")),
    });
  });

  it("ignores an empty state, because a write always answers", () => {
    setState("missing-order-submit", "empty");
    expect(answer(submit("665f0c0ffee00000000000c1")).status).toBe(200);
  });
});

describe("POST admin/missing-orders/:id/notes (missing-order-note)", () => {
  const notesId = "665f0c0ffee00000000000c7";
  const notesPath = `/admin/missing-orders/${notesId}/notes`;
  const note = (id: string, body: unknown) =>
    call("POST", `admin/missing-orders/${id}/notes`, {}, body);

  it("adds the note as the mock admin and answers the write shape", () => {
    const result = answer(note(notesId, { text: "Called the member" }));
    expect(result.status).toBe(200);
    const { notes } = result.body as {
      notes: { adminName: string; note: string }[];
    };
    expect(notes[notes.length - 1]).toMatchObject({
      adminName: "mock-admin@gogocash.co",
      note: "Called the member",
    });
  });

  it("accepts an empty note, as the API's AddNoteDto does", () => {
    const result = answer(note(notesId, { text: "" }));
    expect(result.status).toBe(200);
    const { notes } = result.body as { notes: { note: string }[] };
    expect(notes[notes.length - 1].note).toBe("");
  });

  it("refuses a note that is not a string", () => {
    expect(answer(note(notesId, { text: 5 }))).toEqual({
      status: 400,
      body: apiError(400, "text must be a string", notesPath),
    });
  });

  it("answers the drawn error", () => {
    setState("missing-order-note", "error");
    expect(answer(note(notesId, { text: "Called the member" }))).toEqual({
      status: 500,
      body: internal(notesPath),
    });
  });

  it("refuses with the API words", () => {
    setState("missing-order-note", "refused");
    expect(answer(note(notesId, { text: "Called the member" }))).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, notesPath),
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
