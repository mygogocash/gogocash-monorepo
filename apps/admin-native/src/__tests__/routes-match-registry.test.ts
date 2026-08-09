import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const APP_DIR = path.resolve(__dirname, "../../app");

/**
 * Every expo-router route file, as the route path it serves.
 *
 * `_layout` is not a route. `index.tsx` collapses to its directory, which is
 * how expo-router resolves it and how the registry writes it.
 */
function routeFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      return routeFiles(full, `${prefix}/${entry}`);
    }
    if (!entry.endsWith(".tsx") || entry.startsWith("_")) return [];
    const name = entry.replace(/\.tsx$/, "");
    if (name === "index") return [prefix || "/"];
    return [`${prefix}/${name}`];
  });
}

const ROUTES = new Set(routeFiles(APP_DIR));

describe("ported means REACHABLE", () => {
  it("gives every ported route a router file", () => {
    // This guard exists because it was already broken: 18 of 46 routes were
    // marked `ported` with no file under app/. The screens existed, were
    // tested, and could not be navigated to.
    //
    // That mattered beyond tidiness. canDecommissionWebAdmin trusts this
    // status, so at 50/50 the gate would have reported "safe to delete the web
    // admin" while a third of the screens were unreachable.
    const unreachable = SCREEN_REGISTRY.filter(
      (e) => e.status === "ported" && !ROUTES.has(e.route),
    ).map((e) => e.route);

    expect({
      unreachable,
      fix: "Add a file under apps/admin-native/app/ for this route, or the registry is claiming a screen that cannot be opened.",
    }).toEqual({ unreachable: [], fix: expect.any(String) });
  });

  it("does not route anything that is NOT ported", () => {
    // The other direction. A route file for an unported screen is a link to a
    // blank page, and on this app several unported routes are money-path
    // creation forms.
    const known = new Set(SCREEN_REGISTRY.map((e) => e.route));
    const ported = new Set(
      SCREEN_REGISTRY.filter((e) => e.status === "ported").map((e) => e.route),
    );
    const stray = [...ROUTES].filter(
      (route) => known.has(route) && !ported.has(route),
    );
    expect(stray).toEqual([]);
  });

  it("finds routes at all, so a broken scan cannot pass vacuously", () => {
    expect(ROUTES.size).toBeGreaterThan(40);
    expect(ROUTES.has("/dashboard")).toBe(true);
    expect(ROUTES.has("/withdraw/[id]")).toBe(true);
  });

  it("routes the money-path screens even though they resolve to web", () => {
    // A route file and resolveScreenTarget are different gates. The file is
    // where the app CAN go; the resolver decides whether it does. Omitting the
    // file would make the parallel-run approval unable to take effect without
    // a code change, which defeats the point of the approval being data.
    for (const route of ["/withdraw", "/transactions", "/fee"]) {
      expect(ROUTES.has(route), route).toBe(true);
    }
  });
});
