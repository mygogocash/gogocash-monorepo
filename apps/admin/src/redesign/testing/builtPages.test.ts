/**
 * The sweep's page list stays whole (#5708, S19): every route file that
 * switches to a redesigned page with `isAdminDesignMixOn(...)` is in
 * `BUILT_PAGE_ADDRESSES`, so a new page joins the agent-contract sweep the
 * day its switch line lands, and a deleted route leaves it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { BUILT_PAGE_ADDRESSES, BUILT_PAGES, routeParams } from "./builtPages";

const APP_DIR = join(__dirname, "../../app");

function routeFiles(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) routeFiles(full, found);
    else if (name === "page.tsx" || name === "not-found.tsx") found.push(full);
  }
  return found;
}

/** Route files that draw a redesigned page when its piece is on. */
function switchingRouteFiles(): string[] {
  return routeFiles(APP_DIR)
    .filter((file) =>
      readFileSync(file, "utf8").includes("isAdminDesignMixOn("),
    )
    .map((file) => relative(APP_DIR, file).split("\\").join("/"))
    .sort();
}

describe("BUILT_PAGE_ADDRESSES", () => {
  it("lists exactly the route files that switch to a redesigned page", () => {
    expect(Object.keys(BUILT_PAGE_ADDRESSES).sort()).toEqual(
      switchingRouteFiles(),
    );
  });

  it("gives every route file at least one address, each one once", () => {
    for (const addresses of Object.values(BUILT_PAGE_ADDRESSES)) {
      expect(addresses.length).toBeGreaterThan(0);
    }
    const all = BUILT_PAGES.map((page) => page.address);
    expect(new Set(all).size).toBe(all.length);
  });

  it("names files that exist", () => {
    const missing = Object.keys(BUILT_PAGE_ADDRESSES).filter(
      (file) => !existsSync(join(APP_DIR, file)),
    );
    expect(missing).toEqual([]);
  });

  it("fills every dynamic segment from the address", () => {
    for (const page of BUILT_PAGES) {
      const dynamic = page.file.match(/\[([^\]]+)\]/g) ?? [];
      const params = routeParams(page.file, page.address);
      expect(Object.keys(params)).toHaveLength(dynamic.length);
      for (const value of Object.values(params)) expect(value).not.toBe("");
    }
  });
});

describe("routeParams", () => {
  it("reads each dynamic segment, skipping route groups", () => {
    expect(
      routeParams(
        "(admin)/(others-pages)/brands/brand/[brandId]/[country]/page.tsx",
        "/brands/brand/b1/TH?tab=x",
      ),
    ).toEqual({ brandId: "b1", country: "TH" });
  });

  it("gives a static route no params", () => {
    expect(
      routeParams("(admin)/(others-pages)/reward/page.tsx", "/reward"),
    ).toEqual({});
  });
});
