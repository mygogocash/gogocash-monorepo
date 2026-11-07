/**
 * The sweep's page list is the width harness's (#5708, S19; #5728 review
 * round 2, L4): every URL `WIDTH_HARNESS_ROUTES` opens, rendered at the route
 * file that draws it, with that entry's mock gaps. Whether the list is whole
 * (every page that switches on the design mix has an entry) is pinned once,
 * in `adminDesignMix.harnessRoutes.test.ts`.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WIDTH_HARNESS_ROUTES } from "../../../e2e/width-harness/routes";
import { BUILT_PAGES, routeOf, routeParams } from "./builtPages";

const APP_DIR = join(__dirname, "../../app");

describe("BUILT_PAGES", () => {
  it("renders exactly the URLs the width harness opens, in its order", () => {
    expect(BUILT_PAGES.map((page) => page.address)).toEqual(
      WIDTH_HARNESS_ROUTES.map((route) => route.url),
    );
  });

  it("renders each URL at the route file that draws the harness entry's route", () => {
    const wrong = BUILT_PAGES.flatMap((page, index) => {
      const { route } = WIDTH_HARNESS_ROUTES[index];
      if (!existsSync(join(APP_DIR, page.file))) {
        return [`${page.address}: ${page.file} does not exist`];
      }
      return routeOf(page.file) === route
        ? []
        : [`${page.address}: ${page.file} draws ${routeOf(page.file)}`];
    });
    expect(wrong).toEqual([]);
  });

  it("carries each entry's mock gaps, and whether the harness opens a panel there", () => {
    BUILT_PAGES.forEach((page, index) => {
      const route = WIDTH_HARNESS_ROUTES[index];
      expect(page.mockGaps).toEqual(route.mockGaps ?? []);
      expect(page.opensPanel).toBe(route.panel !== undefined);
    });
    expect(BUILT_PAGES.some((page) => page.mockGaps.length > 0)).toBe(true);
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

describe("routeOf", () => {
  it("drops route groups, and names the root not-found page as the harness does", () => {
    expect(routeOf("(admin)/(others-pages)/brands/[id]/page.tsx")).toBe(
      "/brands/[id]",
    );
    expect(routeOf("(admin)/403/page.tsx")).toBe("/403");
    expect(routeOf("(full-width-pages)/(auth)/signin/page.tsx")).toBe(
      "/signin",
    );
    expect(routeOf("not-found.tsx")).toBe("(not-found)");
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
