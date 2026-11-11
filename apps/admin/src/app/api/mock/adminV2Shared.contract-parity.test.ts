import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ADMIN_V2_ACTIVITY_PATH,
  ADMIN_V2_FEATURE_KEYS,
  ADMIN_V2_FEATURE_STATUS_PATH,
  ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_LOOKUP_MEMBER_MATCHES,
  ADMIN_V2_LOOKUP_PATH,
  ADMIN_V2_LOOKUP_RECORD_KINDS,
  ADMIN_V2_LOOKUP_RECORD_MATCHES,
  ADMIN_V2_MEMBER_LOOKUP_PATH,
  ADMIN_V2_PRODUCT_ACCESS_PRODUCTS,
  ADMIN_V2_SUMMARY_PATHS,
  adminV2QuestLiveScoringPath,
} from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #4375: the admin redesign v2 mock answers the routes typed in
 * `packages/contracts/src/admin-v2-shared.ts` in exactly the contract's shape.
 * The contract is parsed from source (`apps/admin` does not depend on the
 * API); the sanity checks make a rename fail here instead of silently
 * matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const CONTRACT = readFileSync(
  resolve(REPO_ROOT, "packages/contracts/src/admin-v2-shared.ts"),
  "utf8",
);

type Fields = { required: string[]; optional: string[] };
type Obj = Record<string, unknown>;

function fields(source: string, name: string): Fields {
  const block = source.match(
    new RegExp(`export interface ${name}(?:<[^>]*>)? \\{([\\s\\S]*?)\\n\\}`),
  );
  expect(block, `${name} not found in the contract`).toBeTruthy();
  const required: string[] = [];
  const optional: string[] = [];
  for (const m of block![1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm)) {
    (m[2] ? optional : required).push(m[1]);
  }
  return { required: required.sort(), optional: optional.sort() };
}

function expectShape(value: unknown, f: Fields, label: string) {
  expect(
    typeof value === "object" && value !== null && !Array.isArray(value),
    label,
  ).toBe(true);
  const keys = Object.keys(value as object);
  for (const key of f.required)
    expect(keys, `${label} lacks ${key}`).toContain(key);
  for (const key of keys)
    expect(
      [...f.required, ...f.optional],
      `${label} has extra ${key}`,
    ).toContain(key);
}

async function call(path: string, query: Record<string, string> = {}) {
  return handleMockApiRequest({
    method: "GET",
    path: path.split("/").filter(Boolean),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "super_admin",
  });
}

type SummaryRoute = [
  keyof typeof ADMIN_V2_SUMMARY_PATHS,
  string,
  string | null,
];

/** Each summary route, its summary interface, and its named counts interface if it has one. */
const SUMMARY_ROUTES: SummaryRoute[] = [
  [
    "customerInbox",
    "AdminV2CustomerInboxSummary",
    "AdminV2CustomerInboxCounts",
  ],
  [
    "referralPayouts",
    "AdminV2ReferralPayoutsSummary",
    "AdminV2ReferralPayoutsCounts",
  ],
  [
    "conversions",
    "AdminV2ConversionListSummary",
    "AdminV2ConversionListCounts",
  ],
  [
    "myCashbackUsers",
    "AdminV2MyCashbackUsersSummary",
    "AdminV2MyCashbackUsersCounts",
  ],
  ["creditScores", "AdminV2CreditScoresSummary", null],
  ["membership", "AdminV2MembershipSummary", "AdminV2MembershipCounts"],
  ["productAccess", "AdminV2ProductAccessSummary", null],
  ["categories", "AdminV2CategoriesSummary", null],
  ["feeCoupons", "AdminV2FeeCouponsSummary", "AdminV2FeeCouponsCounts"],
  ["markets", "AdminV2MarketsSummary", null],
  ["rewards", "AdminV2RewardsSummary", null],
];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("admin v2 shared mock matches the contract (#4375)", () => {
  it("parses the contract's required and optional fields", () => {
    expect(fields(CONTRACT, "AdminV2ActivityEvent").required).toContain(
      "changes",
    );
    expect(fields(CONTRACT, "AdminV2ActivityEvent").optional).toContain(
      "actor_id",
    );
    expect(fields(CONTRACT, "AdminV2SummaryResponse").required).toEqual([
      "summary",
    ]);
    expect(fields(CONTRACT, "AdminV2RewardsItemCounts").required).toContain(
      "members_this_month",
    );
    expect(fields(CONTRACT, "AdminV2RewardsItemTotals").required).toContain(
      "untyped_this_year",
    );
  });

  it("page 27 has no summary: its free-trial frame shows Not available, decided 1 Nov 2026 (#4361)", async () => {
    // Owner question 5, option A: subscription records carry no trial marker
    // and no code creates them, so no route is built and nothing names one.
    const page27Path = "/admin/subscription/subscriptions/summary";
    expect(Object.keys(ADMIN_V2_SUMMARY_PATHS)).not.toContain("subscriptions");
    expect(Object.values(ADMIN_V2_SUMMARY_PATHS)).not.toContain(page27Path);
    expect(CONTRACT).not.toMatch(/\bAdminV2Subscriptions(?:Counts|Summary)\b/);
    expect(CONTRACT).not.toMatch(/\bfree_trial\b/);

    const docs = [
      ...CONTRACT.matchAll(
        /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\nexport const ADMIN_V2_SUMMARY_PATHS = \{/g,
      ),
    ];
    expect(docs).toHaveLength(1);
    const doc = docs[0][1].replace(/\n \* ?/g, " ");
    expect(doc).toContain("Page 27 (Subscription) has no summary and no route");
    expect(doc).toContain('"On a free trial" frame shows "Not available"');
    expect(doc).toContain("decided 1 Nov 2026, owner question 5, option A");

    const r = await call(page27Path);
    expect(r.status).toBe(404);
    expect(r.body).not.toHaveProperty("summary");
  });

  it.each(SUMMARY_ROUTES)(
    "%s summary answers { summary: { counts, totals, items, asOf } }",
    async (route, summaryName, countsName) => {
      const r = await call(ADMIN_V2_SUMMARY_PATHS[route]);
      expect(r.status).toBe(200);
      expectShape(
        r.body,
        fields(
          CONTRACT,
          route === "customerInbox"
            ? "AdminV2CustomerInboxSummaryResponse"
            : "AdminV2SummaryResponse",
        ),
        `${route} body`,
      );
      if (route === "customerInbox") {
        expect((r.body as { in_app_enabled?: unknown }).in_app_enabled).toBe(
          true,
        );
      }
      const summary = (r.body as { summary: Obj }).summary;
      expectShape(summary, fields(CONTRACT, summaryName), `${route} summary`);
      expect(Object.keys(summary).sort()).toEqual([
        "asOf",
        "counts",
        "items",
        "totals",
      ]);
      expect(Number.isNaN(Date.parse(String(summary.asOf)))).toBe(false);

      const counts = summary.counts as Obj;
      if (countsName) {
        expectShape(counts, fields(CONTRACT, countsName), `${route} counts`);
      } else if (
        route === "productAccess" ||
        route === "categories" ||
        route === "markets" ||
        route === "rewards"
      ) {
        expect(counts, `${route} counts`).toEqual({});
      } else {
        for (const [key, value] of Object.entries(counts))
          expect(typeof value, `${route} counts.${key}`).toBe("number");
      }

      const totals = summary.totals as Obj;
      if (route === "referralPayouts") {
        expectShape(
          totals,
          fields(CONTRACT, "AdminV2ReferralPayoutsTotals"),
          `${route} totals`,
        );
        expectShape(
          totals.paid,
          fields(CONTRACT, "AdminV2MoneyTotal"),
          `${route} totals.paid`,
        );
      } else if (route === "feeCoupons") {
        expectShape(
          totals,
          fields(CONTRACT, "AdminV2FeeCouponsTotals"),
          `${route} totals`,
        );
        expectShape(
          totals.waived_this_month,
          fields(CONTRACT, "AdminV2MoneyTotal"),
          `${route} totals.waived_this_month`,
        );
      } else {
        expect(totals, `${route} totals`).toEqual({});
      }

      const items = summary.items as Record<string, Obj>;
      if (route === "productAccess") {
        expect(Object.keys(items).sort()).toEqual(
          [...ADMIN_V2_PRODUCT_ACCESS_PRODUCTS].sort(),
        );
        for (const item of Object.values(items)) {
          expectShape(
            item,
            fields(CONTRACT, "AdminV2ProductAccessSummaryItem"),
            `${route} item`,
          );
          expectShape(
            item.counts,
            fields(CONTRACT, "AdminV2ProductAccessItemCounts"),
            `${route} item.counts`,
          );
        }
      } else if (route === "categories") {
        expect(Object.keys(items).length).toBeGreaterThan(0);
        for (const item of Object.values(items)) {
          expectShape(
            item,
            fields(CONTRACT, "AdminV2CategorySummaryItem"),
            `${route} item`,
          );
          expectShape(
            item.counts,
            fields(CONTRACT, "AdminV2CategoryItemCounts"),
            `${route} item.counts`,
          );
        }
      } else if (route === "feeCoupons") {
        expect(Object.keys(items).length).toBeGreaterThan(0);
        for (const item of Object.values(items)) {
          expectShape(
            item,
            fields(CONTRACT, "AdminV2FeeCouponSummaryItem"),
            `${route} item`,
          );
          expectShape(
            item.counts,
            fields(CONTRACT, "AdminV2FeeCouponItemCounts"),
            `${route} item.counts`,
          );
          expectShape(
            item.totals,
            fields(CONTRACT, "AdminV2FeeCouponItemTotals"),
            `${route} item.totals`,
          );
          expectShape(
            (item.totals as Obj).waived,
            fields(CONTRACT, "AdminV2MoneyTotal"),
            `${route} item.totals.waived`,
          );
        }
      } else if (route === "markets") {
        expect(Object.keys(items).length).toBeGreaterThan(0);
        for (const item of Object.values(items)) {
          expectShape(
            item,
            fields(CONTRACT, "AdminV2MarketSummaryItem"),
            `${route} item`,
          );
          expectShape(
            item.counts,
            fields(CONTRACT, "AdminV2MarketItemCounts"),
            `${route} item.counts`,
          );
        }
      } else if (route === "referralPayouts") {
        // #4361: one item per currency other than THB, A to Z; each total in
        // its item's currency.
        expect(
          fields(CONTRACT, "AdminV2ReferralPayoutsSummaryItem").required,
        ).toEqual(["counts", "totals"]);
        expect(Object.keys(items)).not.toContain("THB");
        expect(Object.keys(items)).toEqual(Object.keys(items).sort());
        for (const [currency, item] of Object.entries(items)) {
          expectShape(
            item,
            fields(CONTRACT, "AdminV2ReferralPayoutsSummaryItem"),
            `${route} item`,
          );
          expectShape(
            item.counts,
            fields(CONTRACT, "AdminV2ReferralPayoutsItemCounts"),
            `${route} item.counts`,
          );
          expectShape(
            item.totals,
            fields(CONTRACT, "AdminV2ReferralPayoutsItemTotals"),
            `${route} item.totals`,
          );
          const paid = (item.totals as Obj).paid as Obj;
          expectShape(
            paid,
            fields(CONTRACT, "AdminV2MoneyTotal"),
            `${route} item.totals.paid`,
          );
          expect(paid.currency, `${route} ${currency} paid`).toBe(currency);
        }
      } else if (route === "rewards") {
        // #4177: one item per currency, THB always; each total in its item's currency.
        expect(Object.keys(items)).toContain("THB");
        for (const [currency, item] of Object.entries(items)) {
          expectShape(
            item,
            fields(CONTRACT, "AdminV2RewardsSummaryItem"),
            `${route} item`,
          );
          expectShape(
            item.counts,
            fields(CONTRACT, "AdminV2RewardsItemCounts"),
            `${route} item.counts`,
          );
          expectShape(
            item.totals,
            fields(CONTRACT, "AdminV2RewardsItemTotals"),
            `${route} item.totals`,
          );
          for (const [key, total] of Object.entries(item.totals as Obj)) {
            expectShape(
              total,
              fields(CONTRACT, "AdminV2MoneyTotal"),
              `${route} item.totals.${key}`,
            );
            expect((total as Obj).currency, `${route} ${currency} ${key}`).toBe(
              currency,
            );
          }
        }
      } else {
        expect(items, `${route} items`).toEqual({});
      }
    },
  );

  it("lets the membership paid count be null, and the mock draws it so (#4361)", async () => {
    const blocks = CONTRACT.match(
      /export interface AdminV2MembershipCounts \{[\s\S]*?\n\}/g,
    );
    expect(blocks).toHaveLength(1);
    const block = blocks![0];
    expect(
      block.match(/^ {2}paid_this_month: number \| null;$/gm),
    ).toHaveLength(1);
    expect(block.match(/^ {2}left_this_month: number;$/gm)).toHaveLength(1);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "membership-summary:unrecorded");
    const r = await call(ADMIN_V2_SUMMARY_PATHS.membership);
    expect(r.status).toBe(200);
    const counts = (r.body as { summary: { counts: Obj } }).summary.counts;
    expectShape(
      counts,
      fields(CONTRACT, "AdminV2MembershipCounts"),
      "membership counts",
    );
    expect(counts.paid_this_month).toBeNull();
    expect(typeof counts.left_this_month).toBe("number");
  });

  it("activity events and their changes answer the contract, reads included", async () => {
    const r = await call(ADMIN_V2_ACTIVITY_PATH, {
      include_reads: "true",
      limit: "100",
    });
    expect(r.status).toBe(200);
    expectShape(
      r.body,
      fields(CONTRACT, "AdminV2ActivityListResponse"),
      "activity body",
    );
    const events = (r.body as { data: Obj[] }).data;
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expectShape(
        event,
        fields(CONTRACT, "AdminV2ActivityEvent"),
        `event ${String(event._id)}`,
      );
      for (const change of event.changes as Obj[])
        expectShape(
          change,
          fields(CONTRACT, "AdminV2ActivityChange"),
          `change of ${String(event._id)}`,
        );
    }
  });

  it("feature status answers the contract in the contract's key order", async () => {
    const r = await call(ADMIN_V2_FEATURE_STATUS_PATH);
    expect(r.status).toBe(200);
    expectShape(
      r.body,
      fields(CONTRACT, "AdminV2FeatureStatusResponse"),
      "feature-status body",
    );
    const features = (r.body as { features: Obj[] }).features;
    for (const feature of features)
      expectShape(
        feature,
        fields(CONTRACT, "AdminV2FeatureStatus"),
        `feature ${String(feature.key)}`,
      );
    expect(features.map((f) => f.key)).toEqual([...ADMIN_V2_FEATURE_KEYS]);
  });

  it("member lookup answers the contract, with the name as a MemberName", async () => {
    const r = await call(ADMIN_V2_MEMBER_LOOKUP_PATH, {
      q: "nok@example.com",
    });
    expect(r.status).toBe(200);
    expectShape(
      r.body,
      fields(CONTRACT, "AdminV2MemberLookupResponse"),
      "lookup body",
    );
    const member = (r.body as { member: Obj }).member;
    expectShape(member, fields(CONTRACT, "AdminV2MemberLookupHit"), "member");
    expectShape(
      member.name,
      fields(CONTRACT, "AdminV2MemberName"),
      "member.name",
    );
  });

  describe("palette lookup, POST /admin/lookup (#5796)", () => {
    const lookup = (body: unknown, role = "super_admin") =>
      handleMockApiRequest({
        method: "POST",
        path: ADMIN_V2_LOOKUP_PATH.split("/").filter(Boolean),
        searchParams: new URLSearchParams(),
        body,
        role,
      });

    it("parses the lookup's fields from the contract", () => {
      expect(fields(CONTRACT, "AdminV2LookupResponse").required).toEqual([
        "members",
        "membersMore",
        "orderNumbersUnavailable",
        "records",
        "recordsMore",
      ]);
      expect(fields(CONTRACT, "AdminV2LookupMember").required).toContain(
        "maskedPhone",
      );
      expect(fields(CONTRACT, "AdminV2LookupRecord").required).toContain(
        "orderNumber",
      );
    });

    it("members and records answer the contract, the name as a MemberName, every enum in its list", async () => {
      const found = [
        await lookup({ q: "somchai" }),
        await lookup({ q: "noname" }),
        await lookup({ q: "LZD-555" }),
        await lookup({ q: "665f0c0ffee00000000000d1" }),
        await lookup({ q: "665f0c0ffee00000000000e1" }),
      ];
      const members: Obj[] = [];
      const records: Obj[] = [];
      for (const r of found) {
        expect(r.status).toBe(200);
        expectShape(
          r.body,
          fields(CONTRACT, "AdminV2LookupResponse"),
          "lookup body",
        );
        const body = r.body as { members: Obj[]; records: Obj[] };
        members.push(...body.members);
        records.push(...body.records);
      }
      expect(members.length).toBeGreaterThanOrEqual(2);
      expect(new Set(records.map((record) => record.kind))).toEqual(
        new Set(ADMIN_V2_LOOKUP_RECORD_KINDS),
      );
      for (const member of members) {
        expectShape(member, fields(CONTRACT, "AdminV2LookupMember"), "member");
        expectShape(
          member.name,
          fields(CONTRACT, "AdminV2MemberName"),
          "member.name",
        );
        expect(ADMIN_V2_LOOKUP_MEMBER_MATCHES).toContain(member.matchedBy);
      }
      for (const record of records) {
        expectShape(record, fields(CONTRACT, "AdminV2LookupRecord"), "record");
        expect(ADMIN_V2_LOOKUP_RECORD_KINDS).toContain(record.kind);
        expect(ADMIN_V2_LOOKUP_RECORD_MATCHES).toContain(record.matchedBy);
      }
    });

    it("refuses as the API does: the 400 envelope, the 403 body and the drawn 500", async () => {
      for (const body of [{ q: "ab" }, { q: "somchai", limit: 5 }]) {
        const r = await lookup(body);
        expect(r.status).toBe(400);
        expectShape(
          r.body,
          fields(CONTRACT, "AdminV2SharedErrorBody"),
          "400 body",
        );
        expect((r.body as Obj).error).toBeUndefined();
      }
      expect((await lookup({ q: "ab" })).body).toMatchObject({
        message: ADMIN_V2_LOOKUP_INVALID_MESSAGE,
        path: ADMIN_V2_LOOKUP_PATH,
      });
      vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "admin-lookup:refused");
      const refused = await lookup({ q: "somchai" });
      expect(refused.status).toBe(403);
      expectShape(
        refused.body,
        fields(CONTRACT, "AdminV2SharedErrorBody"),
        "403 body",
      );
      vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "admin-lookup:error");
      const failed = await lookup({ q: "somchai" });
      expect(failed.status).toBe(500);
      expect((failed.body as Obj).message).toBe("Internal server error");
    });

    it("a viewer reaches the lookup through the whole mock, past the write gate", async () => {
      expect((await lookup({ q: "somchai" }, "viewer")).status).toBe(200);
    });
  });

  it("quest live scoring answers the contract", async () => {
    const r = await call(adminV2QuestLiveScoringPath("q_live"));
    expect(r.status).toBe(200);
    expectShape(
      r.body,
      fields(CONTRACT, "AdminV2QuestLiveScoring"),
      "live scoring body",
    );
  });

  describe("error bodies on all 15 routes", () => {
    const ROUTES: { path: string; query?: Record<string, string> }[] = [
      ...Object.values(ADMIN_V2_SUMMARY_PATHS).map((path) => ({ path })),
      { path: ADMIN_V2_ACTIVITY_PATH },
      { path: ADMIN_V2_FEATURE_STATUS_PATH },
      { path: ADMIN_V2_MEMBER_LOOKUP_PATH, query: { q: "nok@example.com" } },
      { path: adminV2QuestLiveScoringPath("q_live") },
    ];

    it("every route refuses with a 403 body in the contract's shape", async () => {
      expect(ROUTES).toHaveLength(15);
      vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
      for (const route of ROUTES) {
        const r = await call(route.path, route.query);
        expect(r.status, route.path).toBe(403);
        expectShape(
          r.body,
          fields(CONTRACT, "AdminV2SharedErrorBody"),
          route.path,
        );
        expect((r.body as Obj).statusCode, route.path).toBe(403);
        expect(typeof (r.body as Obj).message, route.path).toBe("string");
      }
    });

    it("every route answers 500 with the drawn error body", async () => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
      for (const route of ROUTES) {
        const r = await call(route.path, route.query);
        expect(r.status, route.path).toBe(500);
        expectShape(
          r.body,
          fields(CONTRACT, "AdminV2SharedErrorBody"),
          route.path,
        );
        expect((r.body as Obj).message, route.path).toBe(
          "Internal server error",
        );
      }
    });

    it("validation 400s answer the API's envelope: one string message, no error key", async () => {
      const limit = await call("admin/activity", { limit: "500" });
      const lookup = await call(ADMIN_V2_MEMBER_LOOKUP_PATH, { q: "" });
      for (const r of [limit, lookup]) {
        expect(r.status).toBe(400);
        expectShape(
          r.body,
          fields(CONTRACT, "AdminV2SharedErrorBody"),
          "400 body",
        );
        expect(typeof (r.body as Obj).message).toBe("string");
        expect((r.body as Obj).error).toBeUndefined();
      }
    });
  });
});
