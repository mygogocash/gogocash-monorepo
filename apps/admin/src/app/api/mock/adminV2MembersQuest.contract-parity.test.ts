import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_GOGOPASS_BONUS_ACTION,
  ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
  ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION,
  ADMIN_V2_GOGOPASS_MEMBER_STATUSES,
  ADMIN_V2_GOGOPASS_MEMBERS_PATH,
  ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION,
  ADMIN_V2_GOGOPASS_PATH,
  ADMIN_V2_GOGOPASS_PILOT_CAP,
  ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT,
  ADMIN_V2_GOGOPASS_WAIVER_CAP_THB,
  ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
  ADMIN_V2_MEMBER_DELETION_CHANGED_MESSAGE,
  ADMIN_V2_MEMBER_DELETION_GRACE_DAYS,
  ADMIN_V2_MEMBER_DELETION_STATUSES,
  ADMIN_V2_POINT_GRANT_AMBIGUOUS_MESSAGE,
  ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE,
  ADMIN_V2_POINT_GRANT_DISABLED_CODE,
  ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE,
  ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
  ADMIN_V2_POINT_GRANT_MAX_POINTS,
  ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
  ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MAX_LENGTH,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_ACTOR_CODE,
  ADMIN_V2_QUEST_PRIZE_ACTOR_HEADER,
  ADMIN_V2_QUEST_PRIZE_ACTOR_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_AMOUNT_DECIMALS,
  ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_CURRENCIES,
  ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_HQ_ONLY_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_CODE,
  ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_KEY_HEADER,
  ADMIN_V2_QUEST_PRIZE_KEY_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_KEY_REUSE_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_MAX_AMOUNT,
  ADMIN_V2_QUEST_PRIZE_MAX_RANK,
  ADMIN_V2_QUEST_PRIZE_NOT_AUTHORITATIVE_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH,
  ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
  ADMIN_V2_SIGN_IN_METHODS,
  ADMIN_V2_SIGN_INS_MAX_LIMIT,
  ADMIN_V2_SIGN_INS_MAX_PAGE,
  adminV2MembershipTierInUseMessage,
} from "@gogocash/contracts";
import { mockUsers } from "@/app/api/mock/data";
import {
  __resetQuestRankPayoutsForTest,
  __resetWithdrawDetailUserEditsForTest,
  handleMockApiRequest,
} from "@/lib/mockApiCore";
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
  const block = captureOnce(
    source,
    new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  const required: string[] = [];
  const optional: string[] = [];
  for (const m of block[1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm)) {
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
const API_MEMBERSHIP_DTO = readSource(
  "apps/api/src/admin/membership/dto/membership.dto.ts",
);
const MOCK_FEATURES = readSource("apps/admin/src/lib/mockAdminFeatures.ts");
const API_GRANT = readSource("apps/api/src/point/admin-point-grant.ts");
/** Where the grant's member refusals live (#5124, #5325). */
const API_MEMBER_REFUSALS = readSource(
  "apps/api/src/admin/wallets/frozen-wallet-refusal.ts",
);
/** The API joins long messages with `' +` line breaks; join them back. */
const API_POINTS = readSource("apps/api/src/point/point.service.ts").replace(
  /'\s*\+\s*'/g,
  "",
);
/** Duplicate point-grant replay message lives on PointStorePort. */
const API_POINT_STORE = readSource(
  "apps/api/src/point/point-store.port.ts",
).replace(/'\s*\+\s*'/g, "");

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

beforeEach(() => {
  __resetMockAdminV2MembersQuestForTest();
  __resetQuestRankPayoutsForTest();
});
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
    expect(fields(CONTRACT, "AdminV2MembershipTierDeleteErrorBody")).toEqual({
      required: ["message", "path", "statusCode", "timestamp"],
      optional: ["code"],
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
    const refused = await call("DELETE", "admin/membership/tiers/tier_basic");
    expect(refused.status).toBe(409);
    expect((refused.body as { message: string }).message).toBe(
      adminV2MembershipTierInUseMessage(19),
    );
  });

  it("tier delete: the tier RevenueCat maps is the API's coded 409, after the 404 and before the count (#4367 OD1)", async () => {
    // Bound to `deleteTier` itself: the same words elsewhere in the file prove nothing.
    const block = captureOnce(
      API_MEMBERSHIP,
      /\n {2}async deleteTier\([\s\S]*?\n {2}\}\n/,
    )[0];
    const notFound = captureOnce(
      block,
      /if \(!tier\) \{\s*throw new NotFoundException\(`Tier \$\{id\} not found`\);\s*\}/,
    ).index!;
    const mapped = captureOnce(
      block,
      /if \(tierId\.toHexString\(\) === this\.revenueCatOptions\.tierId\) \{\s*throw new ConflictException\(\{\s*code: MEMBERSHIP_TIER_REVENUECAT_MAPPED,\s*message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,\s*\}\);\s*\}/,
    ).index!;
    const counted = captureOnce(block, /\.countDocuments\(/).index!;
    expect(notFound).toBeLessThan(mapped);
    expect(mapped).toBeLessThan(counted);
    // The code the API sends is the contract's; the words are its import.
    expect(
      captureOnce(
        API_MEMBERSHIP,
        /\bconst MEMBERSHIP_TIER_REVENUECAT_MAPPED = '([A-Z_]+)';/,
      )[1],
    ).toBe(ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE);
    expect(API_MEMBERSHIP).toMatch(
      /import \{[^}]*\bADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE\b[^}]*\} from '@gogocash\/contracts';/,
    );
    // The API's filter passes the code to the admin only from its allowlist.
    expect(
      containsQuoted(
        API_FEATURE_CODES,
        ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      ),
    ).toBe(true);

    // The mock's GoGoPass Plus stands for the tier RevenueCat maps; it has
    // members, and the refusal still comes first.
    const blocked = await call("DELETE", "admin/membership/tiers/tier_plus");
    expect(blocked.status).toBe(409);
    expectShape(
      blocked.body,
      fields(CONTRACT, "AdminV2MembershipTierDeleteErrorBody"),
      "tier delete refusal",
    );
    expect(blocked.body).toMatchObject({
      statusCode: 409,
      code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
      path: "/admin/membership/tiers/tier_plus",
    });
    // An unknown tier is still the 404 first.
    expect(
      (await call("DELETE", "admin/membership/tiers/tier_nope")).status,
    ).toBe(404);
  });

  it("tier save: turning Off the tier RevenueCat maps is the API's coded 409, after the 404 and before the write (#5535)", async () => {
    // Bound to `updateTier` itself: the same words elsewhere prove nothing.
    const block = captureOnce(
      API_MEMBERSHIP,
      /\n {2}async updateTier\([\s\S]*?\n {2}\}\n/,
    )[0];
    const notFound = captureOnce(
      block,
      /if \(!before\) \{\s*throw new NotFoundException\(`Tier \$\{id\} not found`\);\s*\}/,
    ).index!;
    const mapped = captureOnce(
      block,
      /if \(\s*data\.is_active === false &&\s*tierId\.toHexString\(\) === this\.revenueCatOptions\.tierId\s*\) \{\s*throw new ConflictException\(\{\s*code: MEMBERSHIP_TIER_REVENUECAT_MAPPED,\s*message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,\s*\}\);\s*\}/,
    ).index!;
    const written = captureOnce(block, /\.findByIdAndUpdate\(/).index!;
    expect(notFound).toBeLessThan(mapped);
    expect(mapped).toBeLessThan(written);
    expect(API_MEMBERSHIP).toMatch(
      /import \{[^}]*\bADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE\b[^}]*\} from '@gogocash\/contracts';/,
    );

    // The mock's GoGoPass Plus stands for the tier RevenueCat maps.
    const blocked = await call("PUT", "admin/membership/tiers/tier_plus", {
      is_active: false,
    });
    expect(blocked.status).toBe(409);
    expectShape(
      blocked.body,
      fields(CONTRACT, "AdminV2MembershipTierDeleteErrorBody"),
      "tier save refusal",
    );
    expect(blocked.body).toMatchObject({
      statusCode: 409,
      code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
      path: "/admin/membership/tiers/tier_plus",
    });
  });

  it("tier save and add: a body key the API's DTOs do not declare is the pipe's 400, before the Off refusal (#5547)", async () => {
    // Bound to the two DTO classes and to the mock's own list.
    const declared = (name: string) =>
      keysOf(
        captureOnce(
          API_MEMBERSHIP_DTO,
          new RegExp(`\\nexport class ${name} \\{\\n([\\s\\S]*?)\\n\\}\\n`),
        )[1]!,
        /^ {2}([a-z_]+)\??: /gm,
      );
    const mockFields = keysOf(
      captureOnce(
        MOCK_FEATURES,
        /\nconst MEMBERSHIP_TIER_FIELDS = new Set\(\[\n([\s\S]*?)\]\);\n/,
      )[1]!,
      /"([a-z_]+)"/g,
    );
    expect(mockFields).toHaveLength(7);
    expect(mockFields).toEqual(declared("CreateMembershipTierDto"));
    expect(mockFields).toEqual(declared("UpdateMembershipTierDto"));
    expect(API_PIPE).toContain("forbidNonWhitelisted: true,");

    // The classic page's save body before #5547, on the tier RevenueCat
    // maps: the pipe's words, as the API sends them, and no Off refusal.
    const old = await call("PUT", "admin/membership/tiers/tier_plus", {
      name: "GoGoPass Plus",
      description: "Premium boost",
      monthlyPrice: 149,
      annualPrice: 1490,
      color: "#ec4899",
      icon: "crown",
      benefits: [],
      cashbackRate: 8,
      maxCashbackPerMonth: 200000,
      isActive: false,
    });
    expect(old.status).toBe(400);
    expect(old.body).toEqual({
      statusCode: 400,
      message:
        "property description should not exist, property monthlyPrice should not exist, property annualPrice should not exist, property color should not exist, property icon should not exist, property cashbackRate should not exist, property maxCashbackPerMonth should not exist, property isActive should not exist",
      timestamp: expect.any(String),
      path: "/admin/membership/tiers/tier_plus",
    });
    // Its add also sent a member count.
    const oldAdd = await call("POST", "admin/membership/tiers", {
      name: "Gold",
      monthlyPrice: 99,
      isActive: true,
      memberCount: 0,
    });
    expect(oldAdd.status).toBe(400);
    expect(messageOf(oldAdd.body)).toBe(
      "property monthlyPrice should not exist, property isActive should not exist, property memberCount should not exist",
    );
    // Every field the DTOs declare goes through (GoGoPass Plus stays On).
    const saved = await call("PUT", "admin/membership/tiers/tier_plus", {
      name: "GoGoPass Plus",
      price: 149,
      currency: "THB",
      benefits: ["20% boost", "Higher monthly cap"],
      cashback_bonus_percent: 8,
      is_active: true,
      sort_order: 1,
    });
    expect(saved.status).toBe(200);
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
    expect(API_POINT_STORE).toContain(
      `'${ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE}'`,
    );
    expect(API_POINTS).toContain(`'${ADMIN_V2_POINT_GRANT_AMBIGUOUS_MESSAGE}'`);
    expect(API_POINTS).toContain(`'${ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE}'`);
    const answerBlock = captureOnce(
      API_POINTS,
      /return \{\s*point_id: String\(granted\._id\),[\s\S]*?\n\s*\};/,
    )[0];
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

  it("points grant: a disabled account is the API's 403, its code and words (#5325)", async () => {
    expect(API_MEMBER_REFUSALS).toContain(
      `'${ADMIN_V2_POINT_GRANT_DISABLED_CODE}'`,
    );
    expect(API_MEMBER_REFUSALS).toContain(
      `"${ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE}"`,
    );
    // The lookup fixture's disabled member (noname@example.com), by the ID
    // the lookup found, as the page sends it.
    const refused = await call("POST", "point/admin-create-point", {
      ...GRANT,
      user: "665f0c0ffee00000000000a3",
    });
    expect(refused.status).toBe(403);
    expectShape(
      refused.body,
      fields(CONTRACT, "AdminV2PointGrantErrorBody"),
      "grant refusal",
    );
    expect(refused.body).toMatchObject({
      statusCode: 403,
      code: ADMIN_V2_POINT_GRANT_DISABLED_CODE,
      message: ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE,
      path: "/point/admin-create-point",
    });
    // An enabled lookup member is still given the points.
    const given = await call("POST", "point/admin-create-point", {
      ...GRANT,
      user: "665f0c0ffee00000000000a1",
    });
    expect(given.status).toBe(201);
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

/* ---------- slice 2: BE-34 member deletion, BE-33 quest prize credit ---------- */

const PRIZE = {
  quest_id: "q_open_2026_06",
  rank: 1,
  user: "mcb1",
  expected_amount: 1200,
  expected_currency: "THB",
  reason: "Paid by hand after the board fix",
};
const SLICE_2_ROUTES: [string, string, unknown][] = [
  ["POST", "withdraw/delete-user-data", { userId: "u5" }],
  ["POST", "withdraw/distribute-quest-rank", PRIZE],
];
const API_WITHDRAW_CONTROLLER = readSource(
  "apps/api/src/withdraw/withdraw.controller.ts",
);
// #3504 S1 moved the reviewed-actor check, unchanged, out of the controller so
// the reward list shares it.
const API_ACTOR_CHECK = readSource(
  "apps/api/src/admin/activity/admin-activity.actor.ts",
);
const API_ERASURE = readSource(
  "apps/api/src/withdraw/admin-member-erasure.service.ts",
);
const API_SUMMARY = readSource("apps/api/src/withdraw/admin-user-summary.ts");
const API_CONTACT_DTO = readSource(
  "apps/api/src/withdraw/dto/user-contact-otp.dto.ts",
);
const API_DELETION_SCHEDULE = readSource(
  "apps/api/src/user/account-deletion-schedule.ts",
);
const API_USERS = readSource("apps/api/src/user/user.service.ts");
const API_WITHDRAWALS = readSource("apps/api/src/withdraw/withdraw.service.ts");
const API_WITHDRAW_STORE_PORT = readSource(
  "apps/api/src/withdraw/withdraw-store.port.ts",
);
const API_WITHDRAW_STORE_MONGO = readSource(
  "apps/api/src/withdraw/withdraw-store.mongo.adapter.ts",
);
const API_WITHDRAW_STORE_POSTGRES = readSource(
  "apps/api/src/withdraw/withdraw-store.postgres.adapter.ts",
);
const API_PRIZE_DTO = readSource(
  "apps/api/src/user/dto/distribute-quest-rank.dto.ts",
);
const API_MONEY = readSource("apps/api/src/common/admin-money-amount.ts");
const API_PIPE = readSource("apps/api/src/common/validation-pipe.options.ts");
const API_SCOPE = readSource("apps/api/src/admin/scope/admin-geo-scope.ts");
const API_FILTER = readSource(
  "apps/api/src/common/sanitised-exception.filter.ts",
);
const API_FEATURE_CODES = readSource(
  "apps/api/src/common/feature-error-codes.ts",
);
const API_REWARD_RECORD = readSource(
  "apps/api/src/admin/rewards/reward-record.ts",
);
const CLASSIC_DELETE_CLIENT = readSource(
  "apps/admin/src/lib/api/withdrawUserContactApi.ts",
);
const ADMIN_WITHDRAW_TYPES = readSource("apps/admin/src/types/withdraw.ts");

const messageOf = (body: unknown) => (body as { message: string }).message;
const keysOf = (block: string, pattern: RegExp) =>
  [...block.matchAll(pattern)].map((m) => m[1]).sort();
const summaryOf = async (id: string) =>
  (
    (await call("POST", `withdraw/list-check-admin/${id}`)).body as {
      user: Record<string, unknown>;
    }
  ).user;

/** Exactly one match of the pattern, or a loud failure: a rename must not pass silently. */
function captureOnce(source: string, pattern: RegExp): RegExpMatchArray {
  const found = [...source.matchAll(new RegExp(pattern.source, "g"))];
  expect(found, `${pattern.source} must match exactly once`).toHaveLength(1);
  return found[0]!;
}

/** Regular-expression text that matches the literal text exactly. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Both quote styles a TypeScript literal may use for a code. */
function quotedForms(code: string): string[] {
  return [`'${code}'`, `"${code}"`];
}

function containsQuoted(text: string, code: string): boolean {
  return quotedForms(code).some((form) => text.includes(form));
}

/** Every non-spec, non-test `.ts` file under a directory, from the repo root. */
function sourceFiles(dir: string): string[] {
  return readdirSync(resolve(REPO_ROOT, dir), {
    withFileTypes: true,
  }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(path);
    const isSource =
      entry.name.endsWith(".ts") && !/\.(spec|test)\.ts$/.test(entry.name);
    return isSource ? [path] : [];
  });
}

describe("Admin v2 Phase 5 slice 2 mock matches the contract (#4379)", () => {
  it("parses the slice 2 field lists", () => {
    expect(fields(CONTRACT, "AdminV2MemberDeletionRequest")).toEqual({
      required: ["userId"],
      optional: [],
    });
    expect(fields(CONTRACT, "AdminV2MemberDeletionResponse").required).toEqual([
      "anonymizedAt",
      "deletionScheduledFor",
      "mergedAccountIds",
      "status",
    ]);
    expect(fields(CONTRACT, "AdminV2MemberDeletionState").required).toEqual([
      "anonymizedAt",
      "deletionRequestedAt",
      "deletionScheduledFor",
    ]);
    expect(fields(CONTRACT, "AdminV2QuestPrizeRequest")).toEqual({
      required: [
        "expected_amount",
        "expected_currency",
        "quest_id",
        "rank",
        "reason",
        "user",
      ],
      optional: [],
    });
    expect(fields(CONTRACT, "AdminV2QuestPrizeResponse").required).toEqual([
      "_id",
      "adv_sub3",
      "adv_sub5",
      "conversion_id",
      "conversion_status",
      "currency",
      "offer_name",
      "payout",
      "quest_synthetic_reward",
      "user_id",
    ]);
    expect(fields(CONTRACT, "AdminV2QuestPrizeErrorBody")).toEqual({
      required: ["message", "path", "statusCode", "timestamp"],
      optional: ["code"],
    });
  });

  it("member deletion: the API's route, body, words and answer", async () => {
    expect(API_WITHDRAW_CONTROLLER).toContain(
      "  @Roles('superadmin')\n  @ApiSecurity('access-token')\n  @ApiBearerAuth()\n  @ApiBody({ type: DeleteWithdrawUserDataDto })\n  @Post('delete-user-data')",
    );
    const dto = captureOnce(
      API_CONTACT_DTO,
      /export class DeleteWithdrawUserDataDto \{([\s\S]*?)\n\}/,
    )[1];
    expect(dto).toContain("@IsMongoId()\n  userId: string;");
    expect(keysOf(dto, /^ {2}([a-zA-Z_]+)[?!]?: /gm)).toEqual(["userId"]);
    expect(API_DELETION_SCHEDULE).toContain(
      `export const ACCOUNT_DELETION_GRACE_DAYS = ${ADMIN_V2_MEMBER_DELETION_GRACE_DAYS};`,
    );
    expect(API_ERASURE).toContain(
      `"${ADMIN_V2_MEMBER_DELETION_CHANGED_MESSAGE}"`,
    );
    expect(API_ERASURE).toContain("new NotFoundException('User not found')");
    // Each site, not just somewhere in the file: the first lookup's 404, and
    // the 409 words inside the ConflictException.
    expect(API_ERASURE).toContain(
      "const before = await this.readState(userId);\n    if (!before) throw new NotFoundException('User not found');",
    );
    expect(API_ERASURE).toContain(
      `throw new ConflictException(\n        "${ADMIN_V2_MEMBER_DELETION_CHANGED_MESSAGE}",`,
    );
    const result = captureOnce(
      API_ERASURE,
      /export type AdminErasureResult = \{([\s\S]*?)\n\};/,
    )[1];
    expect(result).toContain(
      `status: ${ADMIN_V2_MEMBER_DELETION_STATUSES.map((s) => `'${s}'`).join(" | ")};`,
    );
    expect(keysOf(result, /^ {2}([a-zA-Z]+): /gm)).toEqual(
      fields(CONTRACT, "AdminV2MemberDeletionResponse").required,
    );
    const scheduled = await call("POST", "withdraw/delete-user-data", {
      userId: "u5",
    });
    expect(scheduled.status).toBe(201);
    expectShape(
      scheduled.body,
      fields(CONTRACT, "AdminV2MemberDeletionResponse"),
      "deletion",
    );
    expect((scheduled.body as { status: string }).status).toBe("scheduled");
  });

  it("every member summary carries the deletion fields, null when there is none", async () => {
    const summaryType = captureOnce(
      API_SUMMARY,
      /export type WithdrawUserSummary = \{([\s\S]*?)\n\};/,
    )[1];
    for (const key of fields(CONTRACT, "AdminV2MemberDeletionState").required) {
      expect(summaryType).toContain(`  ${key}?: string | null;`);
      expect(ADMIN_WITHDRAW_TYPES).toContain(`  ${key}?: string | null;`);
    }
    expect(API_SUMMARY).toContain(
      "anonymizedAt: isoDate(user?.anonymized_at ?? undefined) ?? null,",
    );
    // Each deletion key reads its own column, and falls back to null.
    for (const [key, column] of [
      ["deletionRequestedAt", "deletion_requested_at"],
      ["deletionScheduledFor", "deletion_scheduled_for"],
      ["anonymizedAt", "anonymized_at"],
    ] as const) {
      expect(API_SUMMARY).toMatch(
        new RegExp(
          `${key}:\\s*isoDate\\(user\\?\\.${column} \\?\\? undefined\\) \\?\\? null,`,
        ),
      );
    }
    for (const id of ["u1", "u2"]) {
      expect(await summaryOf(id), id).toMatchObject({
        deletionRequestedAt: null,
        deletionScheduledFor: null,
        anonymizedAt: null,
      });
    }
    // A scheduled member keeps every field until the purge.
    expect(await summaryOf("u3")).toMatchObject({
      username: mockUsers[2].username,
      email: mockUsers[2].email,
      deletionRequestedAt: "2026-10-28T05:00:00.000Z",
      deletionScheduledFor: "2026-11-27T05:00:00.000Z",
      anonymizedAt: null,
    });
    const scheduled = await call("POST", "withdraw/delete-user-data", {
      userId: "u5",
    });
    const after = await summaryOf("u5");
    expect(after.deletionScheduledFor).toBe(
      (scheduled.body as { deletionScheduledFor: string }).deletionScheduledFor,
    );
    expect(after.anonymizedAt).toBeNull();
    expect(after.username).toBe(mockUsers[4].username);
    expect(after.fullName).not.toBe("User data deleted");
  });

  it("an anonymized member answers what the purged row answers, and keeps its money records", async () => {
    const purge = captureOnce(
      API_USERS,
      /\$set: \{\s*anonymized_at: now,([\s\S]*?)\{ strict: false \}/,
    )[1];
    const cleared: [string, string][] = [
      ["email", "email"],
      ["emailMcb", "email_mcb"],
      ["mobile", "mobile"],
      ["username", "username"],
      ["wallet", "address"],
      ["streetAddress", "legal_address"],
      ["city", "city"],
      ["zipCode", "zip"],
      ["birthdate", "birthdate"],
      ["gender", "gender"],
    ];
    for (const [field, column] of cleared) {
      expect(API_SUMMARY).toContain(`${field}: text(user?.${column}),`);
      expect(purge, column).toMatch(new RegExp(`\\n\\s+${column}: '',`));
    }
    expect(purge).toMatch(/\n\s+credit_score: 0,/);
    expect(purge).toMatch(/\n\s+verified_phone_e164: '',/);
    expect(purge).toMatch(/\n\s+mycashback_linked_ids: \[\],/);
    for (const kept of [
      "country",
      "email_verified",
      "createdAt",
      "deletion_requested_at",
      "deletion_scheduled_for",
    ]) {
      expect(purge, kept).not.toMatch(new RegExp(`\\n\\s+${kept}:`));
    }
    expect(API_USERS).toContain(
      "await this.userErasurePort.deleteWithdrawMethods(",
    );
    const { status, body } = await call(
      "POST",
      "withdraw/list-check-admin/u82",
    );
    expect(status).toBe(200);
    const detail = body as {
      user: Record<string, unknown>;
      withdrawMethods: unknown[];
      withdrawList: unknown[];
      allConversions: unknown[];
    };
    expect(Object.keys(detail.user).sort()).toEqual([
      "_id",
      "anonymizedAt",
      "country",
      "createdAt",
      "creditScore",
      "deletionRequestedAt",
      "deletionScheduledFor",
      "emailVerified",
      "hasLinkedMyCashback",
      "phoneVerified",
      "updatedAt",
    ]);
    expect(detail.user).toEqual({
      _id: "u82",
      country: mockUsers[81].country,
      createdAt: mockUsers[81].createdAt,
      creditScore: 0,
      emailVerified: false,
      phoneVerified: false,
      hasLinkedMyCashback: false,
      updatedAt: "2026-10-02T03:00:00.000Z",
      deletionRequestedAt: "2026-09-01T05:00:00.000Z",
      deletionScheduledFor: "2026-10-01T05:00:00.000Z",
      anonymizedAt: "2026-10-02T03:00:00.000Z",
    });
    expect(detail.withdrawMethods).toEqual([]);
    expect(detail.withdrawList.length).toBeGreaterThan(0);
    expect(detail.allConversions.length).toBeGreaterThan(0);
  });

  it("quest prize credit: the API's body, roles, headers, words and answer", async () => {
    const dto = captureOnce(
      API_PRIZE_DTO,
      /export class RequestDistributeQuestRank \{([\s\S]*?)\n\}/,
    )[1];
    // #4368: `reason` is required on both sides. The API trims it, then
    // checks not empty and at most REWARD_REASON_MAX, so a missing reason
    // gets the pipe's three words, which the mock answers too. The API keeps
    // it on the prize's own activity event.
    expect(keysOf(dto, /^ {2}([a-z_]+)[?!]?: /gm)).toEqual(
      fields(CONTRACT, "AdminV2QuestPrizeRequest").required,
    );
    expect(dto).toContain(
      "  @IsString()\n  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))\n  @IsNotEmpty()\n  @MaxCodeUnits(REWARD_REASON_MAX)\n  reason: string;",
    );
    expect(API_PRIZE_DTO).toContain(
      "import { REWARD_REASON_MAX } from 'src/admin/rewards/reward-record';",
    );
    // The pipe, the service and this mock all count UTF-16 code units (an
    // emoji is 2), so the mock's words for a long reason are the API's.
    expect(API_PRIZE_DTO).toContain(
      "import { MaxCodeUnits } from 'src/common/max-code-units';",
    );
    const codeUnits = readSource("apps/api/src/common/max-code-units.ts");
    expect(codeUnits).toContain("name: 'maxLength',");
    expect(codeUnits).toContain(
      "typeof value === 'string' && value.length <= maximum",
    );
    expect(
      readSource("apps/admin/src/lib/mockAdminV2MembersQuest.ts"),
    ).toContain('if (!(typeof value === "string" && value.length <= max)) {');
    expect(API_WITHDRAW_STORE_MONGO).toContain(
      "reason: params.questRank.reason,",
    );
    expect(API_WITHDRAW_STORE_POSTGRES).toContain(
      "reason: params.questRank.reason,",
    );
    const unreasoned = await call("POST", "withdraw/distribute-quest-rank", {
      ...PRIZE,
      reason: undefined,
    });
    expect(unreasoned.status).toBe(400);
    expect(messageOf(unreasoned.body)).toBe(
      "reason must be shorter than or equal to 500 characters, reason should not be empty, reason must be a string",
    );
    expect(dto).toContain(`@Max(${ADMIN_V2_QUEST_PRIZE_MAX_RANK})`);
    expect(dto).toContain(
      `@IsIn([${ADMIN_V2_QUEST_PRIZE_CURRENCIES.map((c) => `'${c}'`).join(", ")}])`,
    );
    // Item 5: the money cap and the decimal places on expected_amount, and the
    // rank bounds, read from the DTO's own decorators.
    expect(dto).toContain(
      "@Max(MAX_ADMIN_MONEY_AMOUNT)\n  @HasAtMostDecimalPlaces(MAX_ADMIN_MONEY_DECIMAL_PLACES)\n  expected_amount: number;",
    );
    expect(dto).toContain("@Min(1)\n  @Max(100)\n  rank: number;");
    const limit = (source: string, pattern: RegExp) =>
      Number(source.match(pattern)![1].replace(/_/g, ""));
    expect(limit(API_MONEY, /MAX_ADMIN_MONEY_AMOUNT = ([\d_]+);/)).toBe(
      ADMIN_V2_QUEST_PRIZE_MAX_AMOUNT,
    );
    expect(limit(API_MONEY, /MAX_ADMIN_MONEY_DECIMAL_PLACES = (\d+);/)).toBe(
      ADMIN_V2_QUEST_PRIZE_AMOUNT_DECIMALS,
    );
    expect(limit(API_REWARD_RECORD, /REWARD_REASON_MAX = (\d+);/)).toBe(
      ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH,
    );
    expect(API_PIPE).toContain("whitelist: true,");
    expect(API_PIPE).toContain("forbidNonWhitelisted: true,");
    expect(API_WITHDRAW_CONTROLLER).toContain(
      "  @Roles('superadmin')\n  @MoneyApproval()\n  @Post('distribute-quest-rank')",
    );
    const route = captureOnce(
      API_WITHDRAW_CONTROLLER,
      /@Post\('distribute-quest-rank'\)([\s\S]*?)async distributeQuestRank\(/,
    )[1];
    expect(route).toContain(
      `name: '${ADMIN_V2_QUEST_PRIZE_KEY_HEADER}',\n    required: true,`,
    );
    expect(route).toContain(
      `name: '${ADMIN_V2_QUEST_PRIZE_ACTOR_HEADER}',\n    required: true,`,
    );
    expect(API_ACTOR_CHECK).toContain(
      `const ADMIN_ACTOR_PRECONDITION_FAILED = '${ADMIN_V2_QUEST_PRIZE_ACTOR_CODE}';`,
    );
    expect(API_ACTOR_CHECK).toContain(
      `'${ADMIN_V2_QUEST_PRIZE_ACTOR_MESSAGE}'`,
    );
    // #3504 S2 C0 (S1 round 2 INFO-1): read the import's names, so another
    // name first or a one-line import still passes, and refuse a local copy.
    const actorImport = captureOnce(
      API_WITHDRAW_CONTROLLER,
      /import \{([^}]*)\} from 'src\/admin\/activity\/admin-activity\.actor';/,
    )[1];
    expect(actorImport.split(",").map((name) => name.trim())).toContain(
      "assertExpectedAdminActor",
    );
    expect(API_WITHDRAW_CONTROLLER).not.toMatch(
      /function assertExpectedAdminActor\(/,
    );
    // Item 4: the handler checks the actor before the service call, and the
    // helper refuses an id longer than 128 characters.
    const handler = captureOnce(
      API_WITHDRAW_CONTROLLER,
      /async distributeQuestRank\([\s\S]*?\n {2}\}\n/,
    )[0];
    expect(handler).toMatch(
      /assertExpectedAdminActor\(expectedAdminId, actor\.id\);\s*return this\.withdrawService\.distributeQuestRank\(/,
    );
    const actorCheck = captureOnce(
      API_ACTOR_CHECK,
      /function assertExpectedAdminActor\([\s\S]*?\n\}\n/,
    )[0];
    expect(actorCheck).toContain("expectedActorId.length > 128");
    expect(API_FEATURE_CODES).toContain(
      `'${ADMIN_V2_QUEST_PRIZE_ACTOR_CODE}',`,
    );
    expect(API_SCOPE).toContain(`'${ADMIN_V2_QUEST_PRIZE_HQ_ONLY_MESSAGE}'`);
    // Item 1: the key rule is read inside its own function, not anywhere in the
    // file (the same words also guard the on-chain and MiniPay keys).
    const keyCheck = captureOnce(
      API_WITHDRAWALS,
      /function requireRewardIdempotencyKey\([\s\S]*?\n\}\n/,
    )[0];
    expect(keyCheck).toContain(
      "requireTrimmedString(value, 128, 'Idempotency-Key header')",
    );
    expect(keyCheck).toContain("if (!/^[A-Za-z0-9._:-]+$/.test(key)) {");
    expect(keyCheck).toContain(`'${ADMIN_V2_QUEST_PRIZE_KEY_MESSAGE}'`);
    const method = captureOnce(
      API_WITHDRAWALS,
      / {2}async distributeQuestRank\([\s\S]*?\n {2}\}\n/,
    )[0];
    expect(method).toContain(
      `code: '${ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_CODE}'`,
    );
    expect(method).toContain(
      `'${ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_MESSAGE}'`,
    );
    expect(
      containsQuoted(
        API_FEATURE_CODES,
        ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_CODE,
      ),
    ).toBe(false);
    expect(API_WITHDRAW_STORE_PORT).toContain(
      `const REWARD_IDEMPOTENCY_CONFLICT_MESSAGE =\n  '${ADMIN_V2_QUEST_PRIZE_KEY_REUSE_MESSAGE}';`,
    );
    const winner = captureOnce(
      API_WITHDRAW_STORE_PORT,
      /export function assertRewardCommandWinner\([\s\S]*?\n\}\n/,
    )[0];
    expect(winner).toContain(
      "throw new ConflictException(REWARD_IDEMPOTENCY_CONFLICT_MESSAGE);",
    );
    const refusals = [
      ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_NOT_AUTHORITATIVE_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE,
      ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE,
    ];
    for (const words of refusals) {
      expect(method, words).toContain(`'${words}'`);
    }
    // Item 2: the index gate, the HQ check and the key check run first, then
    // the ten refusals, each word once and in the contract's order.
    const gates = [
      "isRewardConversionIdempotencyIndexReady()",
      "assertMintingIsHq(access);",
      "requireRewardIdempotencyKey(idempotencyKeyRaw)",
      ...refusals.map((words) => `'${words}'`),
    ];
    const at = gates.map((gate) => {
      expect(method.split(gate), gate).toHaveLength(2);
      return method.indexOf(gate);
    });
    for (const [i, position] of at.entries()) {
      if (i > 0) expect(position, gates[i]).toBeGreaterThan(at[i - 1]!);
    }
    // Item 3: each refusal's exception class and code. NO_QUEST carries no code.
    const classes: [string, string][] = [
      ["Conflict", ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE],
      ["Conflict", ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE],
      ["Conflict", ADMIN_V2_QUEST_PRIZE_NOT_AUTHORITATIVE_MESSAGE],
      ["Conflict", ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE],
      ["Conflict", ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE],
      ["BadRequest", ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE],
      ["Conflict", ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE],
      ["Conflict", ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE],
      ["Conflict", ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE],
    ];
    for (const [cls, words] of classes) {
      expect(method, words).toMatch(
        new RegExp(
          `new ${cls}Exception\\(\\{\\s*code: '[A-Z_]+',\\s*message:\\s*'${escapeRegExp(words)}'`,
        ),
      );
    }
    expect(method).toContain(
      "new NotFoundException({ message: 'Quest not found' })",
    );
    // Message only: no QUEST_* code this route throws is on the filter's
    // allowlist (the filter spec pins the full list). Match either quote
    // style so a double-quoted allowlist entry cannot hide.
    const questCodes = [
      ...new Set(
        [...method.matchAll(/code:\s*['"](QUEST_[A-Z_]+)['"]/g)].map(
          (m) => m[1],
        ),
      ),
    ].sort();
    expect(questCodes).toEqual([
      "QUEST_LEADERBOARD_NOT_AUTHORITATIVE",
      "QUEST_PRIZE_BOARD_NOT_AUTHORITATIVE",
      "QUEST_PRIZE_BOARD_NOT_FROZEN",
      "QUEST_PRIZE_CHECK_UNAVAILABLE",
      "QUEST_PRIZE_ORDERS_NOT_CONFIRMED",
      "QUEST_RANK_ALREADY_PAID",
      "QUEST_RANK_HOLDER_CHANGED",
      "QUEST_RANK_NOT_FUNDED",
      "QUEST_REWARD_MISMATCH",
      "QUEST_USER_ALREADY_PAID",
      "QUEST_WINNERS_NOT_FINAL",
    ]);
    for (const code of questCodes) {
      expect(containsQuoted(API_FILTER, code), code).toBe(false);
      expect(containsQuoted(API_FEATURE_CODES, code), code).toBe(false);
    }
    // Item 8: no other non-spec source carries these codes, so no allowlist
    // (the filter's spreads included) can send them to the client.
    const carriers = new Map<string, string[]>();
    for (const path of [
      ...sourceFiles("apps/api/src"),
      ...sourceFiles("packages/contracts/src"),
    ]) {
      const text = readSource(path);
      for (const code of questCodes) {
        if (containsQuoted(text, code))
          carriers.set(code, [...(carriers.get(code) ?? []), path]);
      }
    }
    for (const code of questCodes) {
      expect(carriers.get(code), code).toEqual(
        code === "QUEST_RANK_ALREADY_PAID"
          ? [
              "apps/api/src/withdraw/withdraw-store.mongo.adapter.ts",
              "apps/api/src/withdraw/withdraw-store.postgres.adapter.ts",
              "apps/api/src/withdraw/withdraw.service.ts",
            ]
          : ["apps/api/src/withdraw/withdraw.service.ts"],
      );
    }
    const credited = await call(
      "POST",
      "withdraw/distribute-quest-rank",
      PRIZE,
    );
    expect(credited.status).toBe(201);
    expectShape(
      credited.body,
      fields(CONTRACT, "AdminV2QuestPrizeResponse"),
      "credit",
    );
    const row = captureOnce(
      API_WITHDRAWALS,
      /const providerConversionId = rewardProviderConversionId\(idempotencyKey\);\s*const data = \{([\s\S]*?)\n {4}\};/,
    )[1];
    const rowKeys = keysOf(row, /^\s+([a-z_0-9]+): /gm);
    for (const key of Object.keys(credited.body as object)) {
      if (key !== "_id") expect(rowKeys, key).toContain(key);
    }
    expect(row).toContain("offer_name: 'reward_conversion_quest',");
    expect(row).toContain("conversion_status: 'approved',");
    expect(row).toContain("quest_synthetic_reward: true,");
    expect(credited.body).toMatchObject({
      offer_name: "reward_conversion_quest",
      conversion_status: "approved",
      quest_synthetic_reward: true,
      payout: 1200,
      currency: "THB",
      user_id: "mcb1",
      adv_sub3: "q_open_2026_06",
      adv_sub5: "1",
    });
  });

  it("a credited rank reads as paid on the classic leaderboard; ranks without a prize or a winner are refused", async () => {
    type Row = {
      rank: number;
      user_id: string;
      reward: number;
      currency: string;
      payout_status: string;
      payout_conversion_id: string | null;
      payout_conversion_number: number | null;
    };
    const board = async () =>
      (
        (await call("GET", "point/admin-quest/q_open_2026_06/leaderboard"))
          .body as { data: Row[] }
      ).data;
    const before = await board();
    const second = before.find((row) => row.rank === 2)!;
    // The rank starts unpaid, now that the paid set is reset before each test.
    expect(second.payout_status).toBe("unpaid");
    const credited = await call("POST", "withdraw/distribute-quest-rank", {
      quest_id: "q_open_2026_06",
      rank: 2,
      user: second.user_id,
      expected_amount: second.reward,
      expected_currency: second.currency,
      reason: PRIZE.reason,
    });
    expect(credited.status).toBe(201);
    const paid = (await board()).find((row) => row.rank === 2)!;
    expect(paid.payout_status).toBe("paid");
    expect(paid.payout_conversion_number).toBe(
      (credited.body as { conversion_id: number }).conversion_id,
    );
    expect(paid.payout_conversion_id).toBe(
      (credited.body as { _id: string })._id,
    );
    const fourth = before.find((row) => row.rank === 4)!;
    expect(fourth.payout_status).toBe("not_funded");
    const unfunded = await call("POST", "withdraw/distribute-quest-rank", {
      ...PRIZE,
      rank: 4,
      user: fourth.user_id,
    });
    expect(unfunded.status).toBe(400);
    expect(messageOf(unfunded.body)).toBe(
      ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE,
    );
    const noWinner = await call("POST", "withdraw/distribute-quest-rank", {
      ...PRIZE,
      rank: 6,
      user: "mcb6",
    });
    expect(noWinner.status).toBe(409);
    expect(Object.keys(noWinner.body as object).sort()).toEqual([
      "message",
      "path",
      "statusCode",
      "timestamp",
    ]);
    expect(messageOf(noWinner.body)).toBe(
      ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE,
    );
  });

  it("the Accountant may credit a prize, as the API's money approval; an admin may not", async () => {
    const accountant = await call(
      "POST",
      "withdraw/distribute-quest-rank",
      { ...PRIZE, rank: 3, user: "mcb3", expected_amount: 500 },
      {},
      "accountant",
    );
    expect(accountant.status).toBe(201);
    const admin = await call(
      "POST",
      "withdraw/distribute-quest-rank",
      PRIZE,
      {},
      "admin",
    );
    expect(admin.status).toBe(403);
    expect(messageOf(admin.body)).toBe(FORBIDDEN);
  });

  it("an editor and a viewer are refused by the module in the API's envelope, not by the classic write check", async () => {
    for (const role of ["editor", "viewer"]) {
      const refused = await call(
        "POST",
        "withdraw/distribute-quest-rank",
        PRIZE,
        {},
        role,
      );
      expect(refused.status, role).toBe(403);
      expect(refused.body, role).toEqual({
        statusCode: 403,
        message: FORBIDDEN,
        timestamp: expect.any(String),
        path: "/withdraw/distribute-quest-rank",
      });
    }
  });

  it("the module header says the deletion's editor and viewer refusal comes from this module, not mockApiCore", () => {
    const MODULE = readSource("apps/admin/src/lib/mockAdminV2MembersQuest.ts");
    const header = MODULE.slice(0, MODULE.indexOf("\nimport {"));
    expect(header).toMatch(
      /The member deletion is superadmin:[\s\S]*?an editor[\s\S]*?a viewer[\s\S]*?refused here[\s\S]*?mockApiCore skips its withdraw:manage check/,
    );
    expect(header).not.toContain("refuses roles without withdraw:manage first");
  });

  it("the prize-credit contract types the 503 index-not-ready and key-reuse words the API uses", () => {
    expect(CONTRACT).toContain(
      `export const ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_CODE =\n  "${ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_CODE}";`,
    );
    expect(CONTRACT).toContain(
      `export const ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_MESSAGE =\n  "${ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_MESSAGE}";`,
    );
    expect(CONTRACT).toContain(
      `export const ADMIN_V2_QUEST_PRIZE_KEY_REUSE_MESSAGE =\n  "${ADMIN_V2_QUEST_PRIZE_KEY_REUSE_MESSAGE}";`,
    );
    const be33 = captureOnce(
      CONTRACT,
      /\/\* ---------- BE-33 \(#4368\): credit a quest prize[\s\S]*?\n \*\/\nexport const ADMIN_V2_QUEST_PRIZE_PATH/,
    )[0];
    expect(be33).toContain("`ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_MESSAGE`");
    expect(be33).toContain("`ADMIN_V2_QUEST_PRIZE_KEY_REUSE_MESSAGE`");
    expect(be33).not.toContain('"Could not save"');
  });

  it("an editor and a viewer are refused the member deletion by the module in the API's envelope, not by the classic write check", async () => {
    for (const role of ["editor", "viewer"]) {
      const refused = await call(
        "POST",
        "withdraw/delete-user-data",
        { userId: "u5" },
        {},
        role,
      );
      expect(refused.status, role).toBe(403);
      expect(refused.body, role).toEqual({
        statusCode: 403,
        message: FORBIDDEN,
        timestamp: expect.any(String),
        path: "/withdraw/delete-user-data",
      });
    }
  });

  it("an anonymized member's summary shows no stored edit, as the API refuses edits to an erased member", async () => {
    try {
      // The classic contact mock still takes non-email edits (#4700's 409 is
      // not modelled there, while #6335 refuses email add/change); the summary
      // must not show any stored edit.
      const edited = await call("POST", "withdraw/update-withdraw-user", {
        userId: "u82",
        fullName: "Renamed",
        mobiles: ["0899999999"],
      });
      expect(edited.status).toBe(200);
      const user = await summaryOf("u82");
      expect(user).not.toHaveProperty("email");
      expect(user).not.toHaveProperty("emails");
      expect(user).not.toHaveProperty("mobile");
      expect(user).not.toHaveProperty("mobiles");
    } finally {
      __resetWithdrawDetailUserEditsForTest();
    }
  });

  it("the classic Delete user data reader expects the contract's answer", () => {
    const classic = captureOnce(
      CLASSIC_DELETE_CLIENT,
      /export type DeleteWithdrawUserDataResult = \{([\s\S]*?)\n\};/,
    )[1];
    expect(keysOf(classic, /^ {2}([a-zA-Z]+): /gm)).toEqual(
      fields(CONTRACT, "AdminV2MemberDeletionResponse").required,
    );
    expect(classic).toContain(
      `status: ${ADMIN_V2_MEMBER_DELETION_STATUSES.map((s) => `"${s}"`).join(" | ")};`,
    );
  });

  it("the slice 2 routes refuse, and answer the drawn error, in the API's envelope", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const [method, path, body] of SLICE_2_ROUTES) {
      const { status, body: answer } = await call(method, path, body);
      expect(status, `${method} ${path}`).toBe(403);
      expect(answer).toEqual({
        statusCode: 403,
        message: FORBIDDEN,
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path, body] of SLICE_2_ROUTES) {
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

describe("GoGoPass admin reads match the contract (#4379 slice 3)", () => {
  const SHARED = readSource("packages/contracts/src/admin-v2-shared.ts");
  const BENEFITS = readSource(
    "apps/api/src/customer-billing/gogopass-benefits.ts",
  );
  const OPTIONS = readSource(
    "apps/api/src/customer-billing/revenuecat.options.ts",
  );
  const MAPPER = readSource(
    "apps/api/src/customer-billing/revenuecat-entitlement.mapper.ts",
  );
  const LEDGER = readSource(
    "apps/api/src/customer-billing/gogopass-billing-ledger.service.ts",
  );
  const SCHEMA = readSource(
    "apps/api/src/withdraw/schemas/gogopass-benefit-redemption.schema.ts",
  );
  const QUEST = readSource(
    "apps/api/src/quest-task-engine/quest-task-progress.service.ts",
  );
  const SLICE_3_ROUTES = [
    ["GET", "admin/gogopass"],
    ["GET", "admin/gogopass/members"],
    ["GET", "admin/gogopass/members/u1"],
  ] as const;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-01T04:00:00.000Z"));
  });

  it("parses the GoGoPass field lists", () => {
    expect(fields(CONTRACT, "AdminV2GoGoPassMoney").required).toEqual([
      "amount",
      "currency",
    ]);
    expect(fields(CONTRACT, "AdminV2GoGoPassBenefits").required).toEqual([
      "freeWithdrawalsPerMonth",
      "questBoostPercent",
      "waiverCap",
    ]);
    expect(fields(CONTRACT, "AdminV2GoGoPassSummaryResponse").required).toEqual(
      [
        "benefits",
        "entitlementId",
        "extraQuestPoints",
        "feesWaived",
        "freeWithdrawalsUsed",
        "pilotCap",
        "pilotMembers",
        "renewalsRecorded",
      ],
    );
    expect(fields(CONTRACT, "AdminV2GoGoPassMember").required).toEqual([
      "freeWithdrawalsUsed",
      "joinedAt",
      "memberName",
      "status",
      "store",
      "userId",
    ]);
    expect(fields(CONTRACT, "AdminV2GoGoPassMemberResponse").required).toEqual([
      "extraQuestPoints",
      "feesWaived",
      "freeWithdrawalsUsed",
      "joinedAt",
      "memberName",
      "renewalsRecorded",
      "renewsAt",
      "status",
      "store",
      "userId",
    ]);
    expect(fields(SHARED, "AdminV2MemberName").required).toEqual([
      "displayName",
      "source",
    ]);
  });

  it("pins the benefit numbers to the server constants", () => {
    expect(BENEFITS).toContain(
      `const GOGOPASS_BOOST_PERCENT = ${ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT}`,
    );
    expect(BENEFITS).toContain(
      `const GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH = ${ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH}`,
    );
    expect(BENEFITS).toContain(
      `const GOGOPASS_WITHDRAW_WAIVER_CAP_THB = ${ADMIN_V2_GOGOPASS_WAIVER_CAP_THB}`,
    );
    expect(BENEFITS).toContain(
      `export const GOGOPASS_PILOT_MEMBER_CAP = ${ADMIN_V2_GOGOPASS_PILOT_CAP}`,
    );
    expect(OPTIONS).toContain(`|| '${ADMIN_V2_GOGOPASS_ENTITLEMENT_ID}'`);
    expect(MAPPER).toContain(
      `'${ADMIN_V2_GOGOPASS_MEMBER_STATUSES.join("' | '")}'`,
    );
    expect(LEDGER).toContain("env.GOGOPASS_BILLING_LEDGER_ENABLED === '1'");
    expect(SCHEMA).toContain("withdraw_fee_waiver_v1");
    expect(SCHEMA).toContain("max: 2");
    expect(SCHEMA).toContain("max: 20");
    expect(QUEST).toContain(`'${ADMIN_V2_GOGOPASS_BONUS_ACTION}'`);
  });

  it("the API serves the three reads on the contract's paths, words and limits (#4209)", () => {
    const CONTROLLER = readSource(
      "apps/api/src/admin/gogopass/admin-gogopass.controller.ts",
    );
    const SERVICE = readSource(
      "apps/api/src/admin/gogopass/admin-gogopass.service.ts",
    );
    const QUERY = readSource(
      "apps/api/src/admin/gogopass/dto/admin-gogopass-members-query.dto.ts",
    );
    const READS = readSource(
      "apps/api/src/admin/activity/admin-activity-read.ts",
    );
    expect(ADMIN_V2_GOGOPASS_PATH).toBe("/admin/gogopass");
    expect(ADMIN_V2_GOGOPASS_MEMBERS_PATH).toBe("/admin/gogopass/members");
    expect(CONTROLLER).toContain("@Controller('admin/gogopass')");
    expect(CONTROLLER).toContain("@Get('members')");
    expect(CONTROLLER).toContain("@Get('members/:userId')");
    expect(CONTROLLER.match(/@Roles\('viewer'\)/g)).toHaveLength(3);
    expect(CONTROLLER).toContain("@UseGuards(AuthAdminGuard, RolesGuard)");
    expect(CONTROLLER).not.toMatch(/AdminMcpRead|AdminMcpWrite|@Optional/);
    // The list and the member read are logged; the summary is not.
    expect(CONTROLLER.match(/recordAdminRead\(/g)).toHaveLength(2);
    expect(CONTROLLER).toContain("ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION");
    expect(CONTROLLER).toContain("ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION");
    expect(READS).toContain(`'${ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION}'`);
    expect(READS).toContain(`'${ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION}'`);
    // The member page's lookup words, then the contract's.
    expect(SERVICE).toContain("{ message: 'User not found' }");
    expect(SERVICE).toContain("ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE");
    expect(SERVICE).not.toContain("requireObjectId(");
    // The same month and environment as the withdrawal waiver.
    expect(SERVICE).toContain("resolveGoGoPassBenefitMonth(");
    expect(SERVICE).toContain("resolveGoGoPassBenefitEnvironment(");
    expect(SERVICE).toContain("isGoGoPassBillingLedgerEnabled(");
    expect(SERVICE).toContain("adminV2GoGoPassNetPoints(");
    expect(SERVICE).toContain("adminV2MemberName(");
    for (const name of [
      "ADMIN_V2_GOGOPASS_QUERY_MESSAGE",
      "ADMIN_V2_GOGOPASS_STATUS_MESSAGE",
      "ADMIN_V2_GOGOPASS_QUERY_MAX_LENGTH",
      "ADMIN_V2_GOGOPASS_MAX_PAGE",
      "ADMIN_V2_GOGOPASS_MAX_LIMIT",
    ]) {
      expect(QUERY, name).toContain(name);
    }
  });

  it("the mock summary, list and member use the contract's keys", async () => {
    const summary = await call("GET", "admin/gogopass");
    expect(summary.status).toBe(200);
    expectShape(
      summary.body,
      fields(CONTRACT, "AdminV2GoGoPassSummaryResponse"),
      "summary",
    );
    const summaryBody = summary.body as {
      benefits: unknown;
      feesWaived: unknown;
    };
    expectShape(
      summaryBody.benefits,
      fields(CONTRACT, "AdminV2GoGoPassBenefits"),
      "benefits",
    );
    expectShape(
      summaryBody.feesWaived,
      fields(CONTRACT, "AdminV2GoGoPassMoney"),
      "fees",
    );
    const list = await call("GET", "admin/gogopass/members");
    expect(list.status).toBe(200);
    expectShape(
      list.body,
      fields(CONTRACT, "AdminV2GoGoPassMembersResponse"),
      "list",
    );
    const listBody = list.body as { data: unknown[]; meta: unknown };
    expectShape(
      listBody.meta,
      fields(CONTRACT, "AdminV2GoGoPassMembersMeta"),
      "meta",
    );
    expectShape(
      listBody.data[0],
      fields(CONTRACT, "AdminV2GoGoPassMember"),
      "row",
    );
    expectShape(
      (listBody.data[0] as { memberName: unknown }).memberName,
      fields(SHARED, "AdminV2MemberName"),
      "name",
    );
    const one = await call("GET", "admin/gogopass/members/u1");
    expect(one.status).toBe(200);
    expectShape(
      one.body,
      fields(CONTRACT, "AdminV2GoGoPassMemberResponse"),
      "member",
    );
  });

  it("empty, refused and could not load stay on the contract's routes", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_V2_MOCK",
      "gogopass-summary:empty,gogopass-members:empty",
    );
    const summary = await call("GET", "admin/gogopass");
    expectShape(
      summary.body,
      fields(CONTRACT, "AdminV2GoGoPassSummaryResponse"),
      "empty summary",
    );
    const list = await call("GET", "admin/gogopass/members");
    expectShape(
      list.body,
      fields(CONTRACT, "AdminV2GoGoPassMembersResponse"),
      "empty list",
    );
    expect((list.body as { data: unknown[] }).data).toEqual([]);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const [method, path] of SLICE_3_ROUTES) {
      const { status, body } = await call(method, path);
      expect(status, path).toBe(403);
      expect(body).toEqual({
        statusCode: 403,
        message: FORBIDDEN,
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path] of SLICE_3_ROUTES) {
      const { status, body } = await call(method, path);
      expect(status, path).toBe(500);
      expect((body as { message: string }).message).toBe(
        "Internal server error",
      );
    }
  });
});
