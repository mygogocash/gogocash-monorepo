import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockBrandGroupingForTest } from "@/lib/mockBrandGrouping";

afterEach(() => {
  __resetMockBrandGroupingForTest();
});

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

/**
 * #5705 review round 1, L2: the history draws Undo on every applied row, so
 * the mock answers `POST /admin/brand-grouping/:id/undo`
 * (`BrandGroupingService.undo`) too, instead of a 404.
 */
describe("mock API > POST /admin/brand-grouping/:id/undo (BrandGroupingService.undo)", () => {
  const ZALORA = "665f0c0ffee00000000f0004";
  const CENTRAL = "665f0c0ffee00000000f0001";
  const LAZADA_APP = "665f0c0ffee00000000f0002";

  function undo(id: string, role = "super_admin") {
    return handleMockApiRequest({
      method: "POST",
      path: ["admin", "brand-grouping", id, "undo"],
      searchParams: new URLSearchParams(),
      body: undefined,
      role,
    });
  }

  function undoResultKeys(): string[] {
    const schema = readFileSync(
      resolve(
        REPO_ROOT,
        "apps/api/src/admin/brand-grouping/brand-grouping.schema.ts",
      ),
      "utf8",
    );
    const match = schema.match(
      /export type BrandGroupingUndoResult = \{([\s\S]*?)\n\};/,
    );
    expect(match, "BrandGroupingUndoResult not found in the API").toBeTruthy();
    return [...match![1].matchAll(/^\s{2}([a-z_]+)[?]?:/gm)].map((m) => m[1]);
  }

  it("undoes an applied grouping, answers { grouping } in the record shape, and the history then lists it undone", async () => {
    const before = (await records("country=TH")).find((r) => r._id === ZALORA);
    expect(before?.status).toBe("applied");
    const answer = await undo(ZALORA);
    expect(answer.status).toBe(200);
    const body = answer.body as { grouping: GroupingRecord };
    expect(Object.keys(body)).toEqual(["grouping"]);
    const grouping = body.grouping;
    expect(Object.keys(grouping).sort()).toEqual([...viewKeys()].sort());
    expect(grouping).toMatchObject({
      _id: ZALORA,
      status: "undone",
      undone_by: { id: expect.any(String), label: "admin@gogocash.co" },
    });
    expect(Number.isNaN(Date.parse(String(grouping.undone_at)))).toBe(false);
    const result = grouping.undo_result as Record<string, unknown>;
    expect(Object.keys(result).sort()).toEqual([...undoResultKeys()].sort());
    expect(result).toEqual({
      reverted: before!.links.map((link) => link.offer_id),
      skipped: [],
      source_deleted: [],
      brand_removed: false,
      media_restored: false,
      notes: [],
    });
    const after = (await records("country=TH")).find((r) => r._id === ZALORA);
    expect(after).toEqual(grouping);
  });

  it("removes the brand a grouping made, as the API does when no link, route or later grouping keeps it", async () => {
    const answer = await undo(CENTRAL);
    expect(answer.status).toBe(200);
    const grouping = (answer.body as { grouping: GroupingRecord }).grouping;
    expect(grouping.brand_created).toBe(true);
    expect(grouping.undo_result).toMatchObject({
      reverted: grouping.links.map((link) => link.offer_id),
      brand_removed: true,
    });
  });

  it("answers an undone grouping as it is, without undoing it again", async () => {
    const listed = (await records("country=TH")).find(
      (r) => r._id === LAZADA_APP,
    );
    expect(listed?.status).toBe("undone");
    const answer = await undo(LAZADA_APP);
    expect(answer.status).toBe(200);
    expect((answer.body as { grouping: GroupingRecord }).grouping).toEqual(
      listed,
    );
    const first = (await undo(ZALORA)).body as { grouping: GroupingRecord };
    const again = (await undo(ZALORA)).body as { grouping: GroupingRecord };
    expect(again.grouping).toEqual(first.grouping);
  });

  it("refuses a bad id with 400 and an unknown one with 404, in the API's words", async () => {
    const bad = await undo("not-an-id");
    expect(bad.status).toBe(400);
    expect((bad.body as { message: string }).message).toBe(
      "Invalid grouping id.",
    );
    const missing = await undo("665f0c0ffee00000000f9999");
    expect(missing.status).toBe(404);
    expect((missing.body as { message: string }).message).toBe(
      "Grouping not found.",
    );
    expect(SERVICE).toContain(
      "throw new BadRequestException('Invalid grouping id.')",
    );
    expect(SERVICE).toContain(
      "throw new NotFoundException('Grouping not found.')",
    );
  });

  it("is Super Admin only, with RolesGuard's words, and a refused Undo changes nothing", async () => {
    for (const role of ["viewer", "approver", "admin"]) {
      const answer = await undo(ZALORA, role);
      expect(answer.status).toBe(403);
      expect((answer.body as { message: string }).message).toBe(FORBIDDEN);
    }
    const listed = (await records("country=TH")).find((r) => r._id === ZALORA);
    expect(listed?.status).toBe("applied");
  });
});
