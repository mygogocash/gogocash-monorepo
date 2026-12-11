import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  UNTESTED_PANELS,
  WIDTH_HARNESS_ROUTES,
} from "../../e2e/width-harness/routes";
import { handleMockApiRequest } from "../lib/mockApiCore";
import { FRAME_SECTIONS } from "../redesign/frame/frameNav";
import { ADMIN_DESIGN_MIX_PIECES } from "./adminDesignMix";

/**
 * The width harness (#5705 S8, `npm run test:e2e:width`) runs outside CI, so
 * this pins its route list to the app in CI: a page that starts to call
 * `isAdminDesignMixOn` or `isAdminDesignMixNamed` without a harness entry, an entry whose page stopped
 * switching, a URL that opens another route than the one it names, a member
 * section or a side panel no URL opens.
 */
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP_ROOT = join(SRC, "app");
const REDESIGN_ROOT = join(SRC, "redesign");
/** One design-mix call, also as prettier wraps it (`(\n  "piece",\n)`). */
const PIECE_CALL = /isAdminDesignMix(?:On|Named)\(\s*"([a-z-]+)"\s*,?\s*\)/g;

type Pinned = { route: string; pieces: readonly string[] };

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

const isTest = (file: string) => /\.test\.tsx?$/.test(file);

/** `(admin)/(others-pages)/brands/[id]/page.tsx` is `/brands/[id]`. */
function routeOf(file: string): string {
  const parts = relative(APP_ROOT, file).split(sep).slice(0, -1);
  if (file.endsWith(`${sep}not-found.tsx`) && parts.length === 0) {
    return "(not-found)";
  }
  return `/${parts.filter((p) => !/^\(.*\)$/.test(p)).join("/")}`;
}

const APP_FILES = filesUnder(APP_ROOT);

/** The design-mix pieces each source calls, read with `PIECE_CALL`. */
function piecesIn(source: string): string[] {
  return [...source.matchAll(PIECE_CALL)].map((m) => m[1]);
}

/** Each switched page (and the root not-found page) with its pieces. */
function switchedRoutes(): Map<string, Set<string>> {
  const routes = new Map<string, Set<string>>();
  for (const file of APP_FILES) {
    const isPage = file.endsWith(`${sep}page.tsx`);
    const isRootNotFound = file === join(APP_ROOT, "not-found.tsx");
    if (!isPage && !isRootNotFound) continue;
    const pieces = piecesIn(readFileSync(file, "utf8"));
    if (pieces.length > 0) routes.set(routeOf(file), new Set(pieces));
  }
  return routes;
}

/** `route piece` for each switched piece no harness entry visits. */
function missingPieces(
  switched: ReadonlyMap<string, ReadonlySet<string>>,
  pinned: readonly Pinned[],
): string[] {
  const missing: string[] = [];
  for (const [route, pieces] of switched) {
    const covered = new Set(
      pinned.filter((r) => r.route === route).flatMap((r) => r.pieces),
    );
    for (const piece of pieces) {
      if (!covered.has(piece)) missing.push(`${route} ${piece}`);
    }
  }
  return missing;
}

/** `route piece` for each harness piece its page no longer switches. */
function stalePieces(
  switched: ReadonlyMap<string, ReadonlySet<string>>,
  pinned: readonly Pinned[],
): string[] {
  return pinned.flatMap((r) =>
    r.pieces
      .filter((piece) => !switched.get(r.route)?.has(piece))
      .map((piece) => `${r.route} ${piece}`),
  );
}

/** Every page route in `src/app`, route groups dropped. */
const APP_ROUTES = APP_FILES.filter((f) => f.endsWith(`${sep}page.tsx`)).map(
  routeOf,
);

/**
 * The route Next.js draws for a pathname: the matching route whose segments
 * are most specific, a fixed segment beating `[param]` at the first place they
 * differ. Null when no route matches (the not-found page).
 */
function resolveRoute(
  pathname: string,
  routes: readonly string[],
): string | null {
  const parts = pathname.split("/").filter(Boolean);
  const matches = routes.filter((route) => {
    const segments = route.split("/").filter(Boolean);
    return (
      segments.length === parts.length &&
      segments.every((s, i) => /^\[[^.\]]+\]$/.test(s) || s === parts[i])
    );
  });
  const rank = (route: string) =>
    route
      .split("/")
      .filter(Boolean)
      .map((s) => (s.startsWith("[") ? "1" : "0"))
      .join("");
  return matches.sort((a, b) => rank(a).localeCompare(rank(b)))[0] ?? null;
}

/** The first `src/redesign` folder of each file that draws a side panel. */
function panelFolders(): Set<string> {
  const folders = new Set<string>();
  for (const file of filesUnder(REDESIGN_ROOT)) {
    if (!file.endsWith(".tsx") || isTest(file)) continue;
    const folder = relative(REDESIGN_ROOT, file).split(sep)[0];
    // The kit itself and the frame that hosts the panel layer.
    if (folder === "ui" || folder === "frame") continue;
    if (/<DetailPanel(Dock)?\b/.test(readFileSync(file, "utf8"))) {
      folders.add(folder);
    }
  }
  return folders;
}

describe("width harness routes", () => {
  const switched = switchedRoutes();

  it("finds the switched pages it pins (the scan itself works)", () => {
    expect(switched.get("/withdraw")).toEqual(new Set(["withdraw"]));
    expect(switched.get("/withdraw/[id]")).toEqual(
      new Set(["member", "merge"]),
    );
    expect(switched.get("/brands/brand/[brandId]/[country]")).toEqual(
      new Set(["brands"]),
    );
    expect(switched.get("(not-found)")).toEqual(new Set(["errors"]));
    expect(switched.size).toBeGreaterThan(80);
  });

  it("reads a call that prettier wraps over lines with a trailing comma", () => {
    expect(
      piecesIn(
        'if (isAdminDesignMixOn("member")) {}\nif (\n  isAdminDesignMixOn(\n    "cash-flow",\n  )\n) {}',
      ),
    ).toEqual(["member", "cash-flow"]);
  });

  it("reads a piece a route turns on only by name, as Edit quest does", () => {
    expect(
      piecesIn('if (\n  isAdminDesignMixNamed(\n    "edit-quest",\n  )\n) {}'),
    ).toEqual(["edit-quest"]);
    expect(switchedRoutes().get("/quest/[questId]/edit")).toEqual(
      new Set(["edit-quest"]),
    );
  });

  it("names a switched piece no entry visits, and a listed piece that no longer switches", () => {
    const planted = new Map([
      ["/a", new Set(["one", "two"])],
      ["/b", new Set(["three"])],
    ]);
    const pinned: Pinned[] = [
      { route: "/a", pieces: ["one"] },
      { route: "/b", pieces: ["three", "four"] },
      { route: "/gone", pieces: ["five"] },
    ];
    expect(missingPieces(planted, pinned)).toEqual(["/a two"]);
    expect(stalePieces(planted, pinned)).toEqual(["/b four", "/gone five"]);
    expect(
      missingPieces(planted, [...pinned, { route: "/a", pieces: ["two"] }]),
    ).toEqual([]);
  });

  it("visits every piece of every page the design mix switches", () => {
    expect(missingPieces(switched, WIDTH_HARNESS_ROUTES)).toEqual([]);
  });

  it("lists no page or piece the design mix does not switch", () => {
    expect(stalePieces(switched, WIDTH_HARNESS_ROUTES)).toEqual([]);
  });

  it("resolves a pathname to the route Next.js draws", () => {
    expect(resolveRoute("/brands/o1", APP_ROUTES)).toBe("/brands/[id]");
    expect(resolveRoute("/brands/create-brand", APP_ROUTES)).toBe(
      "/brands/create-brand",
    );
    expect(resolveRoute("/brands/brand/b1/TH", APP_ROUTES)).toBe(
      "/brands/brand/[brandId]/[country]",
    );
    expect(resolveRoute("/fees", APP_ROUTES)).toBeNull();
    expect(resolveRoute("/fee", APP_ROUTES)).toBe("/fee");
    // A fixed segment wins whatever order the files are read in, at the
    // first place two matching routes differ.
    for (const routes of [
      ["/a/[id]", "/a/new", "/a/[x]/c", "/a/b/[y]"],
      ["/a/b/[y]", "/a/[x]/c", "/a/new", "/a/[id]"],
    ]) {
      expect(resolveRoute("/a/new", routes)).toBe("/a/new");
      expect(resolveRoute("/a/old", routes)).toBe("/a/[id]");
      expect(resolveRoute("/a/b/c", routes)).toBe("/a/b/[y]");
    }
  });

  it("opens, at each URL, the route the entry names", () => {
    const wrong = WIDTH_HARNESS_ROUTES.map((r) => {
      const { pathname } = new URL(r.url, "http://harness.local");
      const drawn = resolveRoute(pathname, APP_ROUTES) ?? "(not-found)";
      return drawn === r.route
        ? null
        : `${r.url} draws ${drawn}, not ${r.route}`;
    }).filter(Boolean);
    expect(wrong).toEqual([]);
  });

  it("opens only tabs and sections the app names", () => {
    const source = [
      ...APP_FILES,
      ...filesUnder(REDESIGN_ROOT),
      ...filesUnder(join(SRC, "components")),
    ]
      .filter((f) => /\.tsx?$/.test(f) && !isTest(f))
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    const unknown: string[] = [];
    for (const r of WIDTH_HARNESS_ROUTES) {
      for (const [key, value] of new URL(r.url, "http://harness.local")
        .searchParams) {
        if (key !== "tab" && key !== "section") {
          unknown.push(`${r.url}: ${key}`);
        } else if (!source.includes(`"${value}"`)) {
          unknown.push(`${r.url}: ${key} "${value}" is in no source file`);
        }
      }
    }
    expect(unknown).toEqual([]);
  });

  it("opens every member section page, and its merge piece only where it draws", () => {
    const memberRoute = readFileSync(
      join(REDESIGN_ROOT, "member", "MemberRoute.tsx"),
      "utf8",
    );
    const sections = new Set(
      [...memberRoute.matchAll(/section === "([a-z-]+)"/g)].map((m) => m[1]),
    );
    expect(sections.size).toBeGreaterThanOrEqual(10);
    const member = WIDTH_HARNESS_ROUTES.filter(
      (r) => r.route === "/withdraw/[id]",
    );
    const visited = new Set(
      member.map((r) =>
        new URL(r.url, "http://harness.local").searchParams.get("section"),
      ),
    );
    expect([...sections].filter((s) => !visited.has(s))).toEqual([]);
    expect(
      member.filter((r) => r.pieces.includes("merge")).map((r) => r.url),
    ).toEqual(["/withdraw/u1?section=merge"]);
  });

  it("opens the side panel of every redesign folder that draws one, or says why not", () => {
    const opened = new Set(
      WIDTH_HARNESS_ROUTES.flatMap((r) => (r.panel ? [r.panel.folder] : [])),
    );
    const excused = new Set(UNTESTED_PANELS.map((p) => p.folder));
    const drawn = panelFolders();
    expect(drawn.size).toBeGreaterThan(40);
    expect(
      [...drawn].filter((f) => !opened.has(f) && !excused.has(f)).sort(),
    ).toEqual([]);
    // An opener or an excuse for a folder that draws no panel is stale.
    expect([...opened, ...excused].filter((f) => !drawn.has(f))).toEqual([]);
    expect([...excused].filter((f) => opened.has(f))).toEqual([]);
  });

  it("says what each page draws, and which pages the mock draws only in part", () => {
    const problems: string[] = [];
    for (const r of WIDTH_HARNESS_ROUTES) {
      const gaps = r.mockGaps ?? [];
      if (r.heading === null ? gaps.length === 0 : r.heading.trim() === "") {
        problems.push(`${r.url}: no heading (null only with mockGaps)`);
      }
      for (const gap of gaps) {
        if (!/^(GET|POST|PUT|PATCH|DELETE) \/\S+$/.test(gap)) {
          problems.push(`${r.url}: mock gap "${gap}" is not "METHOD /path"`);
        }
      }
      if ((r.expectStatus === 404) !== (r.route === "(not-found)")) {
        problems.push(`${r.url}: expectStatus 404 belongs to (not-found) only`);
      }
    }
    expect(problems).toEqual([]);
  });

  // The harness's own "each declared mock gap still fails" check runs only in
  // `npm run test:e2e:width`, outside CI; this one runs in CI, so a gap the
  // mock starts to serve fails here the day the mock changes (#5728 review
  // round 2, M1). A gap is a read the mock has no endpoint for: a 403 or a
  // 500 means its reason no longer holds either.
  it("each declared mock gap still answers 404 from the mock (drop the ones it now serves)", async () => {
    const stale: string[] = [];
    for (const r of WIDTH_HARNESS_ROUTES) {
      for (const gap of r.mockGaps ?? []) {
        const [method, path] = gap.split(" ");
        const { status } = await handleMockApiRequest({
          method,
          path: path.split("/").filter(Boolean),
          searchParams: new URLSearchParams(),
          body: undefined,
          // The admin the harness signs in as (global-setup.ts).
          role: "super_admin",
        });
        if (status !== 404) stale.push(`${r.url}: ${gap} answers ${status}`);
      }
    }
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

  it("names, for every stacked entry, a list its page opts into stacked cards for", () => {
    const stacked = WIDTH_HARNESS_ROUTES.filter((r) => r.stacked);
    expect(stacked.length).toBeGreaterThanOrEqual(10);
    const problems: string[] = [];
    for (const r of stacked) {
      const sources = r.pieces.flatMap((piece) =>
        filesUnder(join(REDESIGN_ROOT, piece))
          .filter((f) => /\.tsx?$/.test(f) && !isTest(f))
          .map((f) => readFileSync(f, "utf8")),
      );
      if (!sources.some((src) => /\bstacked=\{/.test(src))) {
        problems.push(`${r.url}: no page source passes stacked=`);
      }
      if (!sources.some((src) => src.includes(`"${r.stacked}"`))) {
        problems.push(`${r.url}: no source names the list "${r.stacked}"`);
      }
    }
    expect(problems).toEqual([]);
  });
});

/**
 * #5707 S12, Money queues: every kit DataTable in these pages opts into the
 * stacked cards below 768 px, except the two listed with their reason. A new
 * table added to one of these pages without `stacked` fails here, so a queue
 * cannot slip back to sideways scroll on a phone.
 */
const S12_MONEY_FOLDERS = [
  "withdraw",
  "held",
  "unclaimed",
  "missing",
  "shop-orders-watch",
  "test-orders",
  "untagged",
  "created-conversions",
  "conversions",
  "transactions",
  "refresh",
  "commission",
  "rewards",
  "give-points",
  "referral-payouts",
  "mycashback-users",
  "contested",
  "bulk-attach",
  "stuck-links",
] as const;

const NOT_STACKED: Record<string, string> = {
  "give-points/GivePointsPage.tsx":
    "The greyed list holds no rows (the API keeps no grant list, #4970), so there is no card to draw.",
  "referral-payouts/BonusPanel.tsx":
    "A three-column table inside the side panel, which S10 turns full-screen; not a queue.",
};

/**
 * Each non-test `.tsx` file of these redesign folders that draws a kit
 * DataTable: how many tables it draws, and how many pass `stacked`.
 */
function stackedTableCounts(
  folders: readonly string[],
): { file: string; tables: number; stacked: number }[] {
  const found: { file: string; tables: number; stacked: number }[] = [];
  for (const folder of folders) {
    for (const file of filesUnder(join(REDESIGN_ROOT, folder))) {
      if (!file.endsWith(".tsx") || isTest(file)) continue;
      const source = readFileSync(file, "utf8");
      const tables = (source.match(/<DataTable\b/g) ?? []).length;
      if (tables === 0) continue;
      found.push({
        file: relative(REDESIGN_ROOT, file).split(sep).join("/"),
        tables,
        stacked: (source.match(/\bstacked=\{/g) ?? []).length,
      });
    }
  }
  return found;
}

describe("S12 Money queues opt into stacked cards", () => {
  const found = stackedTableCounts(S12_MONEY_FOLDERS);

  it("finds every table of the seventeen pages (the scan itself works)", () => {
    expect(found.map((f) => f.file).sort()).toEqual(
      [
        "bulk-attach/BulkAttachPage.tsx",
        "commission/CommissionPage.tsx",
        "contested/ContestedPage.tsx",
        "conversions/ConversionListsPage.tsx",
        "created-conversions/CreatedConversionsPage.tsx",
        "give-points/GivePointsPage.tsx",
        "held/HeldConversionsPage.tsx",
        "missing/MissingConversionsPage.tsx",
        "mycashback-users/MyCashbackUsersPage.tsx",
        "referral-payouts/BonusPanel.tsx",
        "referral-payouts/ReferralPayoutsPage.tsx",
        "refresh/RefreshByIds.tsx",
        "refresh/RefreshPreview.tsx",
        "rewards/GivenRewards.tsx",
        "shop-orders-watch/ShopOrdersWatchPage.tsx",
        "stuck-links/StuckLinksPage.tsx",
        "test-orders/TestOrdersPage.tsx",
        "transactions/TransactionsPage.tsx",
        "unclaimed/UnclaimedPage.tsx",
        "untagged/UntaggedOrdersPage.tsx",
        "withdraw/WithdrawPage.tsx",
      ].sort(),
    );
  });

  it("passes stacked to every table, except the two that say why not", () => {
    const missing = found
      .filter((f) => !(f.file in NOT_STACKED) && f.stacked !== f.tables)
      .map((f) => `${f.file}: ${f.stacked} stacked for ${f.tables} tables`);
    expect(missing).toEqual([]);
    const stale = found
      .filter((f) => f.file in NOT_STACKED && f.stacked > 0)
      .map((f) => f.file);
    expect(stale).toEqual([]);
  });

  it("covers every Money and Conversions menu page with a table, or names the chain that takes it", () => {
    const covered = new Set<string>([
      ...S12_MONEY_FOLDERS,
      ...Object.keys(MONEY_MENU_OTHER_CHAIN),
    ]);
    const paths = FRAME_SECTIONS.filter(
      (s) => s.key === "money" || s.key === "conversions",
    ).flatMap((s) => s.groups.flatMap((g) => g.items.map((i) => i.path)));
    const uncovered = paths.flatMap((path) =>
      WIDTH_HARNESS_ROUTES.filter((r) => r.url === path)
        .flatMap((r) => r.pieces)
        .filter((piece) => tableFilesIn(piece).length > 0)
        .filter((piece) => !covered.has(piece))
        .map((piece) => `${path}: ${piece}`),
    );
    expect(uncovered).toEqual([]);
  });

  it("a stacked block's doc never sits between another doc comment and its symbol", () => {
    // A doc block, then at once the `*_STACKED` doc block and its constant:
    // the first doc no longer documents anything (review round 1, L4).
    const pushed = found.flatMap(({ file }) => {
      const source = readFileSync(join(REDESIGN_ROOT, file), "utf8");
      return /\*\/\n\/\*\*(?:(?!\*\/)[\s\S])*\*\/\nconst \w*STACKED\b/.test(
        source,
      )
        ? [file]
        : [];
    });
    expect(pushed).toEqual([]);
  });
});

/**
 * Money and Conversions menu pages another S12 chain takes, with that chain:
 * the frame files them here, but their tables are not Money queues.
 */
const MONEY_MENU_OTHER_CHAIN: Record<string, string> = {
  fee: "Brands and partners (#5760): Fee change history and the withdrawal fee table",
  "rejection-notes":
    "Marketing and quests (#5761): the waiting and saved notes",
};

/** The non-test `.tsx` files of one redesign folder that draw a DataTable. */
function tableFilesIn(folder: string): string[] {
  const dir = join(REDESIGN_ROOT, folder);
  let files: string[];
  try {
    files = filesUnder(dir);
  } catch {
    return [];
  }
  return files.filter(
    (f) =>
      f.endsWith(".tsx") &&
      !isTest(f) &&
      /<DataTable\b/.test(readFileSync(f, "utf8")),
  );
}

/** The S12 page list (`docs/design/admin-redesign/v2/s12-stacked-pages.md`). */
const S12_PAGE_LIST = resolve(
  SRC,
  "../../../docs/design/admin-redesign/v2/s12-stacked-pages.md",
);

/** The page list's `## ` sections: each heading and the text under it. */
function pageListSections(doc: string): { heading: string; body: string }[] {
  return doc
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const end = part.indexOf("\n");
      return { heading: part.slice(0, end).trim(), body: part.slice(end + 1) };
    });
}

/**
 * #5707 S12, Store, Home and Settings (#5780, follow-up #5767): every kit
 * DataTable in these pages opts into the stacked cards below 768 px. The page
 * list files them under their own section, never as unowned or as a dense
 * report that keeps sideways scroll (review round 1, M1), and each width
 * harness entry whose mock draws rows names its list, so
 * `npm run test:e2e:width` checks the cards at 390 and the table from 768.
 */
const S12_STORE_HOME_SETTINGS_FOLDERS = [
  "dashboard",
  "executive-overview",
  "product-access",
  "store-overview",
  "store-banners",
  "store-shops",
  "store-products",
  "store-inventory",
  "store-orders",
  "alert-routing",
  // #5723 slice 2.3: the 30-day counts on Transactional emails.
  "transactional-emails",
] as const;

/** Harness entries of these pages that name no stacked list, and why. */
const S12_STORE_HOME_SETTINGS_UNCHECKED: Record<string, string> = {
  "/product-access":
    "The mock draws no allowlist rows on load, so there is no card to check; the cards are pinned by render tests.",
};

describe("S12 Store, Home and Settings opt into stacked cards (#5780)", () => {
  const folders: readonly string[] = S12_STORE_HOME_SETTINGS_FOLDERS;
  const found = stackedTableCounts(folders);

  it("finds every table of the eleven pages (the scan itself works)", () => {
    expect(found.map((f) => f.file).sort()).toEqual(
      [
        "alert-routing/AlertRoutingPage.tsx",
        "transactional-emails/EmailCountsSection.tsx",
        "dashboard/ShareTable.tsx",
        "executive-overview/ExecutiveSections.tsx",
        "product-access/ProductAccessList.tsx",
        "store-banners/StoreBannersPage.tsx",
        "store-inventory/InventoryPage.tsx",
        "store-orders/StoreOrdersPage.tsx",
        "store-overview/StoreOverviewPage.tsx",
        "store-products/StoreProductsPage.tsx",
        "store-shops/StoreShopsPage.tsx",
      ].sort(),
    );
  });

  it("passes stacked to every table", () => {
    expect(
      found
        .filter((f) => f.stacked !== f.tables)
        .map((f) => `${f.file}: ${f.stacked} stacked for ${f.tables} tables`),
    ).toEqual([]);
  });

  it("files each page under its own section of the page list, never as unowned or as a dense report", () => {
    const sections = pageListSections(readFileSync(S12_PAGE_LIST, "utf8"));
    const own = sections.filter((s) =>
      s.heading.startsWith("Store, Home and Settings"),
    );
    expect(own.map((s) => s.heading)).toEqual([
      "Store, Home and Settings (#5780)",
    ]);
    expect(
      folders.filter((folder) => !own[0].body.includes(`\`${folder}\``)),
    ).toEqual([]);
    const elsewhere = sections
      .filter((s) => s !== own[0])
      .flatMap((s) =>
        folders
          .filter((folder) => s.body.includes(`\`${folder}\``))
          .map((folder) => `${s.heading}: ${folder}`),
      );
    expect(elsewhere).toEqual([]);
  });

  it("names the stacked list on every harness entry of these pages whose mock draws rows", () => {
    const routes = WIDTH_HARNESS_ROUTES.filter((r) =>
      r.pieces.some((piece) => folders.includes(piece)),
    );
    expect(routes.map((r) => r.url).sort()).toEqual(
      [
        "/dashboard",
        "/executive",
        "/product-access",
        "/catalog",
        "/catalog/banners",
        "/catalog/shops",
        "/catalog/products",
        "/catalog/inventory",
        "/catalog/orders",
        "/notifications?tab=ops",
        "/notifications?tab=catalog",
      ].sort(),
    );
    expect(
      routes
        .filter(
          (r) => !r.stacked && !(r.url in S12_STORE_HOME_SETTINGS_UNCHECKED),
        )
        .map((r) => r.url),
    ).toEqual([]);
    expect(
      routes
        .filter((r) => r.stacked && r.url in S12_STORE_HOME_SETTINGS_UNCHECKED)
        .map((r) => r.url),
    ).toEqual([]);
  });
});

describe("the S12 page list names every redesign folder with a table", () => {
  it("each folder that draws a kit DataTable is in the page list, owned or listed as unowned", () => {
    const doc = readFileSync(S12_PAGE_LIST, "utf8");
    const folders = readdirSync(REDESIGN_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((folder) => tableFilesIn(folder).length > 0);
    expect(folders.length).toBeGreaterThan(40);
    expect(folders.filter((folder) => !doc.includes(`\`${folder}\``))).toEqual(
      [],
    );
  });
});
