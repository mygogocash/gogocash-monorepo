import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_POINT_GRANT_AMBIGUOUS_MESSAGE,
  ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE,
  ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
  ADMIN_V2_POINT_GRANT_MAX_POINTS,
  ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
  ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MAX_LENGTH,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE,
  ADMIN_V2_SIGN_IN_METHODS,
  ADMIN_V2_SIGN_INS_MAX_LIMIT,
  ADMIN_V2_SIGN_INS_MAX_PAGE,
  adminV2MembershipTierInUseMessage,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2MembersQuestForTest } from "@/lib/mockAdminV2MembersQuest";

/**
 * #4379: the Phase 5 mock answers the contract in
 * `packages/contracts/src/admin-v2-members-quest.ts` in its exact shape, so the
 * Members and Quest pages read the fields the API will send. The declared
 * types are parsed from source, as the member activity check does (#3477); the
 * sanity checks make a rename fail here instead of silently matching nothing.
 * The API's own words and limits are read from its source the same way.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const CONTRACT_PATH = "packages/contracts/src/admin-v2-members-quest.ts";

function readSource(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

const CONTRACT = readSource(CONTRACT_PATH);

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

const API_AUTH = readSource("apps/api/src/auth/auth.controller.ts");
const API_ACTIVITY = readSource(
  "apps/api/src/admin/member-activity/member-activity.service.ts",
);
const API_ACTIVITY_DTO = readSource(
  "apps/api/src/admin/member-activity/dto/member-activity-query.dto.ts",
);
const API_CREDIT = readSource(
  "apps/api/src/admin/credit-scores/credit-scores.service.ts",
);
const API_MEMBERSHIP = readSource(
  "apps/api/src/admin/membership/membership.service.ts",
);
const API_GRANT = readSource("apps/api/src/point/admin-point-grant.ts");
/** The API joins long messages with `' +` line breaks; join them back. */
const API_POINTS = readSource("apps/api/src/point/point.service.ts").replace(
  /'\s*\+\s*'/g,
  "",
);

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

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const GRANT = {
  point_name: "Loyalty top-up",
  point_amount: 500,
  user: "0810000000",
};
const ROUTES: [string, string, unknown?][] = [
  ["GET", "admin/credit-scores/u1/history"],
  ["GET", "admin/members/u1/sign-ins"],
  ["DELETE", "admin/membership/tiers/tier_basic"],
  ["POST", "point/admin-create-point", GRANT],
];

beforeEach(() => __resetMockAdminV2MembersQuestForTest());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Admin v2 Phase 5 mock matches the contract (#4379)", () => {
  it("parses the contract's field lists", () => {
    expect(fields(CONTRACT, "AdminV2ScoreHistoryPoint").required).toEqual([
      "month",
      "recorded",
      "score",
      "tier",
    ]);
    expect(fields(CONTRACT, "AdminV2ScoreHistoryResponse").required).toEqual([
      "accountOpenedMonth",
      "from",
      "points",
      "to",
      "userId",
    ]);
    expect(fields(CONTRACT, "AdminV2MemberSignIn").required).toEqual([
      "action",
      "appVersion",
      "at",
      "authMethod",
      "ip",
      "ipTrusted",
      "platform",
    ]);
    expect(fields(CONTRACT, "AdminV2MemberSignInsMeta").required).toEqual([
      "limit",
      "page",
      "total",
      "totalPages",
    ]);
    expect(fields(CONTRACT, "AdminV2PointGrantResponse").required).toEqual([
      "duplicate",
      "point",
      "point_id",
      "point_name",
      "user_id",
    ]);
    expect(
      fields(CONTRACT, "AdminV2MembershipTierDeleteResponse").required,
    ).toEqual(["deleted"]);
    expect(fields(CONTRACT, "AdminV2MembersQuestErrorBody")).toEqual({
      required: ["message", "path", "statusCode", "timestamp"],
      optional: [],
    });
  });

  it("score history answers the contract shape", async () => {
    const { status, body } = await call(
      "GET",
      "admin/credit-scores/u1/history",
      undefined,
      { from: "2026-02", to: "2026-10" },
    );
    expect(status).toBe(200);
    expectShape(
      body,
      fields(CONTRACT, "AdminV2ScoreHistoryResponse"),
      "history",
    );
    const points = (body as { points: unknown[] }).points;
    expect(points).toHaveLength(9);
    for (const point of points) {
      expectShape(point, fields(CONTRACT, "AdminV2ScoreHistoryPoint"), "point");
    }
  });

  it("sign-ins answer the contract shape", async () => {
    const { status, body } = await call("GET", "admin/members/u1/sign-ins");
    expect(status).toBe(200);
    expectShape(
      body,
      fields(CONTRACT, "AdminV2MemberSignInsResponse"),
      "sign-ins",
    );
    const { data, meta } = body as {
      data: { authMethod: string }[];
      meta: unknown;
    };
    for (const row of data) {
      expectShape(row, fields(CONTRACT, "AdminV2MemberSignIn"), "sign-in");
      expect([...ADMIN_V2_SIGN_IN_METHODS]).toContain(row.authMethod);
    }
    expectShape(meta, fields(CONTRACT, "AdminV2MemberSignInsMeta"), "meta");
  });

  it("the API names exactly these sign-in methods", () => {
    const names = [
      ...new Set(
        [
          ...API_AUTH.matchAll(/notifyNewSignIn\([^,()]+,\s*'([a-z_]+)'\)/g),
        ].map((m) => m[1]),
      ),
    ].sort();
    expect(names).toEqual([...ADMIN_V2_SIGN_IN_METHODS].sort());
    expect(names).toHaveLength(5);
  });

  it("the reads reuse the API's words and limits", () => {
    expect(API_ACTIVITY).toContain(
      "'Dates must be real calendar days written YYYY-MM-DD.'",
    );
    expect(API_ACTIVITY).toContain("'The start date is after the end date.'");
    expect(API_ACTIVITY).toContain("{ message: 'User not found' }");
    expect(API_ACTIVITY).toContain(
      `export const MEMBER_ACTIVITY_MAX_LIMIT = ${ADMIN_V2_SIGN_INS_MAX_LIMIT};`,
    );
    expect(API_ACTIVITY).toContain("const DEFAULT_LIMIT = 20;");
    expect(API_ACTIVITY_DTO).toContain(
      String.raw`const CALENDAR_DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;`,
    );
    expect(API_ACTIVITY_DTO).toContain("const MAX_PAGE = 1_000;");
    expect(ADMIN_V2_SIGN_INS_MAX_PAGE).toBe(1000);
    expect(API_CREDIT).toContain("requireObjectId(userId, 'user id')");
    expect(API_CREDIT).toContain(`\`User \${userId} not found\``);
  });

  it("tier delete: today's answer and the refusal", async () => {
    expect(API_MEMBERSHIP).toContain("requireObjectId(id, 'tier id')");
    expect(API_MEMBERSHIP).toContain(`\`Tier \${id} not found\``);
    expect(API_MEMBERSHIP).toContain("return { deleted: true };");
    // #4367: the server's 409 words are the contract's own function.
    expect(API_MEMBERSHIP).toMatch(
      /import \{[^}]*\badminV2MembershipTierInUseMessage\b[^}]*\} from '@gogocash\/contracts';/,
    );
    expect(API_MEMBERSHIP).toMatch(
      /new ConflictException\(\s*adminV2MembershipTierInUseMessage\(/,
    );
    const created = await call("POST", "admin/membership/tiers", {
      name: "Spare",
    });
    expect(created.status).toBe(200);
    const id = (created.body as { id: string }).id;
    const deleted = await call("DELETE", `admin/membership/tiers/${id}`);
    expect(deleted.status).toBe(200);
    expectShape(
      deleted.body,
      fields(CONTRACT, "AdminV2MembershipTierDeleteResponse"),
      "tier delete",
    );
    expect(deleted.body).toEqual({ deleted: true });
    const refused = await call("DELETE", "admin/membership/tiers/tier_plus");
    expect(refused.status).toBe(409);
    expect((refused.body as { message: string }).message).toBe(
      adminV2MembershipTierInUseMessage(10),
    );
  });

  it("points grant: the API's limits, words and answer", async () => {
    const limit = (pattern: RegExp) =>
      Number(API_GRANT.match(pattern)![1].replace(/_/g, ""));
    expect(limit(/MAX_ADMIN_POINT_GRANT = ([\d_]+);/)).toBe(
      ADMIN_V2_POINT_GRANT_MAX_POINTS,
    );
    expect(limit(/MAX_ADMIN_POINT_NAME_LENGTH = (\d+);/)).toBe(
      ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
    );
    expect(limit(/MAX_ADMIN_POINT_RECIPIENT_LENGTH = (\d+);/)).toBe(
      ADMIN_V2_POINT_GRANT_RECIPIENT_MAX_LENGTH,
    );
    expect(API_GRANT).toContain(`'${ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE}'`);
    expect(API_GRANT).toContain(`'${ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE}'`);
    expect(API_POINTS).toContain(`'${ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE}'`);
    expect(API_POINTS).toContain(`'${ADMIN_V2_POINT_GRANT_AMBIGUOUS_MESSAGE}'`);
    expect(API_POINTS).toContain(`'${ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE}'`);
    const answerBlock = API_POINTS.match(
      /return \{\s*point_id: String\(granted\._id\),[\s\S]*?\n\s*\};/,
    )![0];
    const answerKeys = [...answerBlock.matchAll(/^\s+([a-z_]+): /gm)]
      .map((m) => m[1])
      .sort();
    expect(answerKeys).toEqual(
      fields(CONTRACT, "AdminV2PointGrantResponse").required,
    );
    const granted = await call("POST", "point/admin-create-point", GRANT);
    expect(granted.status).toBe(201);
    expectShape(
      granted.body,
      fields(CONTRACT, "AdminV2PointGrantResponse"),
      "grant",
    );
  });

  it("every route refuses in the API's envelope", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const [method, path, body] of ROUTES) {
      const { status, body: answer } = await call(method, path, body);
      expect(status, `${method} ${path}`).toBe(403);
      expect(Object.keys(answer as object).sort()).toEqual([
        "message",
        "path",
        "statusCode",
        "timestamp",
      ]);
      expect((answer as { message: string }).message).toBe(FORBIDDEN);
      expect((answer as { path: string }).path).toBe(`/${path}`);
    }
  });

  it("every route answers the drawn error", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path, body] of ROUTES) {
      const { status, body: answer } = await call(method, path, body);
      expect(status, `${method} ${path}`).toBe(500);
      expect(answer).toEqual({
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
  });
});
