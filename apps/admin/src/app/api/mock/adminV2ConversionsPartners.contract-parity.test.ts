import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_V2_CONVERSION_EXPORT_COLUMNS } from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2ConversionsPartnersForTest } from "@/lib/mockAdminV2ConversionsPartners";

/**
 * #4376: the Phase 2 mock answers the contract in
 * `packages/contracts/src/admin-v2-conversions-partners.ts` in its exact shape,
 * so the Conversions and Partners pages read the fields the API will send. The
 * declared types are parsed from source, as the member activity check does
 * (#3477); the sanity checks make a rename fail here instead of silently
 * matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const CONTRACT_PATH = "packages/contracts/src/admin-v2-conversions-partners.ts";
const MISSING_ORDER_PATH = "packages/contracts/src/missing-order.ts";

function readSource(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

const contract = readSource(CONTRACT_PATH);
const missingOrder = readSource(MISSING_ORDER_PATH);

type Fields = { required: string[]; optional: string[] };

function fields(source: string, name: string, allRequired = false): Fields {
  const block = source.match(
    new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  expect(block, `${name} not found in the contract`).toBeTruthy();
  const required: string[] = [];
  const optional: string[] = [];
  for (const m of block![1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm)) {
    (m[2] && !allRequired ? optional : required).push(m[1]);
  }
  return { required: required.sort(), optional: optional.sort() };
}

function expectShape(value: unknown, shape: Fields, label: string) {
  expect(
    typeof value === "object" && value !== null && !Array.isArray(value),
    label,
  ).toBe(true);
  const keys = Object.keys(value as object);
  for (const key of shape.required) {
    expect(keys, `${label} lacks ${key}`).toContain(key);
  }
  for (const key of keys) {
    expect(
      [...shape.required, ...shape.optional],
      `${label} has extra ${key}`,
    ).toContain(key);
  }
}

/** Splits one CSV line, keeping commas inside quoted cells. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else {
      cell += ch;
    }
  }
  cells.push(cell);
  return cells;
}

function call(method: string, path: string, body?: unknown, query = {}) {
  return handleMockApiRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role: "super_admin",
  });
}

// Every route this module owns or switches, with a body where it takes one.
const ROUTES: [string, string, unknown?][] = [
  ["GET", "admin/rejection-reasons/unmapped"],
  ["GET", "admin/rejection-reasons/mapped"],
  [
    "POST",
    "admin/rejection-reasons/map",
    { note: "Duplicate order.", type: "repeat" },
  ],
  ["GET", "admin/conversion-all/export"],
  ["GET", "admin/missing-orders"],
  ["GET", "admin/missing-orders/stats"],
  ["GET", "admin/missing-orders/665f0c0ffee00000000000c1"],
  ["PUT", "admin/missing-orders/665f0c0ffee00000000000c1/submit", {}],
  [
    "POST",
    "admin/missing-orders/665f0c0ffee00000000000c7/notes",
    { text: "Called" },
  ],
  ["GET", "admin/affiliate/stuck-reservations"],
  [
    "POST",
    "admin/affiliate/stuck-reservations/clear",
    { reservation_ids: ["rsv_missing"] },
  ],
];

beforeEach(() => __resetMockAdminV2ConversionsPartnersForTest());
afterEach(() => vi.unstubAllEnvs());

describe("Admin v2 Conversions and Partners mock matches the contract (#4376)", () => {
  it("parses the contract's field lists", () => {
    expect(fields(contract, "AdminV2SavedRejectionNote").required).toContain(
      "mapped_by_label",
    );
    const claim = fields(missingOrder, "MissingOrderClaim", true);
    expect(claim.required).toContain("trackedConversions");
    expect(claim.required).toContain("partnerSettlement");
  });

  it("unmapped notes: the response and every item have the contract's fields", async () => {
    const { status, body } = await call(
      "GET",
      "admin/rejection-reasons/unmapped",
    );
    expect(status).toBe(200);
    expectShape(
      body,
      fields(contract, "AdminV2UnmappedRejectionNotesResponse"),
      "unmapped body",
    );
    const items = (body as { items: unknown[] }).items;
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expectShape(
        item,
        fields(contract, "AdminV2UnmappedRejectionNote"),
        "unmapped item",
      );
    }
  });

  it("saved notes: the response and every item have the contract's fields", async () => {
    const { status, body } = await call(
      "GET",
      "admin/rejection-reasons/mapped",
    );
    expect(status).toBe(200);
    expectShape(
      body,
      fields(contract, "AdminV2SavedRejectionNotesResponse"),
      "saved body",
    );
    const items = (body as { items: unknown[] }).items;
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expectShape(
        item,
        fields(contract, "AdminV2SavedRejectionNote"),
        "saved item",
      );
    }
  });

  it("map answers the write shape", async () => {
    const { status, body } = await call("POST", "admin/rejection-reasons/map", {
      note: "Duplicate order.",
      type: "repeat",
    });
    expect(status).toBe(200);
    expectShape(
      body,
      fields(contract, "AdminV2MapRejectionNoteResponse"),
      "map body",
    );
  });

  it("stuck links: today's handlers are checked against the contract's keys", async () => {
    const list = await call("GET", "admin/affiliate/stuck-reservations");
    expectShape(
      list.body,
      fields(contract, "AdminV2StuckReservationsResponse"),
      "stuck body",
    );
    const rows = (list.body as { rows: unknown[] }).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expectShape(
        row,
        fields(contract, "AdminV2StuckReservationRow"),
        "stuck row",
      );
    }

    const cleared = await call(
      "POST",
      "admin/affiliate/stuck-reservations/clear",
      { reservation_ids: ["rsv_missing"] },
    );
    expect(cleared.status).toBe(200);
    expectShape(
      cleared.body,
      fields(contract, "AdminV2ClearStuckReservationsResponse"),
      "clear body",
    );
    const refused = (cleared.body as { refused: unknown[] }).refused;
    expect(refused.length).toBeGreaterThan(0);
    for (const row of refused) {
      expectShape(
        row,
        fields(contract, "AdminV2StuckClearRefusalRow"),
        "refused row",
      );
    }
  });

  it("export: the header is the contract's 16 columns in order, and every row has one cell per column", async () => {
    const { status, body } = await call("GET", "admin/conversion-all/export");
    expect(status).toBe(200);
    expect(typeof body).toBe("string");
    const [header, ...rows] = (body as string)
      .replace(/^\uFEFF/, "")
      .split("\n")
      .filter(Boolean);
    // Pinned as a literal, not read from the constant: a reordered contract
    // (a swapped money column, say) must fail here, because the mock builds its
    // rows from the same constant and so would agree with a reordered header.
    expect(header).toBe(
      "conversion_id,converted_at,shop,offer_id,merchant_id,market,member_user_id,order_id_1,order_id_2,order_id_3,order_id_4,currency,sale_amount,commission,member_cashback,status",
    );
    expect(header).toBe(ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(","));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(splitCsvLine(row), row).toHaveLength(
        ADMIN_V2_CONVERSION_EXPORT_COLUMNS.length,
      );
    }
    // Money by column name: 600101 is a 1290.50 sale, 64.52 commission, 51.61 cashback.
    const names = header.split(",");
    const row = rows.find((line) => line.startsWith("600101,"));
    expect(row).toBeDefined();
    const cells = splitCsvLine(row!);
    expect(cells[names.indexOf("sale_amount")]).toBe("1290.50");
    expect(cells[names.indexOf("commission")]).toBe("64.52");
    expect(cells[names.indexOf("member_cashback")]).toBe("51.61");
  });

  it("missing orders: list rows, stats and detail carry every claim key", async () => {
    const claim = fields(missingOrder, "MissingOrderClaim", true);

    const list = await call("GET", "admin/missing-orders");
    expectShape(
      list.body,
      fields(contract, "AdminV2MissingOrderListResponse"),
      "list body",
    );
    const { data, meta } = list.body as { data: unknown[]; meta: unknown };
    expectShape(
      meta,
      fields(contract, "AdminV2MissingOrderListMeta"),
      "list meta",
    );
    expect(data.length).toBeGreaterThan(0);
    for (const row of data) {
      expectShape(row, claim, "list row");
    }

    const stats = await call("GET", "admin/missing-orders/stats");
    expectShape(
      stats.body,
      fields(contract, "AdminV2MissingOrderStats"),
      "stats body",
    );
    expectShape(
      (stats.body as { byStage: unknown }).byStage,
      fields(contract, "AdminV2MissingOrderStageCounts"),
      "byStage",
    );

    const detail = await call(
      "GET",
      "admin/missing-orders/665f0c0ffee00000000000c2",
    );
    expectShape(detail.body, claim, "detail");

    const submitted = await call(
      "PUT",
      "admin/missing-orders/665f0c0ffee00000000000c1/submit",
      {},
    );
    expect(submitted.body).not.toHaveProperty("trackedConversions");
    expectShape(
      submitted.body,
      {
        required: claim.required.filter((key) => key !== "trackedConversions"),
        optional: [],
      },
      "submit answer",
    );
  });

  it("every one of the 11 routes refuses in the API's envelope: four keys, message as text", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const [method, path, body] of ROUTES) {
      const result = await call(method, path, body);
      expect(result.status, `${method} ${path}`).toBe(403);
      const envelope = result.body as Record<string, unknown>;
      expect(Object.keys(envelope).sort(), `${method} ${path}`).toEqual([
        "message",
        "path",
        "statusCode",
        "timestamp",
      ]);
      expect(envelope.statusCode, `${method} ${path}`).toBe(403);
      expect(typeof envelope.message, `${method} ${path}`).toBe("string");
      expect(envelope.path, `${method} ${path}`).toBe(`/${path}`);
    }
  });

  it("every one of the 11 routes answers the drawn error in the same envelope", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path, body] of ROUTES) {
      const result = await call(method, path, body);
      expect(result.status, `${method} ${path}`).toBe(500);
      expect(result.body, `${method} ${path}`).toEqual({
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
  });
});
