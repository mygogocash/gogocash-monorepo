import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Exactly one desktop header per page.
 *
 * `CustomerDesktopRouteChrome` mounts the header for every desktop route EXCEPT
 * the ones in `desktopSelfChromePathnames`, which opt out and mount their own.
 * A screen that mounts its own header while NOT being on that list therefore
 * renders two, stacked — which is what /legal shipped.
 *
 * The rule is derived, not listed: the route table is read from the expo-router
 * `app/` tree and matched to the screen each route renders, so a screen that
 * starts mounting a header tomorrow is covered without anyone remembering to
 * add it here.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const appRoot = path.join(mobileRoot, "app");
const screensRoot = path.join(mobileRoot, "src", "screens");

/*
 * Read from source rather than imported: importing the component pulls in
 * expo-router, whose native dependencies are not present in this config.
 */
const routeChromeSource = fs.readFileSync(
  path.join(mobileRoot, "src/components/CustomerDesktopRouteChrome.tsx"),
  "utf8",
);
const selfChromeBlock =
  /desktopSelfChromePathnames = \[([\s\S]*?)\] as const;/.exec(
    routeChromeSource,
  );
if (!selfChromeBlock) throw new Error("desktopSelfChromePathnames not found");
const desktopSelfChromePathnames = [
  ...selfChromeBlock[1].matchAll(/"([^"]+)"/g),
].map((match) => match[1]);

/** `app/legal/index.tsx` -> `/legal`; `app/(tabs)/index.tsx` -> `/`. */
function routeOf(relative: string): string {
  const withoutExtension = relative.replace(/\.tsx?$/, "");
  const segments = withoutExtension
    .split(path.sep)
    .filter((segment) => !/^\(.*\)$/.test(segment));
  if (segments[segments.length - 1] === "index") segments.pop();
  return "/" + segments.join("/");
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Every route that renders a given screen component. */
const routesByScreen = new Map<string, string[]>();
for (const file of walk(appRoot)) {
  const source = fs.readFileSync(file, "utf8");
  for (const match of source.matchAll(/\b(Customer\w*Screen)\b/g)) {
    const route = routeOf(path.relative(appRoot, file));
    const existing = routesByScreen.get(match[1]) ?? [];
    if (!existing.includes(route)) existing.push(route);
    routesByScreen.set(match[1], existing);
  }
}

/** Screens that mount a desktop header themselves. */
const selfMounting = fs
  .readdirSync(screensRoot)
  .filter((name) => /\.tsx$/.test(name))
  .filter((name) =>
    fs
      .readFileSync(path.join(screensRoot, name), "utf8")
      .includes("<CustomerDesktopHeader"),
  )
  .map((name) => name.replace(/\.tsx$/, ""));

/**
 * Screens a route renders only on native, where no desktop header exists. Each
 * entry is checked below against the gate that keeps it off the web.
 */
const NATIVE_ONLY_EMBEDS = new Set([
  "CustomerAuthScreen at /profile",
  "CustomerAuthScreen at /wallet",
]);

describe("desktop header", () => {
  it("reads a real route table and a real set of self-mounting screens", () => {
    // Without this the assertion below passes when either scan finds nothing.
    expect(routesByScreen.size).toBeGreaterThan(10);
    expect(selfMounting.length).toBeGreaterThan(0);
  });

  it("is mounted once per route, never stacked with the route chrome's", () => {
    const stacked: string[] = [];
    for (const screen of selfMounting) {
      for (const route of routesByScreen.get(screen) ?? []) {
        const optedOut = desktopSelfChromePathnames.includes(route);
        const nativeOnly = NATIVE_ONLY_EMBEDS.has(`${screen} at ${route}`);
        if (!optedOut && !nativeOnly) stacked.push(`${screen} at ${route}`);
      }
    }
    expect(stacked).toEqual([]);
  });

  it("given the native-only embeds > then each is really gated off the web", () => {
    // The Profile and Wallet tabs sign in in place only in the app; the web keeps
    // the /login redirect, so no desktop page can render both headers.
    const gate = fs.readFileSync(path.join(mobileRoot, "src/navigation/profileTabSignIn.ts"), "utf8");
    expect(gate).toMatch(/return Platform\.OS !== "web" && isDesignMixOn\("guideSignIn"\);/);
    for (const tab of ["profile", "wallet"]) {
      const route = fs.readFileSync(path.join(appRoot, `(tabs)/${tab}.tsx`), "utf8");
      expect(route).toContain("profileTabSignsInInPlace()");
    }
  });
});
