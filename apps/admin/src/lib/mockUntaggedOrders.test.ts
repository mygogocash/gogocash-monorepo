import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn() },
}));

import client from "@/lib/axios/client";
import { getUntaggedOrdersWeekly } from "@/lib/api/untaggedOrdersApi";
import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #5705: Untagged orders reads `GET /admin/untagged-orders/weekly`, which
 * answered 404 in mock mode. The mock now answers
 * `UntaggedOrdersWeeklyService.weeklyReport`'s shape: 12 Bangkok ISO weeks
 * newest first (the first not over yet), and per shop per week the count and
 * the week before's. The API's keys and default alert level are read from its
 * source, so a rename there fails here.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const SERVICE = readFileSync(
  resolve(
    REPO_ROOT,
    "apps/api/src/ops-alert/untagged-orders-weekly.service.ts",
  ),
  "utf8",
);
const ALERT = readFileSync(
  resolve(REPO_ROOT, "apps/api/src/ops-alert/untagged-orders.ts"),
  "utf8",
);
const ID = "665f0c0ffee00000000b";

type Week = {
  week: string;
  starts_on: string;
  ends_on: string;
  total: number;
  in_progress: boolean;
};
type Row = {
  week: string;
  network: string;
  offer_id: number;
  shop: string;
  count: number;
  previous_count: number;
  brand_page_id: string | null;
};
type Report = {
  timezone: string;
  threshold: number;
  alert_enabled: boolean;
  weeks: Week[];
  rows: Row[];
};

function interfaceKeys(name: string): string[] {
  const match = SERVICE.match(
    new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  expect(match, `${name} not found in the API`).toBeTruthy();
  return [...match![1].matchAll(/^\s{2}([a-z_]+)[?]?:/gm)].map((m) => m[1]);
}

async function weekly(role = "super_admin") {
  return handleMockApiRequest({
    method: "GET",
    path: ["admin", "untagged-orders", "weekly"],
    searchParams: new URLSearchParams(),
    body: undefined,
    role,
  });
}

async function report(): Promise<Report> {
  const answer = await weekly();
  expect(answer.status).toBe(200);
  return answer.body as Report;
}

beforeEach(() => {
  // Monday 9 Nov 2026, 03:00 in Bangkok, still Sunday 8 Nov in UTC: the
  // current week is the Bangkok one, 2026-W46.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-08T20:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("mock API > GET /admin/untagged-orders/weekly (weeklyReport)", () => {
  it("answers in the API's report shape, with its default alert level and the alert off", async () => {
    const body = await report();
    expect(Object.keys(body).sort()).toEqual(
      interfaceKeys("UntaggedWeeklyReport").sort(),
    );
    expect(body.timezone).toBe("Asia/Bangkok");
    expect(body.threshold).toBe(
      Number(ALERT.match(/const DEFAULT_WEEKLY_THRESHOLD = (\d+);/)![1]),
    );
    expect(body.alert_enabled).toBe(false);
    for (const week of body.weeks) {
      expect(Object.keys(week).sort()).toEqual(
        interfaceKeys("UntaggedWeekSummary").sort(),
      );
    }
    expect(body.rows.length).toBeGreaterThan(0);
    for (const row of body.rows) {
      expect(Object.keys(row).sort()).toEqual(
        interfaceKeys("UntaggedShopWeek").sort(),
      );
    }
  });

  it("lists 12 Bangkok ISO weeks, Monday to Sunday, newest first, only the current one in progress", async () => {
    const { weeks } = await report();
    expect(weeks).toHaveLength(12);
    expect(weeks[0]).toMatchObject({
      week: "2026-W46",
      starts_on: "2026-11-09",
      ends_on: "2026-11-15",
      in_progress: true,
    });
    expect(weeks[1]).toMatchObject({
      week: "2026-W45",
      starts_on: "2026-11-02",
      ends_on: "2026-11-08",
      in_progress: false,
    });
    expect(weeks.filter((week) => week.in_progress)).toHaveLength(1);
    for (const [i, week] of weeks.entries()) {
      expect(new Date(`${week.starts_on}T00:00:00Z`).getUTCDay()).toBe(1);
      expect(new Date(`${week.ends_on}T00:00:00Z`).getUTCDay()).toBe(0);
      if (i > 0) {
        const newer = new Date(`${weeks[i - 1].starts_on}T00:00:00Z`);
        const older = new Date(`${week.starts_on}T00:00:00Z`);
        expect(newer.getTime() - older.getTime()).toBe(7 * 86_400_000);
      }
    }
  });

  it("counts each week's total from its shop rows, and each row's trend from the same shop the week before", async () => {
    const { weeks, rows } = await report();
    const weekKeys = weeks.map((week) => week.week);
    for (const row of rows) expect(weekKeys).toContain(row.week);
    for (const week of weeks) {
      const own = rows.filter((row) => row.week === week.week);
      expect(week.total).toBe(own.reduce((sum, row) => sum + row.count, 0));
      const counts = own.map((row) => row.count);
      expect(counts).toEqual([...counts].sort((a, b) => b - a));
    }
    for (const row of rows) {
      const before = weekKeys[weekKeys.indexOf(row.week) + 1];
      const prior = rows.find(
        (other) =>
          other.week === before &&
          other.offer_id === row.offer_id &&
          other.network === row.network,
      );
      expect(row.previous_count).toBe(prior?.count ?? 0);
      expect(row.count).toBeGreaterThan(0);
    }
    // Rows come newest week first, as the API sends them.
    const order = rows.map((row) => weekKeys.indexOf(row.week));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // A shop past the alert level shows up, and one with no brand yet.
    expect(rows.some((row) => row.count >= 5)).toBe(true);
    expect(rows.some((row) => row.brand_page_id === null)).toBe(true);
    for (const row of rows) {
      if (row.brand_page_id !== null) {
        expect(row.brand_page_id.startsWith(ID)).toBe(true);
      }
    }
  });

  it("is read by the page's own client with nothing dropped", async () => {
    const body = await report();
    vi.mocked(client.get).mockResolvedValue({ data: body });
    const read = await getUntaggedOrdersWeekly();
    expect(read.weeks).toHaveLength(body.weeks.length);
    expect(read.rows).toHaveLength(body.rows.length);
    expect(read.threshold).toBe(body.threshold);
    expect(read.rows.some((row) => row.brandPageId !== null)).toBe(true);
  });

  it("is a viewer's read, as the API's @Roles('viewer') (the mock reads as head office)", async () => {
    expect((await weekly("viewer")).status).toBe(200);
  });
});
