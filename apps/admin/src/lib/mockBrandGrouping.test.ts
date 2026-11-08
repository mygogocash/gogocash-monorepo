import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #5705: Group links into a brand reads its recent groupings with
 * `GET /admin/brand-grouping?country=TH&limit=20`, which answered 404 in mock
 * mode. The mock now answers `BrandGroupingService.list`'s shape, newest
 * first, for the asked market, with the Brands list mock's brand and link ids.
 * The API's keys are read from its source, so a rename there fails here.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const SERVICE = readFileSync(
  resolve(
    REPO_ROOT,
    "apps/api/src/admin/brand-grouping/brand-grouping.service.ts",
  ),
  "utf8",
);
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

type GroupingRecord = Record<string, unknown> & {
  _id: string;
  country: string;
  brand_id: string;
  links: { offer_id: string; before_brand_id: string | null }[];
  status: "applied" | "undone";
  applied_at: string;
};

function read(query: string, role = "super_admin") {
  return handleMockApiRequest({
    method: "GET",
    path: ["admin", "brand-grouping"],
    searchParams: new URLSearchParams(query),
    body: undefined,
    role,
  });
}

async function records(query: string): Promise<GroupingRecord[]> {
  const answer = await read(query);
  expect(answer.status).toBe(200);
  const body = answer.body as { data: GroupingRecord[] };
  expect(Object.keys(body)).toEqual(["data"]);
  return body.data;
}

function viewKeys(): string[] {
  const match = SERVICE.match(
    /export type BrandGroupingView = \{([\s\S]*?)\n\};/,
  );
  expect(match, "BrandGroupingView not found in the API").toBeTruthy();
  return [...match![1].matchAll(/^\s{2}([a-z_]+):/gm)].map((m) => m[1]);
}

describe("mock API > GET /admin/brand-grouping (BrandGroupingService.list)", () => {
  it("answers the page's read (country=TH&limit=20): Thailand's groupings, newest first, in the API's record shape", async () => {
    const thai = await records("country=TH&limit=20");
    expect(thai.length).toBeGreaterThan(1);
    expect(thai.every((row) => row.country === "TH")).toBe(true);
    const times = thai.map((row) => row.applied_at);
    expect(times).toEqual([...times].sort().reverse());
    const keys = viewKeys();
    expect(keys).toContain("undo_result");
    for (const row of thai)
      expect(Object.keys(row).sort()).toEqual([...keys].sort());
    expect(thai.some((row) => row.status === "undone")).toBe(true);
  });

  it("names the Brands list's own brands and links", async () => {
    const brandPages = (
      await handleMockApiRequest({
        method: "GET",
        path: ["admin", "brand-pages"],
        searchParams: new URLSearchParams("country=TH&limit=100"),
        body: undefined,
        role: "super_admin",
      })
    ).body as {
      data: { brand_id: string | null; programmes: { offer_id: string }[] }[];
    };
    const brandIds = new Set(brandPages.data.map((row) => row.brand_id));
    const linkIds = new Set(
      brandPages.data.flatMap((row) => row.programmes.map((p) => p.offer_id)),
    );
    for (const row of await records("country=TH")) {
      expect(brandIds.has(row.brand_id)).toBe(true);
      for (const link of row.links)
        expect(linkIds.has(link.offer_id)).toBe(true);
    }
  });

  it("honours limit, reads a country name as its code, and lists every market without one", async () => {
    const thai = await records("country=TH&limit=20");
    expect(await records("country=TH&limit=1")).toEqual(thai.slice(0, 1));
    expect(await records("country=Thailand")).toEqual(thai);
    const every = await records("");
    expect(every.length).toBeGreaterThan(thai.length);
    expect(new Set(every.map((row) => row.country)).size).toBeGreaterThan(1);
    expect(await records("country=VN")).toEqual([]);
  });

  it("refuses a country that is not a market and a limit past 50 with the API's words", async () => {
    const country = await read("country=Atlantis");
    expect(country.status).toBe(400);
    expect((country.body as { message: string }).message).toBe(
      "Pick a country, e.g. TH.",
    );
    const limit = await read("country=TH&limit=51");
    expect(limit.status).toBe(400);
    expect((limit.body as { message: string }).message).toBe(
      "limit must not be greater than 50",
    );
  });

  it("is Super Admin only, as the API's @Roles('superadmin'), with RolesGuard's words", async () => {
    for (const role of ["viewer", "approver", "admin"]) {
      const answer = await read("country=TH&limit=20", role);
      expect(answer.status).toBe(403);
      expect((answer.body as { message: string }).message).toBe(FORBIDDEN);
    }
  });
});
