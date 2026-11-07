import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { WIDTH_HARNESS_ROUTES } from "../../e2e/width-harness/routes";
import { ADMIN_DESIGN_MIX_PIECES } from "./adminDesignMix";

/**
 * The width harness (#5705 S8, `npm run test:e2e:width`) runs outside CI, so
 * this pins its route list to the routes the design mix really switches: a
 * page that starts to call `isAdminDesignMixOn` without a harness entry, or an
 * entry whose page stopped switching, fails here in CI.
 */
const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../app");
const PIECE_CALL = /isAdminDesignMixOn\(\s*"([a-z-]+)"\s*\)/g;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/** `(admin)/(others-pages)/brands/[id]/page.tsx` is `/brands/[id]`. */
function routeOf(file: string): string {
  const parts = relative(APP_ROOT, file).split(sep).slice(0, -1);
  if (file.endsWith(`${sep}not-found.tsx`) && parts.length === 0) {
    return "(not-found)";
  }
  return `/${parts.filter((p) => !/^\(.*\)$/.test(p)).join("/")}`;
}

/** Each switched page (and the root not-found page) with its pieces. */
function switchedRoutes(): Map<string, Set<string>> {
  const routes = new Map<string, Set<string>>();
  for (const file of filesUnder(APP_ROOT)) {
    const isPage = file.endsWith(`${sep}page.tsx`);
    const isRootNotFound = file === join(APP_ROOT, "not-found.tsx");
    if (!isPage && !isRootNotFound) continue;
    const pieces = [...readFileSync(file, "utf8").matchAll(PIECE_CALL)].map(
      (m) => m[1],
    );
    if (pieces.length > 0) routes.set(routeOf(file), new Set(pieces));
  }
  return routes;
}

describe("width harness routes", () => {
  const switched = switchedRoutes();

  it("finds the switched pages it pins (the scan itself works)", () => {
    expect(switched.get("/withdraw")).toEqual(new Set(["withdraw"]));
    expect(switched.get("/brands/brand/[brandId]/[country]")).toEqual(
      new Set(["brands"]),
    );
    expect(switched.get("(not-found)")).toEqual(new Set(["errors"]));
    expect(switched.size).toBeGreaterThan(80);
  });

  it("visits every piece of every page the design mix switches", () => {
    const missing: string[] = [];
    for (const [route, pieces] of switched) {
      const covered = new Set(
        WIDTH_HARNESS_ROUTES.filter((r) => r.route === route).flatMap(
          (r) => r.pieces,
        ),
      );
      for (const piece of pieces) {
        if (!covered.has(piece as never)) missing.push(`${route} ${piece}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("lists no page or piece the design mix does not switch", () => {
    const stale = WIDTH_HARNESS_ROUTES.flatMap((r) =>
      r.pieces
        .filter((piece) => !switched.get(r.route)?.has(piece))
        .map((piece) => `${r.route} ${piece}`),
    );
    expect(stale).toEqual([]);
  });

  it("uses known pieces, opens each URL once, and fills every route segment", () => {
    const known = new Set<string>(ADMIN_DESIGN_MIX_PIECES);
    const urls = WIDTH_HARNESS_ROUTES.map((r) => r.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const r of WIDTH_HARNESS_ROUTES) {
      for (const piece of r.pieces) expect(known.has(piece)).toBe(true);
      expect(r.url.startsWith("/")).toBe(true);
      expect(r.url).not.toMatch(/\[|\]/);
    }
  });
});
