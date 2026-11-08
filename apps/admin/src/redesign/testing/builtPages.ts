import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

import {
  WIDTH_HARNESS_ROUTES,
  type HarnessRoute,
} from "../../../e2e/width-harness/routes";

/**
 * Every built admin redesign page, as the agent-contract sweep renders it
 * (#5708, S19). The list is the width harness's (`WIDTH_HARNESS_ROUTES` in
 * `e2e/width-harness/routes.ts`, #5705 S8), so a new redesign page needs one
 * entry, not two (#5728 review round 2, L4): its URL, with mock ids and tab,
 * and its `mockGaps`. `adminDesignMix.harnessRoutes.test.ts` fails when a page
 * that switches on the design mix has no entry, and when a declared mock gap
 * no longer answers 404 from the mock.
 *
 * The sweep fails a page whose reads the mock refuses or fails, unless the
 * read is one of that URL's `mockGaps` and the mock answers it 404, so a page
 * is judged on its loaded state, not on "not found" or "Could not load".
 */

const APP_DIR = join(__dirname, "../../app");

/**
 * The route the harness names a route file by: route groups dropped, as
 * `(admin)/(others-pages)/brands/[id]/page.tsx` is `/brands/[id]`; the root
 * `not-found.tsx` is `(not-found)`.
 */
export function routeOf(file: string): string {
  if (file === "not-found.tsx") return "(not-found)";
  const dirs = file
    .split("/")
    .slice(0, -1)
    .filter((segment) => !/^\(.*\)$/.test(segment));
  return `/${dirs.join("/")}`;
}

function pageFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) pageFiles(full, found);
    else if (entry.name === "page.tsx") found.push(full);
  }
  return found;
}

/** Each route under `src/app`, with the file that draws it. */
const ROUTE_FILES = new Map<string, string>(
  [
    ...pageFiles(APP_DIR).map((file) =>
      relative(APP_DIR, file).split(sep).join("/"),
    ),
    "not-found.tsx",
  ].map((file) => [routeOf(file), file]),
);

/** The route file under `src/app` that draws `route`. */
function routeFileOf(route: string): string {
  const file = ROUTE_FILES.get(route);
  if (!file) {
    throw new Error(
      `No route file under src/app draws ${route} (e2e/width-harness/routes.ts)`,
    );
  }
  return file;
}

/** One address to render, with the route file that draws it. */
export type BuiltPage = {
  /** The route file under `src/app`. */
  file: string;
  /** The path and query, as the browser's address bar shows it. */
  address: string;
  /**
   * Reads the mock has no endpoint for, as `GET /brand` (the harness entry's
   * `mockGaps`). Each is excused only while the mock answers it 404.
   */
  mockGaps: readonly string[];
  /**
   * The harness opens a side panel here, so a gap may be that panel's read,
   * which the sweep never opens.
   */
  opensPanel: boolean;
  /**
   * The h1 the width harness waits for on this page (its entry's `heading`),
   * so the sweep fails in CI when the two drift (#5705 review round 1, M3).
   * Null when the harness entry has none.
   */
  heading: string | null;
  /** Drawn outside the admin frame, so the h1 is not inside `main`. */
  outsideFrame: boolean;
};

function builtPageOf(route: HarnessRoute): BuiltPage {
  return {
    file: routeFileOf(route.route),
    address: route.url,
    mockGaps: route.mockGaps ?? [],
    opensPanel: route.panel !== undefined,
    heading: route.heading,
    outsideFrame: route.outsideFrame === true,
  };
}

/**
 * The h1 the harness reads on a drawn page, as Playwright's `toHaveText`
 * reads it: the first one in `main` (anywhere, outside the frame), its text
 * with runs of space folded to one.
 */
export function drawnHeading(page: BuiltPage, doc: Document): string | null {
  const h1 = doc.querySelector(page.outsideFrame ? "h1" : "main h1");
  return h1 ? (h1.textContent ?? "").replace(/\s+/g, " ").trim() : null;
}

export const BUILT_PAGES: readonly BuiltPage[] =
  WIDTH_HARNESS_ROUTES.map(builtPageOf);

/**
 * The dynamic segments a route file reads from an address:
 * `brands/brand/[brandId]/[country]/page.tsx` and `/brands/brand/2001/TH`
 * give `{ brandId: "2001", country: "TH" }`. Route groups such as `(admin)`
 * are not part of the address.
 */
export function routeParams(
  file: string,
  address: string,
): Record<string, string> {
  const fileSegments = file
    .split("/")
    .slice(0, -1)
    .filter((segment) => !/^\(.*\)$/.test(segment));
  const pathSegments = address.split("?")[0].split("/").filter(Boolean);
  const params: Record<string, string> = {};
  fileSegments.forEach((segment, index) => {
    const dynamic = /^\[(.+)\]$/.exec(segment);
    if (dynamic) params[dynamic[1]] = pathSegments[index] ?? "";
  });
  return params;
}
