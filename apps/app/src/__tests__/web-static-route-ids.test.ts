import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/*
 * #4020 slice 3, Part 1 (the Plan's amendment of 14 Nov 2026). The static config answers 404 for
 * any path that is not a file, so every route with an id in its path (`app/shop/[id].tsx`) needs a
 * decision for an id the build did not render. The first Plan named three of the eleven routes, and
 * the review of #6336 found `/go/<code>`, where the API sends every guest from a sponsored short
 * link, answering 404. This test fails for a route file that is in no list. Slice 7 may declare the
 * EXPO_WEB_OUTPUT ARG only when it is on main and passes. What nginx answers for each prefix is
 * proved on a real nginx by `npm run check:static-routes`.
 */
const appRoot = path.resolve(__dirname, "../..");
const snippet = readFileSync(path.join(appRoot, "nginx.static-routes.conf"), "utf8");
const template = readFileSync(path.join(appRoot, "nginx.conf.template"), "utf8");

// The decision for an id the build did not render, by the URL prefix before the id.
/** The app shell with a 200, because the ids are made at run time (nginx.static-routes.conf). */
const SHELL = ["shop", "quest", "gototrack/merchant", "go", "compare", "category", "legal", "catalog/product"];
/** Proxied to the share API before `location /`: the `location ^~` blocks of nginx.conf.template. */
const SHARE_API = ["q", "s", "i"];
/** The not-found page with a 404. Empty: each route answered 200 before the static export. */
const NOT_FOUND: string[] = [];
const LISTS: Record<string, string[]> = { SHELL, SHARE_API, NOT_FOUND };

const routeFiles = (readdirSync(path.join(appRoot, "app"), { recursive: true }) as string[]).filter((file) =>
  /\.tsx?$/.test(file),
);

/** What is wrong with the routing decision of each route file that has an id in its path. */
function undecided(files: string[], lists: Record<string, string[]>): string[] {
  return files.flatMap((file) => {
    // A (group) is not part of the URL, and an index file is its directory.
    const parts = file
      .replace(/\.tsx?$/, "")
      .replace(/(^|\/)index$/, "")
      .split("/")
      .filter((part) => !/^\(.*\)$/.test(part));
    const at = parts.findIndex((part) => part.startsWith("["));
    if (at === -1) return [];
    const prefix = parts.slice(0, at).join("/");
    if (at !== parts.length - 1 || parts[at].includes("...")) {
      return [`app/${file}: the rules cover /${prefix}/<one segment> only, so a catch-all or more path after the id needs a rule`];
    }
    const homes = Object.keys(lists).filter((name) => lists[name].includes(prefix));
    return homes.length === 1
      ? []
      : [`app/${file}: /${prefix}/<id> is in ${homes.join(" and ") || "no list"}, and needs exactly one of ${Object.keys(lists).join(", ")}`];
  });
}

describe("the route files under app/ > given an id in the path", () => {
  it("then each route has exactly one routing decision", () => {
    expect(routeFiles).toContain("shop/[id].tsx"); // the walk found the app's routes
    expect(undecided(routeFiles, LISTS)).toEqual([]);
  });

  it("then a made-up route file that is in no list fails", () => {
    expect(undecided(["reports/[period].tsx"], LISTS)).toEqual([
      expect.stringMatching(/reports\/\[period\]\.tsx: \/reports\/<id> is in no list/),
    ]);
  });

  it("then a route in two lists fails, and so does a shape the rules cannot cover, even in a list", () => {
    const listed = { ...LISTS, SHELL: [...SHELL, "docs"], NOT_FOUND: ["go"] };
    expect(undecided(["go/[code].tsx"], listed)).toEqual([expect.stringContaining("is in SHELL and NOT_FOUND")]);
    const shape = expect.stringContaining("the rules cover /docs/<one segment> only");
    expect(undecided(["docs/[...slug].tsx", "docs/[id]/edit.tsx"], listed)).toEqual([shape, shape]);
  });

  it("then a (group) is not in the URL and an index file is its directory", () => {
    expect(undecided(["(tabs)/reports/[id]/index.tsx"], LISTS)).toEqual([
      expect.stringContaining(": /reports/<id> is in no list"),
    ]);
  });

  it("then no prefix is in two lists", () => {
    const all = Object.values(LISTS).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("the shell list > given nginx.static-routes.conf", () => {
  it("then it is the prefixes of the snippet's shell rule", () => {
    const rule = [...snippet.matchAll(/^\s*location ~ \^\/\(([^)]+)\)\/\S* \{([^}]*)\}/gm)]
      .filter(([, , body]) => body.includes("/_shell.html"))
      .flatMap(([, prefixes]) => prefixes.split("|"));
    expect(rule.sort()).toEqual([...SHELL].sort());
  });
});

describe("the share API list > given nginx.conf.template", () => {
  it.each(SHARE_API)("then /%s/ is still proxied to the share API before location /", (prefix) => {
    const block = String.raw`^\s*location \^~ /${prefix}/ \{[^}]*proxy_pass https://\$\{SHARE_API_HOST\}/share/${prefix}/;`;
    expect(template).toMatch(new RegExp(block, "m"));
  });
});
