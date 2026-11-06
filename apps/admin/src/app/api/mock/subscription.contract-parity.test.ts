import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";
import { SUBSCRIPTION_STATUSES } from "@/types/adminModules";

/**
 * #5286: Members › Subscription. The mock serves plans, the list, one
 * subscription and the stats in the Nest API's own shapes, and the typed
 * client sends only what the API's DTOs accept (the global ValidationPipe has
 * `forbidNonWhitelisted: true`, so one unknown field is a 400). The API's
 * schemas, populate selections, DTOs and status list are parsed from source
 * (`apps/admin` does not depend on `apps/api`); the sanity checks make a
 * rename fail here instead of silently matching nothing.
 */

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({ default: http }));

import {
  getSubscriptionDetail,
  getSubscriptionPlans,
  getSubscriptionStats,
  getSubscriptions,
  postSubscriptionPlan,
  putSubscriptionPlan,
} from "@/lib/api/adminModulesApi";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const API_DIR = "apps/api/src/admin/subscriptions";

function apiSource(file: string): string {
  return readFileSync(resolve(REPO_ROOT, API_DIR, file), "utf8");
}

/** The `@Prop` fields of one schema class, plus the timestamps it keeps. */
function schemaFields(file: string): string[] {
  const source = apiSource(file);
  const props = [...source.matchAll(/@Prop\([\s\S]*?\)\s*\n\s*([a-z_]+):/g)];
  const timestamps = /@Schema\(\{\s*timestamps:\s*true\s*\}\)/.test(source)
    ? ["createdAt", "updatedAt"]
    : [];
  return [...props.map((m) => m[1]), ...timestamps];
}

/** One method's body in the service, from its name to the next method. */
function serviceMethod(name: string, next: string): string {
  const source = apiSource("subscriptions.service.ts");
  const start = source.indexOf(`async ${name}(`);
  const end = source.indexOf(`async ${next}(`, start);
  expect(start, `${name} not found in the service`).toBeGreaterThan(-1);
  expect(end, `${next} not found after ${name}`).toBeGreaterThan(start);
  return source.slice(start, end);
}

/** The fields one `.populate(path, '…')` call selects, `_id` first. */
function populated(body: string, path: string): string[] {
  const match = body.match(
    new RegExp(`\\.populate\\(\\s*'${path}',\\s*'([^']+)'`),
  );
  expect(match, `populate('${path}') not found`).toBeTruthy();
  return ["_id", ...match![1].split(/\s+/)];
}

type DtoField = { name: string; optional: boolean };

function dtoFields(className: string): DtoField[] {
  const block = apiSource("dto/subscription.dto.ts").match(
    new RegExp(`export class ${className} \\{([\\s\\S]*?)\\n\\}`),
  );
  expect(block, `${className} not found in the DTOs`).toBeTruthy();
  return [...block![1].matchAll(/^\s{2}([a-zA-Z_]+)(\?)?:/gm)].map((m) => ({
    name: m[1],
    optional: m[2] === "?",
  }));
}

function names(fields: DtoField[]): string[] {
  return fields.map((field) => field.name);
}

function apiBillingCycles(): string[] {
  const match = apiSource("dto/subscription.dto.ts").match(
    /@IsIn\(\[([^\]]+)\]\)\s*\n\s*billing_cycle: string;/,
  );
  expect(match, "billing_cycle @IsIn not found").toBeTruthy();
  return [...match![1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
}

function apiStatuses(): string[] {
  const match = serviceMethod("getSubscriptions", "getDetail").match(
    /query\.status,\s*\[([^\]]+)\]/,
  );
  expect(match, "the list's status list not found").toBeTruthy();
  return [...match![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

const sorted = (values: readonly string[]) => [...values].sort();

function mock(method: string, path: string, query = {}, body?: unknown) {
  const result = tryMockAdminFeaturesRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
  });
  expect(result, `${method} ${path} is not mocked`).toBeTruthy();
  expect(result!.status).toBe(200);
  return result!.body;
}

type Row = Record<string, unknown>;

function mockPlans(): Row[] {
  return mock("GET", "admin/subscription/plans") as Row[];
}

function mockList(query: Record<string, string> = {}) {
  return mock("GET", "admin/subscription/subscriptions", query) as {
    data: Row[];
    meta: Record<string, number>;
  };
}

/** Route the typed client to the mock, as mock mode does. */
function clientOnMock() {
  const route =
    (method: string) =>
    async (
      url: string,
      bodyOrConfig?: unknown,
      config?: { params?: URLSearchParams },
    ) => {
      const isRead = method === "GET" || method === "DELETE";
      const params = isRead
        ? (bodyOrConfig as { params?: URLSearchParams } | undefined)?.params
        : config?.params;
      const result = tryMockAdminFeaturesRequest({
        method,
        path: url.replace(/^\//, "").split("/"),
        searchParams: params ?? new URLSearchParams(),
        body: isRead ? undefined : bodyOrConfig,
      });
      if (!result || result.status !== 200) throw result;
      return { data: result.body };
    };
  http.get.mockImplementation(route("GET"));
  http.post.mockImplementation(route("POST"));
  http.put.mockImplementation(route("PUT"));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the API's subscription contract, read from source", () => {
  it("parses the schemas, populate selections, DTOs and statuses", () => {
    expect(schemaFields("schemas/subscription-plan.schema.ts")).toEqual(
      expect.arrayContaining(["billing_cycle", "trial_days", "is_active"]),
    );
    expect(schemaFields("schemas/subscription.schema.ts")).toEqual(
      expect.arrayContaining(["user_id", "plan_id", "current_period_end"]),
    );
    expect(names(dtoFields("CreateSubscriptionPlanDto"))).toContain(
      "billing_cycle",
    );
    expect(names(dtoFields("SubscriptionQueryDto"))).toContain("planId");
    expect(apiBillingCycles()).toContain("yearly");
    expect(apiStatuses()).toContain("expired");
    // The plan read adds the market-scoped subscriber count.
    expect(serviceMethod("getPlans", "membersInScope")).toContain(
      "subscriber_count",
    );
  });

  it("the admin's statuses are exactly the ones the API stores and filters by", () => {
    expect([...SUBSCRIPTION_STATUSES]).toEqual(apiStatuses());
  });
});

describe("the subscription mock serves the API's shapes (#5286)", () => {
  it("GET plans: a bare list, each plan with exactly the API's fields and subscriber_count", () => {
    const plans = mockPlans();
    expect(Array.isArray(plans)).toBe(true);
    expect(plans.length).toBeGreaterThan(0);
    const fields = sorted([
      "_id",
      ...schemaFields("schemas/subscription-plan.schema.ts"),
      "subscriber_count",
    ]);
    const cycles = apiBillingCycles();
    for (const plan of plans) {
      expect(sorted(Object.keys(plan))).toEqual(fields);
      expect(cycles).toContain(plan.billing_cycle);
      expect(Array.isArray(plan.features)).toBe(true);
      expect(typeof plan.is_active).toBe("boolean");
      expect(Number.isInteger(plan.subscriber_count)).toBe(true);
    }
    // Cheapest first, as the API sorts them.
    const prices = plans.map((plan) => Number(plan.price));
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });

  it("subscriber_count is the active subscriptions on each plan", () => {
    for (const plan of mockPlans()) {
      const active = mockList({
        planId: String(plan._id),
        status: "active",
        limit: "100",
      });
      expect(plan.subscriber_count).toBe(active.meta.total);
    }
  });

  it("GET subscriptions: rows with the API's fields, user_id and plan_id populated as the list selects", () => {
    const list = serviceMethod("getSubscriptions", "getDetail");
    const page = mockList({ limit: "100" });
    expect(page.data.length).toBeGreaterThan(0);
    expect(sorted(Object.keys(page.meta))).toEqual(
      sorted(["total", "page", "limit", "totalPages"]),
    );
    const fields = sorted([
      "_id",
      ...schemaFields("schemas/subscription.schema.ts"),
    ]);
    const statuses = apiStatuses();
    for (const row of page.data) {
      expect(sorted(Object.keys(row))).toEqual(fields);
      expect(sorted(Object.keys(row.user_id as Row))).toEqual(
        sorted(populated(list, "user_id")),
      );
      expect(sorted(Object.keys(row.plan_id as Row))).toEqual(
        sorted(populated(list, "plan_id")),
      );
      expect(statuses).toContain(row.status);
    }
    // Every stored status shows up, so each one is drawn somewhere.
    expect(
      sorted([...new Set(page.data.map((row) => String(row.status)))]),
    ).toEqual(sorted(statuses));
  });

  it("GET subscriptions: filters by planId and status, as the query DTO names them", () => {
    const plans = mockPlans();
    const perPlan = plans.map(
      (plan) => mockList({ planId: String(plan._id), limit: "1" }).meta.total,
    );
    expect(perPlan.reduce((total, count) => total + count, 0)).toBe(
      mockList({ limit: "1" }).meta.total,
    );
    const onPlan = mockList({ planId: String(plans[0]._id), limit: "100" });
    expect(onPlan.meta.total).toBeGreaterThan(0);
    expect(
      onPlan.data.every((row) => (row.plan_id as Row)._id === plans[0]._id),
    ).toBe(true);
    for (const status of apiStatuses()) {
      const page = mockList({ status, limit: "100" });
      expect(page.data.every((row) => row.status === status)).toBe(true);
    }
  });

  it("GET subscriptions: filters by userId, as the query DTO names it, and the search never matches an ID (#5514)", () => {
    expect(names(dtoFields("SubscriptionQueryDto"))).toContain("userId");
    expect(serviceMethod("getSubscriptions", "getDetail")).toContain(
      "query.userId",
    );
    const all = mockList({ limit: "100" }).data;
    const memberOf = (row: Row) => String((row.user_id as Row)._id);
    const member = memberOf(all[0]);
    const mine = mockList({ userId: member, limit: "100" });
    expect(mine.meta.total).toBe(
      all.filter((row) => memberOf(row) === member).length,
    );
    expect(mine.data.every((row) => memberOf(row) === member)).toBe(true);
    // The API's search reads only email and username.
    for (const row of mockList({ search: member, limit: "100" }).data) {
      const user = row.user_id as Row;
      expect(
        `${String(user.email)} ${String(user.username)}`.toLowerCase(),
      ).toContain(member.toLowerCase());
    }
  });

  it("GET subscriptions/:id: populated as getDetail selects", () => {
    const detail = serviceMethod("getDetail", "performAction");
    const [first] = mockList().data;
    const row = mock(
      "GET",
      `admin/subscription/subscriptions/${String(first._id)}`,
    ) as Row;
    expect(sorted(Object.keys(row))).toEqual(
      sorted(["_id", ...schemaFields("schemas/subscription.schema.ts")]),
    );
    expect(sorted(Object.keys(row.user_id as Row))).toEqual(
      sorted(populated(detail, "user_id")),
    );
    expect(sorted(Object.keys(row.plan_id as Row))).toEqual(
      sorted(populated(detail, "plan_id")),
    );
  });

  it("GET stats: counts by stored status and the active plans' value", () => {
    const stats = mock("GET", "admin/subscription/stats") as Row;
    expect(sorted(Object.keys(stats))).toEqual(["by_status", "total_revenue"]);
    const byStatus = stats.by_status as Record<string, number>;
    for (const status of Object.keys(byStatus)) {
      expect(apiStatuses()).toContain(status);
      expect(byStatus[status]).toBe(
        mockList({ status, limit: "1" }).meta.total,
      );
    }
    expect(typeof stats.total_revenue).toBe("number");
  });
});

describe("the typed client sends only what the API's DTOs accept (#5286)", () => {
  it("a plan add sends the create DTO's fields in snake_case, every required one present", async () => {
    http.post.mockResolvedValue({ data: {} });
    await postSubscriptionPlan({
      name: "Pro",
      description: "Every month",
      price: 79,
      billingCycle: "annual",
      trialDays: 7,
      status: "inactive",
    });
    const body = http.post.mock.calls[0][1] as Row;
    const create = dtoFields("CreateSubscriptionPlanDto");
    expect(names(create)).toEqual(expect.arrayContaining(Object.keys(body)));
    for (const field of create.filter((f) => !f.optional)) {
      expect(body).toHaveProperty(field.name);
    }
    expect(body).toEqual({
      name: "Pro",
      description: "Every month",
      price: 79,
      billing_cycle: "yearly",
      trial_days: 7,
      is_active: false,
    });
    expect(apiBillingCycles()).toContain(body.billing_cycle);
  });

  it("a plan edit sends only the update DTO's fields, even from a whole plan as read", async () => {
    http.put.mockResolvedValue({ data: {} });
    // A caller that spreads a plan as read: id, status, subscriberCount and
    // anything else the read carried must never reach the API.
    const asRead = {
      id: "6720f0c2a1b2c3d4e5f60718",
      name: "Pro",
      description: "Every month",
      price: 79,
      currency: "THB",
      billingCycle: "monthly",
      features: ["cashback"],
      trialDays: 7,
      status: "active",
      subscriberCount: 12,
      gracePeriodDays: 3,
    } as unknown as Parameters<typeof putSubscriptionPlan>[1];
    await putSubscriptionPlan("6720f0c2a1b2c3d4e5f60718", asRead);
    const [url, body] = http.put.mock.calls[0] as [string, Row];
    expect(url).toBe("/admin/subscription/plans/6720f0c2a1b2c3d4e5f60718");
    expect(names(dtoFields("UpdateSubscriptionPlanDto"))).toEqual(
      expect.arrayContaining(Object.keys(body)),
    );
    expect(body).toEqual({
      name: "Pro",
      description: "Every month",
      price: 79,
      currency: "THB",
      billing_cycle: "monthly",
      features: ["cashback"],
      trial_days: 7,
      is_active: true,
    });
  });

  it("an edit of one field sends that field alone", async () => {
    http.put.mockResolvedValue({ data: {} });
    await putSubscriptionPlan("p1", { status: "inactive" });
    expect(http.put.mock.calls[0][1]).toEqual({ is_active: false });
  });

  it("the list sends only the query DTO's fields: planId and userId, never plan or autoRenew", async () => {
    http.get.mockResolvedValue({ data: { data: [], meta: {} } });
    await getSubscriptions({
      page: 2,
      limit: 10,
      search: "somchai",
      status: "paused",
      planId: "6720f0c2a1b2c3d4e5f60718",
      userId: "64f2a1c9e3b07d5a1c2e9f40",
    });
    const params = (http.get.mock.calls[0][1] as { params: URLSearchParams })
      .params;
    const sent = [...params.keys()];
    expect(names(dtoFields("SubscriptionQueryDto"))).toEqual(
      expect.arrayContaining(sent),
    );
    expect(Object.fromEntries(params)).toEqual({
      page: "2",
      limit: "10",
      search: "somchai",
      status: "paused",
      planId: "6720f0c2a1b2c3d4e5f60718",
      userId: "64f2a1c9e3b07d5a1c2e9f40",
    });
  });
});

describe("the typed client reads the mock with no blank field (#5286)", () => {
  it("plans, rows, one subscription and the stats map in full", async () => {
    clientOnMock();

    const plans = await getSubscriptionPlans();
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      expect(plan.id).not.toBe("");
      expect(plan.name).not.toBe("");
      expect(plan.description).not.toBe("");
      expect(plan.billingCycle).not.toBeNull();
      expect(plan.price).not.toBeNull();
      expect(["active", "inactive"]).toContain(plan.status);
      expect(plan.subscriberCount).not.toBeNull();
    }

    const page = await getSubscriptions({ page: 1, limit: 100 });
    expect(page.total).toBeGreaterThan(0);
    for (const row of page.data) {
      expect(row.id).not.toBe("");
      expect(row.userId).not.toBe("");
      expect(row.userName).not.toBe("");
      expect(row.planId).not.toBe("");
      expect(row.planName).not.toBe("");
      expect(row.billingCycle).not.toBeNull();
      expect(row.amount).not.toBeNull();
      expect(row.startDate).not.toBe("");
      expect(row.nextBillingDate).not.toBe("");
      expect(row.status).not.toBeNull();
      expect(row.pausedAt !== null).toBe(row.status === "paused");
      expect(row.cancelledAt !== null).toBe(row.status === "cancelled");
    }

    const detail = await getSubscriptionDetail(page.data[0].id);
    expect(detail).toEqual(page.data[0]);

    const stats = await getSubscriptionStats();
    expect(stats.totalSubscriptions).toBe(page.total);
  });

  it("a plan saved through the client reads back as sent", async () => {
    clientOnMock();
    await postSubscriptionPlan({
      name: "Quarter saver",
      description: "Every three months",
      price: 199.5,
      billingCycle: "quarterly",
      trialDays: 0,
      status: "inactive",
    });
    const saved = (await getSubscriptionPlans()).find(
      (plan) => plan.name === "Quarter saver",
    );
    expect(saved).toMatchObject({
      description: "Every three months",
      price: 199.5,
      currency: "THB",
      billingCycle: "quarterly",
      features: [],
      trialDays: 0,
      status: "inactive",
      subscriberCount: 0,
    });
    await putSubscriptionPlan(saved!.id, { status: "active" });
    expect(
      (await getSubscriptionPlans()).find((plan) => plan.id === saved!.id)
        ?.status,
    ).toBe("active");
  });
});
