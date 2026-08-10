import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  SCREEN_REGISTRY,
  allRoutesHaveNativeEntrypoints,
} from "@admin/migration/screenRegistry";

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

describe("native route entrypoints", () => {
  it("installs the migration gate and fallback in the root layout", () => {
    const layout = readFileSync(path.join(APP_DIR, "_layout.tsx"), "utf8");
    expect(layout).toContain("resolveMigrationGate");
    expect(layout).toContain("<MigrationGate>");
    expect(layout).toContain("<WebFallbackScreen");
    expect(layout).not.toContain("ScreenTargetGate");
  });

  it("gives every registry route a router file", () => {
    // This guard exists because it was already broken: 18 of 46 routes were
    // marked `ported` with no file under app/. The screens existed, were
    // tested, and could not be navigated to.
    //
    // That mattered beyond tidiness. Entrypoint inventory and parity are now
    // separate facts, and neither may silently imply the other.
    const unreachable = SCREEN_REGISTRY.filter(
      (entry) => !ROUTES.has(entry.route),
    ).map((entry) => entry.route);

    expect({
      unreachable,
      fix: "Add a file under apps/admin-native/app/ for this route, or the registry is claiming a screen that cannot be opened.",
    }).toEqual({ unreachable: [], fix: expect.any(String) });
    expect(allRoutesHaveNativeEntrypoints(SCREEN_REGISTRY, ROUTES)).toBe(true);
  });

  it("does not route orphan product screens", () => {
    // Two ways a stray route file happens, and the first version of this test
    // caught only one:
    //
    //   unported  a file for a registry route not yet built — a link to a blank
    //             page, and several unported routes here are money-path
    //             creation forms.
    //   orphan    a file for a route the registry does not know at all. This
    //             existed: /mycashback survived as a stale duplicate of
    //             /users/mycashback and passed, because the check skipped any
    //             route it could not find in the registry — the exact case an
    //             orphan is.
    //
    // `/` is the directory itself and `/sign-in` is auth, not a product screen.
    const NOT_PRODUCT_SCREENS = new Set(["/", "/sign-in"]);
    const registered = new Set(SCREEN_REGISTRY.map((entry) => entry.route));
    const stray = [...ROUTES].filter(
      (route) => !NOT_PRODUCT_SCREENS.has(route) && !registered.has(route),
    );
    expect(stray).toEqual([]);
  });

  it("finds routes at all, so a broken scan cannot pass vacuously", () => {
    expect(ROUTES.size).toBeGreaterThan(40);
    expect(ROUTES.has("/dashboard")).toBe(true);
    expect(ROUTES.has("/withdraw/[id]")).toBe(true);
  });

  it("keeps web-fallback entrypoints routable so the central gate can explain the decision", () => {
    // A route file and resolveScreenTarget are different gates. The file is
    // where the app CAN go; the resolver decides whether it does. Omitting the
    // file would make the parallel-run approval unable to take effect without
    // a code change, which defeats the point of the approval being data.
    for (const route of [
      "/withdraw",
      "/transactions",
      "/fee",
      "/quest/create",
      "/quest/[questId]/edit",
    ]) {
      expect(ROUTES.has(route), route).toBe(true);
    }
  });
});
