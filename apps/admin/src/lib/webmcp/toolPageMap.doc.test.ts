/**
 * #5708 S20: the tool-to-page map in `knowledge/admin/webmcp.md` matches the
 * code. The map says, for each in-page WebMCP read tool, the API route it
 * reads, the admin page that shows the same data, and the role floor that
 * gates it. The code already holds each of those, so each is read from the
 * code here and compared with the table:
 *
 * - the tools: `ADMIN_WEB_READ_TOOLS`, the catalog the panel registers from,
 *   and `WEBMCP_BROWSER_TOOLS`, the tools that read this tab and have no API
 *   route (#5710 E6);
 * - the floors: `WEBMCP_TOOL_ROLE_FLOORS` (`toolRoleFloors.test.ts` pins them
 *   to the API's `@Roles(...)`, and a browser-only tool's to the route that
 *   sends the same report);
 * - the routes: what each tool's handler in `packages/admin-mcp/src/tools.ts`
 *   requests (`toolRoleFloors.test.ts` pins them to the API controllers). A
 *   browser-only tool has no handler there and no route, and its row says
 *   so (`recentProblemsTool.test.ts` pins that its source reaches no API);
 * - the pages: the built redesign pages and the heading each draws
 *   (`WIDTH_HARNESS_ROUTES`, the list the width harness and the agent-contract
 *   sweep share). A browser-only tool shows no page of its own: its row names
 *   the panel that shows the same data, and that panel's label is read from
 *   its source.
 *
 * The second block plants one fault at a time in a copy of the doc and checks
 * that the checker names it, so a check that quietly stops looking fails.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ADMIN_WEB_READ_TOOLS } from "@gogocash/admin-mcp/browser";
import { describe, expect, it } from "vitest";

import { WIDTH_HARNESS_ROUTES } from "../../../e2e/width-harness/routes";
import {
  RECENT_PROBLEMS_TOOL,
  WEBMCP_BROWSER_TOOLS,
  WEBMCP_TOOL_ROLE_FLOORS,
} from "./toolRoleFloors";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");

const DOC = read("knowledge/admin/webmcp.md");
const TOOLS_SOURCE = read("packages/admin-mcp/src/tools.ts");

const SECTION_HEADING = "## Tool-to-page map";
const TABLE_HEADER = [
  "Tool",
  "API route",
  "Page that shows the same data",
  "Role floor",
];

/** The lines under the map's heading, up to the next `## ` heading. */
function sectionOf(markdown: string): string[] | null {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith(SECTION_HEADING));
  if (start === -1) return null;
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith("## "),
  );
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/** The first table in the section, as rows of trimmed cells. */
function tableOf(section: readonly string[]): string[][] | null {
  const first = section.findIndex((line) => line.startsWith("|"));
  if (first === -1) return null;
  const rows: string[][] = [];
  for (
    let index = first;
    index < section.length && section[index].startsWith("|");
    index += 1
  ) {
    rows.push(
      section[index]
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
  }
  return rows;
}

/** A tool's handler in the Admin MCP catalog, up to the next handler. */
function handlerOf(name: string): string | null {
  const signature = `\n  ${name}: async`;
  const at = TOOLS_SOURCE.indexOf(signature);
  if (at === -1 || TOOLS_SOURCE.indexOf(signature, at + 1) !== -1) return null;
  const rest = TOOLS_SOURCE.slice(at + signature.length);
  const next = rest.search(/\n {2}\w+: async/);
  return next === -1 ? rest : rest.slice(0, next);
}

/**
 * Whether `handler` requests `route`. A `:id` segment is the template hole the
 * handler fills (`/admin/withdrawals/${encodeURIComponent(id)}`), and a query
 * string or a trailing hole may follow the route.
 */
function requests(handler: string, route: string): boolean {
  const source = route
    .split(/:[a-z]+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\$\\{[^}]*\\}");
  return new RegExp(`[\`"']${source}(?:[?$\`"']|$)`).test(handler);
}

/**
 * What a browser-only tool's row says in place of a route and a page: the
 * words, and the source that still draws the panel the row names. The words
 * are prose, so they are typed here; the claims in them are pinned elsewhere
 * (the tool reaches no API in `recentProblemsTool.test.ts`; the panel's label
 * is read from its source below).
 */
const BROWSER_ROWS: Readonly<
  Record<
    string,
    { route: string; page: string; panelFile: string; panelLabel: string }
  >
> = {
  [RECENT_PROBLEMS_TOOL]: {
    route: "none (reads this tab's problem log)",
    page: "Report this problem panel, under any error line or toast (no page of its own)",
    panelFile: "apps/admin/src/redesign/ui/ReportProblem.tsx",
    panelLabel: "Report this problem",
  },
};

/** What is wrong with a browser-only tool's route and page cells; empty when right. */
function browserRowProblems(
  tool: string,
  routeCell: string,
  pageCell: string,
): string[] {
  const expected = BROWSER_ROWS[tool];
  if (!expected) return [`${tool} has no expected row text in this test`];
  const problems: string[] = [];
  if (routeCell !== expected.route) {
    problems.push(
      `${tool}: the route cell is "${routeCell}", not "${expected.route}"`,
    );
  }
  if (pageCell !== expected.page) {
    problems.push(
      `${tool}: the page cell is "${pageCell}", not "${expected.page}"`,
    );
  }
  if (!read(expected.panelFile).includes(expected.panelLabel)) {
    problems.push(
      `${tool}: ${expected.panelFile} no longer says "${expected.panelLabel}"`,
    );
  }
  return problems;
}

/** What is wrong with the page cell of one row; empty when it is right. */
function pageProblems(tool: string, cell: string): string[] {
  const problems: string[] = [];
  for (const entry of cell.split("; ")) {
    const match = /^(.+) \(`(\/[^`]*)`\)$/.exec(entry);
    if (!match) {
      problems.push(
        `${tool}: "${entry}" is not a page written as Label (\`/path\`)`,
      );
      continue;
    }
    const [, label, path] = match;
    const byUrl = WIDTH_HARNESS_ROUTES.find((route) => route.url === path);
    const byRoute = WIDTH_HARNESS_ROUTES.some((route) => route.route === path);
    if (!byUrl && !byRoute) {
      problems.push(`${tool}: ${path} is not a built redesign page`);
      continue;
    }
    // A record page (`/withdraw/[id]`) is headed with the record's name, so
    // only a page with its own address has a heading to match.
    if (byUrl && byUrl.heading !== null && label !== byUrl.heading) {
      problems.push(
        `${tool}: ${path} is headed "${byUrl.heading}", the doc says "${label}"`,
      );
    }
  }
  return problems;
}

/** Every way the doc's map disagrees with the code; empty when it agrees. */
function mapProblems(markdown: string): string[] {
  const section = sectionOf(markdown);
  if (!section) return [`no "${SECTION_HEADING}" section`];
  const rows = tableOf(section);
  if (!rows) return ["the section has no table"];
  if (rows[0].join(" | ") !== TABLE_HEADER.join(" | ")) {
    return [`the header is ${rows[0].join(" | ")}`];
  }

  const problems: string[] = [];
  const catalog: readonly string[] = ADMIN_WEB_READ_TOOLS;
  const browserOnly: readonly string[] = WEBMCP_BROWSER_TOOLS;
  const seen = new Map<string, number>();
  // Row 0 is the header and row 1 the divider.
  for (const cells of rows.slice(2)) {
    const [toolCell, routeCell, pageCell, floorCell] = cells;
    const tool = /^`([a-z_]+)`$/.exec(toolCell ?? "")?.[1];
    if (!tool) {
      problems.push(`"${toolCell}" is not a tool written as \`name\``);
      continue;
    }
    seen.set(tool, (seen.get(tool) ?? 0) + 1);
    if (!catalog.includes(tool) && !browserOnly.includes(tool)) {
      problems.push(`${tool} is not a read tool`);
      continue;
    }

    const floor = /^`([a-z]+)`$/.exec(floorCell ?? "")?.[1];
    if (floor !== WEBMCP_TOOL_ROLE_FLOORS[tool]) {
      problems.push(
        `${tool}: the doc says floor ${floor}, the code says ${WEBMCP_TOOL_ROLE_FLOORS[tool]}`,
      );
    }

    if (browserOnly.includes(tool)) {
      problems.push(
        ...browserRowProblems(tool, routeCell ?? "", pageCell ?? ""),
      );
      continue;
    }

    const route = /^`GET (\/[^`\s]*)`$/.exec(routeCell ?? "")?.[1];
    const handler = handlerOf(tool);
    if (!route) {
      problems.push(`${tool}: "${routeCell}" is not \`GET /route\``);
    } else if (!handler || !requests(handler, route)) {
      problems.push(`${tool}: its handler does not request ${route}`);
    }

    problems.push(...pageProblems(tool, pageCell ?? ""));
  }

  for (const tool of [...catalog, ...browserOnly]) {
    const count = seen.get(tool) ?? 0;
    if (count === 0) problems.push(`${tool} has no row`);
    if (count > 1) problems.push(`${tool} has ${count} rows`);
  }
  return problems;
}

describe("the tool-to-page map in knowledge/admin/webmcp.md (#5708 S20)", () => {
  it("agrees with the tool catalog, the role floors, the handlers' routes and the built pages", () => {
    expect(mapProblems(DOC)).toEqual([]);
  });

  // The three reads of S18 call routes that no page calls: their row names the
  // page that shows the same numbers, and the doc says the route is unread. The
  // contract of each says so first, so the doc quotes the code.
  it.each([
    ["get_dashboard_numbers", "packages/contracts/src/admin-v2-money-home.ts"],
    [
      "get_withdrawal_detail",
      "packages/contracts/src/admin-v2-withdrawal-detail.ts",
    ],
    ["get_member_summary", "packages/contracts/src/admin-v2-member-summary.ts"],
  ])("%s: its contract still says no page reads the route", (tool, file) => {
    const comments = read(file).replace(/\s*\n\s*\*?\s*/g, " ");
    expect(comments).toContain(`for the read tool \`${tool}\``);
    expect(comments).toContain("No admin page reads it");
  });
});

describe("the map checker names each fault planted in a copy of the doc", () => {
  /** The doc with `from` replaced by `to`; `from` must be in the doc. */
  function plant(from: string, to: string): string {
    expect(DOC, `the doc contains ${from}`).toContain(from);
    expect(from).not.toBe(to);
    return DOC.replace(from, to);
  }

  /** The row of `tool`, as written in the doc. */
  function rowOf(tool: string): string {
    const row = DOC.split("\n").find((line) =>
      line.startsWith(`| \`${tool}\` |`),
    );
    expect(row, `${tool} has a row`).toBeDefined();
    return row as string;
  }

  it("a missing section", () => {
    expect(mapProblems(plant(SECTION_HEADING, "## Other"))).toEqual([
      `no "${SECTION_HEADING}" section`,
    ]);
  });

  it("a changed header", () => {
    expect(mapProblems(plant("| Role floor |", "| Floor |"))).toEqual([
      `the header is ${TABLE_HEADER.slice(0, 3).join(" | ")} | Floor`,
    ]);
  });

  it("the same table under another heading", () => {
    // The checker reads the map's own section, so a right-looking table
    // elsewhere in the doc does not stand in for it.
    const table = (sectionOf(DOC) ?? []).filter((line) => line.startsWith("|"));
    expect(table.length).toBeGreaterThan(ADMIN_WEB_READ_TOOLS.length);
    const planted = `${DOC.split("\n")
      .filter((line) => !table.includes(line))
      .join("\n")}\n## Elsewhere\n\n${table.join("\n")}\n`;
    expect(mapProblems(planted)).toEqual(["the section has no table"]);
  });

  it("a missing row", () => {
    const row = rowOf("get_fee_rate");
    expect(mapProblems(plant(`${row}\n`, ""))).toEqual([
      "get_fee_rate has no row",
    ]);
  });

  it("a duplicated row", () => {
    const row = rowOf("list_markets");
    expect(mapProblems(plant(row, `${row}\n${row}`))).toEqual([
      "list_markets has 2 rows",
    ]);
  });

  it("a row for a tool the panel does not offer", () => {
    const row = rowOf("list_markets");
    const planted = row.replace("`list_markets`", "`write_markets`");
    expect(mapProblems(plant(row, `${row}\n${planted}`))).toEqual([
      "write_markets is not a read tool",
    ]);
  });

  it("a different role floor", () => {
    const row = rowOf("get_fee_rate");
    expect(
      mapProblems(plant(row, row.replace(/`viewer` \|$/, "`superadmin` |"))),
    ).toEqual([
      "get_fee_rate: the doc says floor superadmin, the code says viewer",
    ]);
  });

  it("a route the handler does not request", () => {
    const row = rowOf("list_withdrawals");
    expect(
      mapProblems(
        plant(row, row.replace("`GET /admin/withdraw-all`", "`GET /withdraw`")),
      ),
    ).toEqual(["list_withdrawals: its handler does not request /withdraw"]);
  });

  it("a route with an id written without the id", () => {
    const row = rowOf("get_withdrawal_detail");
    expect(
      mapProblems(
        plant(
          row,
          row.replace(
            "`GET /admin/withdrawals/:id`",
            "`GET /admin/withdrawals`",
          ),
        ),
      ),
    ).toEqual([
      "get_withdrawal_detail: its handler does not request /admin/withdrawals",
    ]);
  });

  it("a page that is not built", () => {
    const row = rowOf("get_fee_rate");
    expect(
      mapProblems(plant(row, row.replace("(`/fee`)", "(`/fees`)"))),
    ).toEqual(["get_fee_rate: /fees is not a built redesign page"]);
  });

  it("a page named by another heading than the one it draws", () => {
    const row = rowOf("get_fee_rate");
    expect(
      mapProblems(plant(row, row.replace("Fee structure (", "Fees ("))),
    ).toEqual([
      'get_fee_rate: /fee is headed "Fee structure", the doc says "Fees"',
    ]);
  });

  it("a page cell that is not a list of pages", () => {
    const row = rowOf("get_fee_rate");
    expect(
      mapProblems(plant(row, row.replace("Fee structure (`/fee`)", "Fees"))),
    ).toEqual([
      'get_fee_rate: "Fees" is not a page written as Label (`/path`)',
    ]);
  });

  describe("a browser-only tool's row (#5710 E6)", () => {
    const expected = BROWSER_ROWS[RECENT_PROBLEMS_TOOL];

    it("a missing row", () => {
      const row = rowOf(RECENT_PROBLEMS_TOOL);
      expect(mapProblems(plant(`${row}\n`, ""))).toEqual([
        `${RECENT_PROBLEMS_TOOL} has no row`,
      ]);
    });

    it("a duplicated row", () => {
      const row = rowOf(RECENT_PROBLEMS_TOOL);
      expect(mapProblems(plant(row, `${row}\n${row}`))).toEqual([
        `${RECENT_PROBLEMS_TOOL} has 2 rows`,
      ]);
    });

    it("a different role floor", () => {
      const row = rowOf(RECENT_PROBLEMS_TOOL);
      expect(
        mapProblems(plant(row, row.replace(/`viewer` \|$/, "`superadmin` |"))),
      ).toEqual([
        `${RECENT_PROBLEMS_TOOL}: the doc says floor superadmin, the code says viewer`,
      ]);
    });

    it("an API route written where the row says there is none", () => {
      const row = rowOf(RECENT_PROBLEMS_TOOL);
      expect(
        mapProblems(
          plant(row, row.replace(expected.route, "`GET /admin/profile`")),
        ),
      ).toEqual([
        `${RECENT_PROBLEMS_TOOL}: the route cell is "\`GET /admin/profile\`", not "${expected.route}"`,
      ]);
    });

    it("a page the tool does not have", () => {
      const row = rowOf(RECENT_PROBLEMS_TOOL);
      expect(
        mapProblems(
          plant(row, row.replace(expected.page, "Brands (`/brands`)")),
        ),
      ).toEqual([
        `${RECENT_PROBLEMS_TOOL}: the page cell is "Brands (\`/brands\`)", not "${expected.page}"`,
      ]);
    });
  });
});
