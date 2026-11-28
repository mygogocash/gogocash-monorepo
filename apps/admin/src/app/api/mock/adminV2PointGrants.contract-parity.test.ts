import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH,
  ADMIN_V2_POINT_GRANTS_DEFAULT_LIMIT,
  ADMIN_V2_POINT_GRANTS_EXPIRED_REASON,
  ADMIN_V2_POINT_GRANTS_FAILURE_REASONS,
  ADMIN_V2_POINT_GRANTS_FEATURE_KEY,
  ADMIN_V2_POINT_GRANTS_KEY_HEADER,
  ADMIN_V2_POINT_GRANTS_KEY_MAX_LENGTH,
  ADMIN_V2_POINT_GRANTS_KEY_MESSAGE,
  ADMIN_V2_POINT_GRANTS_KEY_PATTERN,
  ADMIN_V2_POINT_GRANTS_LEDGER_KEY_PREFIX,
  ADMIN_V2_POINT_GRANTS_MAX_LEAD_MS,
  ADMIN_V2_POINT_GRANTS_MAX_LIMIT,
  ADMIN_V2_POINT_GRANTS_MIN_LEAD_MS,
  ADMIN_V2_POINT_GRANTS_MISSED_AFTER_MS,
  ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE,
  ADMIN_V2_POINT_GRANTS_PATH,
  ADMIN_V2_POINT_GRANTS_KEY_REUSED_CODE,
  ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE,
  ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_MESSAGE,
  ADMIN_V2_POINT_GRANTS_SCHEDULE_SWITCH_ENV,
  ADMIN_V2_POINT_GRANTS_SELF_APPROVAL_CODE,
  ADMIN_V2_POINT_GRANTS_SELF_APPROVAL_MESSAGE,
  ADMIN_V2_POINT_GRANTS_STATUSES,
  ADMIN_V2_POINT_GRANTS_TERMINAL_STATUSES,
  ADMIN_V2_POINT_GRANTS_TIME_OUT_OF_RANGE_CODE,
  ADMIN_V2_POINT_GRANTS_TRANSITIONS,
  ADMIN_V2_POINT_GRANTS_WAITING_EXPIRY_MS,
  ADMIN_V2_POINT_GRANTS_WHEN_VALUES,
  ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
  adminV2PointGrantApprovePath,
  adminV2PointGrantCancelPath,
  adminV2PointGrantLedgerKey,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2MembersQuestForTest } from "@/lib/mockAdminV2MembersQuest";

/**
 * #6151 BE-13, slice S0: the contract for Give later and Give after approval
 * (`packages/contracts/src/admin-v2-point-grants.ts`) and the admin mock that
 * answers it with the switch off. Types are parsed from source, as the Phase 5
 * parity test does (#4379), so a rename fails here instead of matching nothing.
 * The API's runtime is not changed in this slice; its Give now source is read
 * only to prove the new ledger key cannot collide with Give now's keys.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);

function readSource(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

type Fields = { required: string[]; optional: string[] };

function interfaceBlock(source: string, name: string): string {
  const found = [
    ...source.matchAll(
      new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`, "g"),
    ),
  ];
  expect(found, `${name} must be declared exactly once`).toHaveLength(1);
  return found[0]![1]!;
}

function fields(source: string, name: string): Fields {
  const required: string[] = [];
  const optional: string[] = [];
  for (const m of interfaceBlock(source, name).matchAll(
    /^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm,
  )) {
    (m[2] ? optional : required).push(m[1]!);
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

const contract = () =>
  readSource("packages/contracts/src/admin-v2-point-grants.ts");
const API_GRANT = readSource("apps/api/src/point/admin-point-grant.ts");

function call(
  method: string,
  path: string,
  body?: unknown,
  query: Record<string, string> = {},
  role = "super_admin",
) {
  return handleMockApiRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
}

type Grant = {
  id: string;
  status: string;
  when: string;
  give_at: string | null;
  created_at: string;
  cancel_reason: string | null;
  cancelled_by: string | null;
};
type ListBody = {
  data: Grant[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const ASK = {
  point_name: "Loyalty top-up",
  point_amount: 500,
  user: "0810000000",
  when: "later",
  give_at: "2026-12-01T03:00:00.000Z",
};
const LIST_PATH = "point/admin-point-grants";

async function listAll(query: Record<string, string> = {}) {
  const { status, body } = await call("GET", LIST_PATH, undefined, {
    limit: "100",
    ...query,
  });
  expect(status).toBe(200);
  return body as ListBody;
}

function openGrantId(rows: Grant[]): string {
  const open = rows.find(
    (g) => g.status === "scheduled" || g.status === "waiting_approval",
  );
  expect(open, "the list fixture offers an open grant").toBeDefined();
  return open!.id;
}

beforeEach(() => {
  __resetMockAdminV2MembersQuestForTest();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Give later contract is typed in full (#6151 S0)", () => {
  it("names the five statuses and only forward moves", () => {
    expect([...ADMIN_V2_POINT_GRANTS_STATUSES]).toEqual([
      "scheduled",
      "waiting_approval",
      "given",
      "could_not_give",
      "cancelled",
    ]);
    expect(ADMIN_V2_POINT_GRANTS_TERMINAL_STATUSES).toEqual([
      "given",
      "could_not_give",
      "cancelled",
    ]);
    const open = ["given", "could_not_give", "cancelled"];
    expect(ADMIN_V2_POINT_GRANTS_TRANSITIONS).toEqual({
      scheduled: open,
      waiting_approval: open,
      given: [],
      could_not_give: [],
      cancelled: [],
    });
    expect(ADMIN_V2_POINT_GRANTS_WHEN_VALUES).toEqual(["later", "approval"]);
  });

  it("names the seven reasons a grant could not be given", () => {
    expect(ADMIN_V2_POINT_GRANTS_FAILURE_REASONS).toEqual([
      "account_closed",
      "account_disabled",
      "account_merged",
      "member_missing",
      "wallet_frozen",
      "missed_time",
      "own_account",
    ]);
    expect(ADMIN_V2_POINT_GRANTS_EXPIRED_REASON).toBe("not_approved_in_time");
  });

  it("carries the switch words and the error codes exactly", () => {
    expect(ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE).toBe(
      "POINT_GRANT_SCHEDULE_DISABLED",
    );
    expect(ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_MESSAGE).toBe(
      "Giving points later or after approval is switched off. Nothing was given.",
    );
    expect(ADMIN_V2_POINT_GRANTS_SELF_APPROVAL_CODE).toBe(
      "SELF_APPROVAL_FORBIDDEN",
    );
    expect(ADMIN_V2_POINT_GRANTS_SELF_APPROVAL_MESSAGE).toBe(
      "You asked for these points, so another admin must approve them.",
    );
    expect(ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE).toBe("POINT_GRANT_NOT_OPEN");
    expect(ADMIN_V2_POINT_GRANTS_KEY_REUSED_CODE).toBe(
      "POINT_GRANT_KEY_REUSED",
    );
    expect(ADMIN_V2_POINT_GRANTS_TIME_OUT_OF_RANGE_CODE).toBe(
      "POINT_GRANT_TIME_OUT_OF_RANGE",
    );
    expect(ADMIN_V2_POINT_GRANTS_SCHEDULE_SWITCH_ENV).toBe(
      "ADMIN_POINT_GRANT_SCHEDULE_ENABLED",
    );
    expect(ADMIN_V2_POINT_GRANTS_FEATURE_KEY).toBe("point_grant_schedule");
  });

  it("types the command-key rules", () => {
    expect(ADMIN_V2_POINT_GRANTS_KEY_HEADER).toBe("Idempotency-Key");
    expect(ADMIN_V2_POINT_GRANTS_KEY_MAX_LENGTH).toBe(128);
    expect(ADMIN_V2_POINT_GRANTS_KEY_MESSAGE).toBe(
      "The Idempotency-Key header you provided is not valid.",
    );
    expect(ADMIN_V2_POINT_GRANTS_KEY_PATTERN.test("grant.key_1:a-b")).toBe(
      true,
    );
    for (const bad of ["", "has space", "slash/key", "emoji\u{1F600}", "a\n"]) {
      expect(ADMIN_V2_POINT_GRANTS_KEY_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it("types the time windows and bounds", () => {
    expect(ADMIN_V2_POINT_GRANTS_MIN_LEAD_MS).toBe(5 * 60 * 1000);
    expect(ADMIN_V2_POINT_GRANTS_MAX_LEAD_MS).toBe(90 * 24 * 60 * 60 * 1000);
    expect(ADMIN_V2_POINT_GRANTS_MISSED_AFTER_MS).toBe(24 * 60 * 60 * 1000);
    expect(ADMIN_V2_POINT_GRANTS_WAITING_EXPIRY_MS).toBe(
      7 * 24 * 60 * 60 * 1000,
    );
    expect(ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH).toBe(200);
    expect(ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH).toBe(
      ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
    );
    expect(ADMIN_V2_POINT_GRANTS_MAX_LIMIT).toBe(100);
    expect(ADMIN_V2_POINT_GRANTS_DEFAULT_LIMIT).toBeGreaterThanOrEqual(1);
    expect(ADMIN_V2_POINT_GRANTS_DEFAULT_LIMIT).toBeLessThanOrEqual(
      ADMIN_V2_POINT_GRANTS_MAX_LIMIT,
    );
  });

  it("builds the four route paths", () => {
    expect(ADMIN_V2_POINT_GRANTS_PATH).toBe("/point/admin-point-grants");
    expect(adminV2PointGrantApprovePath("665f0c0ffee000000000a001")).toBe(
      "/point/admin-point-grants/665f0c0ffee000000000a001/approve",
    );
    expect(adminV2PointGrantCancelPath("665f0c0ffee000000000a001")).toBe(
      "/point/admin-point-grants/665f0c0ffee000000000a001/cancel",
    );
  });

  it("keys the ledger on the grant id, apart from Give now's keys", () => {
    expect(ADMIN_V2_POINT_GRANTS_LEDGER_KEY_PREFIX).toBe(
      "admin-point:grant:v1:",
    );
    expect(adminV2PointGrantLedgerKey("665f0c0ffee000000000a001")).toBe(
      "admin-point:grant:v1:665f0c0ffee000000000a001",
    );
    for (const bad of ["", "665F0C0FFEE000000000A001", "665f0c0ffee0", "zz"]) {
      expect(adminV2PointGrantLedgerKey(bad), bad).toBeNull();
    }
    expect(API_GRANT).toContain("admin-point:key:v1:");
    expect(API_GRANT).toContain("admin-point:effect:v1:");
    expect(API_GRANT).not.toContain(ADMIN_V2_POINT_GRANTS_LEDGER_KEY_PREFIX);
    for (const giveNow of ["admin-point:key:v1:", "admin-point:effect:v1:"]) {
      expect(
        ADMIN_V2_POINT_GRANTS_LEDGER_KEY_PREFIX.startsWith(giveNow),
        giveNow,
      ).toBe(false);
    }
  });

  it("lists the status array once, in the interface the mock returns", () => {
    expect(ADMIN_V2_POINT_GRANTS_STATUSES).toHaveLength(5);
    expect(fields(contract(), "AdminV2PointGrant")).toEqual({
      required: [
        "approved_at",
        "approved_by",
        "approved_by_name",
        "asked_by",
        "asked_by_name",
        "cancel_reason",
        "cancelled_at",
        "cancelled_by",
        "cancelled_by_name",
        "created_at",
        "failure_reason",
        "give_at",
        "id",
        "ledger_point_id",
        "point_name",
        "points",
        "status",
        "updated_at",
        "user_id",
        "when",
      ],
      optional: [],
    });
    expect(fields(contract(), "AdminV2PointGrantAskRequest")).toEqual({
      required: ["point_amount", "point_name", "user", "when"],
      optional: ["give_at"],
    });
    expect(fields(contract(), "AdminV2PointGrantAskResponse")).toEqual({
      required: ["duplicate", "grant"],
      optional: [],
    });
    expect(fields(contract(), "AdminV2PointGrantOutcomeResponse")).toEqual({
      required: ["grant"],
      optional: [],
    });
    expect(fields(contract(), "AdminV2PointGrantCancelRequest")).toEqual({
      required: ["reason"],
      optional: [],
    });
    expect(fields(contract(), "AdminV2PointGrantsQuery")).toEqual({
      required: [],
      optional: ["date", "limit", "page", "status"],
    });
    expect(fields(contract(), "AdminV2PointGrantsResponse")).toEqual({
      required: ["data", "meta"],
      optional: [],
    });
    expect(fields(contract(), "AdminV2PointGrantsErrorBody")).toEqual({
      required: ["message", "path", "statusCode", "timestamp"],
      optional: ["code"],
    });
  });
});

describe("the admin mock answers Give later with the switch off (#6151 S0)", () => {
  it("refuses to ask for a later or approval grant, in the contract's words", async () => {
    const before = (await listAll()).meta.total;
    for (const body of [
      ASK,
      { ...ASK, when: "approval", give_at: undefined },
    ]) {
      const { status, body: out } = await call(
        "POST",
        LIST_PATH,
        body,
        {},
        "super_admin",
      );
      expect(status).toBe(503);
      expect(out).toEqual({
        statusCode: 503,
        message: ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_MESSAGE,
        code: ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE,
        timestamp: expect.any(String),
        path: `/${LIST_PATH}`,
      });
      expectShape(
        out,
        fields(contract(), "AdminV2PointGrantsErrorBody"),
        "503 body",
      );
    }
    expect((await listAll()).meta.total).toBe(before);
  });

  it("checks the switch before it reads the body", async () => {
    for (const body of [undefined, {}, { ...ASK, when: "never" }]) {
      const { status, body: out } = await call("POST", LIST_PATH, body);
      expect(status).toBe(503);
      expect((out as { code: string }).code).toBe(
        ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE,
      );
    }
  });

  it("refuses to approve while the switch is off, writing nothing", async () => {
    const { data } = await listAll();
    const waiting = data.find((g) => g.status === "waiting_approval")!;
    const { status, body } = await call(
      "POST",
      `${LIST_PATH}/${waiting.id}/approve`,
    );
    expect(status).toBe(503);
    expect(body).toEqual({
      statusCode: 503,
      message: ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_MESSAGE,
      code: ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE,
      timestamp: expect.any(String),
      path: `/${LIST_PATH}/${waiting.id}/approve`,
    });
    const after = (await listAll()).data.find((g) => g.id === waiting.id)!;
    expect(after.status).toBe("waiting_approval");
  });

  it("lists newest first, with every status and the contract's row shape", async () => {
    const list = await listAll();
    expectShape(list, fields(contract(), "AdminV2PointGrantsResponse"), "list");
    expect(new Set(list.data.map((g) => g.status))).toEqual(
      new Set(ADMIN_V2_POINT_GRANTS_STATUSES),
    );
    for (const row of list.data) {
      expectShape(row, fields(contract(), "AdminV2PointGrant"), "row");
      expect(ADMIN_V2_POINT_GRANTS_WHEN_VALUES).toContain(row.when);
      expect(row.give_at === null, row.id).toBe(row.when === "approval");
    }
    const created = list.data.map((g) => g.created_at);
    expect(created).toEqual([...created].sort().reverse());
    expect(list.meta).toEqual({
      total: list.data.length,
      page: 1,
      limit: 100,
      totalPages: 1,
    });
  });

  it("filters by status and by Bangkok date, and pages", async () => {
    const all = (await listAll()).data;
    const given = await listAll({ status: "given" });
    expect(given.data.length).toBeGreaterThan(0);
    expect(given.data.every((g) => g.status === "given")).toBe(true);

    const pick = all[0]!;
    const bangkokDay = new Date(Date.parse(pick.created_at) + 7 * 3_600_000)
      .toISOString()
      .slice(0, 10);
    const day = await listAll({ date: bangkokDay });
    expect(day.data.map((g) => g.id)).toContain(pick.id);
    for (const g of day.data) {
      expect(
        new Date(Date.parse(g.created_at) + 7 * 3_600_000)
          .toISOString()
          .slice(0, 10),
      ).toBe(bangkokDay);
    }

    const paged = await call("GET", LIST_PATH, undefined, {
      limit: "2",
      page: "2",
    });
    const pagedBody = paged.body as ListBody;
    expect(pagedBody.data).toHaveLength(2);
    expect(pagedBody.meta).toEqual({
      total: all.length,
      page: 2,
      limit: 2,
      totalPages: Math.ceil(all.length / 2),
    });
    expect(pagedBody.data[0]!.id).toBe(all[2]!.id);
  });

  it("rejects page sizes outside 1 to 100 and unknown statuses", async () => {
    for (const query of <Record<string, string>[]>[
      { limit: "0" },
      { limit: "101" },
      { limit: "abc" },
      { status: "paused" },
    ]) {
      const { status, body } = await call("GET", LIST_PATH, undefined, query);
      expect(status, JSON.stringify(query)).toBe(400);
      expect((body as { statusCode: number }).statusCode).toBe(400);
    }
  });

  it("cancels an open grant while the switch is off, once", async () => {
    const { data } = await listAll();
    const id = openGrantId(data);
    const cancelled = await call("POST", `${LIST_PATH}/${id}/cancel`, {
      reason: "Asked twice by mistake",
    });
    expect(cancelled.status).toBe(200);
    expectShape(
      cancelled.body,
      fields(contract(), "AdminV2PointGrantOutcomeResponse"),
      "cancel",
    );
    const grant = (cancelled.body as { grant: Grant }).grant;
    expect(grant).toMatchObject({
      id,
      status: "cancelled",
      cancel_reason: "Asked twice by mistake",
    });
    expect(grant.cancelled_by).toEqual(expect.any(String));
    expectShape(
      grant,
      fields(contract(), "AdminV2PointGrant"),
      "cancelled row",
    );

    const again = await call("POST", `${LIST_PATH}/${id}/cancel`, {
      reason: "Asked twice by mistake",
    });
    expect(again.status).toBe(409);
    expect((again.body as { code: string }).code).toBe(
      ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE,
    );
    const stored = (await listAll()).data.find((g) => g.id === id)!;
    expect(stored.status).toBe("cancelled");
  });

  it("will not cancel a finished grant or one that does not exist", async () => {
    const { data } = await listAll();
    const given = data.find((g) => g.status === "given")!;
    const finished = await call("POST", `${LIST_PATH}/${given.id}/cancel`, {
      reason: "Too late",
    });
    expect(finished.status).toBe(409);
    expect((finished.body as { code: string }).code).toBe(
      ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE,
    );
    const missing = await call(
      "POST",
      `${LIST_PATH}/665f0c0ffee0000000ffffff/cancel`,
      { reason: "Nobody" },
    );
    expect(missing.status).toBe(404);
  });

  it("holds the cancel reason to 1 to 200 characters", async () => {
    const id = openGrantId((await listAll()).data);
    for (const reason of [
      undefined,
      "",
      "   ",
      "x".repeat(ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH + 1),
      42,
    ]) {
      const { status } = await call("POST", `${LIST_PATH}/${id}/cancel`, {
        reason,
      });
      expect(status, String(reason)).toBe(400);
    }
    const ok = await call("POST", `${LIST_PATH}/${id}/cancel`, {
      reason: "x".repeat(ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH),
    });
    expect(ok.status).toBe(200);
  });

  it("restores the fixture between tests", async () => {
    const { data } = await listAll();
    expect(data.map((g) => g.status).sort()).toEqual(
      [
        "scheduled",
        "waiting_approval",
        "given",
        "given",
        "could_not_give",
        "cancelled",
      ].sort(),
    );
  });

  it("keeps every route behind the Give now role floor", async () => {
    const { data } = await listAll();
    const id = openGrantId(data);
    const routes: [string, string, unknown?][] = [
      ["GET", LIST_PATH],
      ["POST", LIST_PATH, ASK],
      ["POST", `${LIST_PATH}/${id}/approve`],
      ["POST", `${LIST_PATH}/${id}/cancel`, { reason: "No" }],
    ];
    for (const role of ["admin", "editor", "viewer"]) {
      for (const [method, path, body] of routes) {
        const { status, body: out } = await call(method, path, body, {}, role);
        expect(status, `${role} ${method} ${path}`).toBe(403);
        expect(out).toEqual({
          statusCode: 403,
          message: FORBIDDEN,
          timestamp: expect.any(String),
          path: `/${path}`,
        });
      }
    }
  });

  it("answers the drawn refusal and error on every route", async () => {
    const { data } = await listAll();
    const id = openGrantId(data);
    const routes: [string, string, unknown?][] = [
      ["GET", LIST_PATH],
      ["POST", LIST_PATH, ASK],
      ["POST", `${LIST_PATH}/${id}/approve`],
      ["POST", `${LIST_PATH}/${id}/cancel`, { reason: "No" }],
    ];
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const [method, path, body] of routes) {
      const { status, body: out } = await call(method, path, body);
      expect(status, path).toBe(403);
      expect(out).toEqual({
        statusCode: 403,
        message: FORBIDDEN,
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path, body] of routes) {
      const { status, body: out } = await call(method, path, body);
      expect(status, path).toBe(500);
      expect((out as { message: string }).message).toBe(
        "Internal server error",
      );
    }
  });

  it("does not disturb Give now", async () => {
    const { status, body } = await call(
      "POST",
      "point/admin-create-point",
      { point_name: "Loyalty top-up", point_amount: 500, user: "0810000000" },
      {},
      "super_admin",
    );
    expect(status).toBe(201);
    expect(body).toMatchObject({ duplicate: false });
  });
});
