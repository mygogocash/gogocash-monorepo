import fs from "node:fs";
import path from "node:path";
import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

import { compareMockGaps } from "./drawn";
import {
  FINDING_ATTACHMENT,
  WIDTH_HARNESS_PROJECTS,
  WIDTH_HARNESS_THEMES,
  type HarnessFinding,
} from "./model";
import { WIDTH_HARNESS_ROUTES } from "./routes";

/**
 * Writes the width harness's baseline (#5705 S8): which pages fail at which
 * width and theme, and why. `baseline.md` is the list for the PR and for the
 * phone work (#5707); `baseline.json` keeps every finding for a later diff.
 *
 * Only a full run (every page in every project) writes those two files. A
 * partial run (`--grep`, `--project`, `--last-failed`, a shard) writes
 * `baseline-partial.md` and `.json`, says which projects it ran, and never
 * calls a page "passes everywhere".
 */

type Row = {
  url: string;
  project: string;
  status: TestResult["status"];
  finding: HarnessFinding | null;
  /** The first line of each error, for tests that failed or never finished. */
  errors: string[];
};

/** The pages and projects a full run measures. */
type Expected = { urls: readonly string[]; projects: readonly string[] };

const WIDTH_ORDER = ["360", "390", "768", "1024", "1280", "1920"];

function controls(count: number): string {
  return `${count} control${count === 1 ? "" : "s"} outside`;
}

function problemWords(row: Row): string[] {
  const words: string[] = [];
  const f = row.finding;
  if (f) {
    const gaps = compareMockGaps(f.mockGaps ?? [], f.mockErrors ?? []);
    for (const call of gaps.undeclared) {
      words.push(`the mock could not answer ${call}`);
    }
    for (const call of gaps.answered) {
      words.push(`the mock now answers ${call}: drop it from mockGaps`);
    }
    for (const error of f.pageErrors ?? []) {
      words.push(`the page threw: ${error}`);
    }
    if (f.overflow > 1) words.push(`scrolls sideways ${f.overflow}px`);
    if (f.controlsOutside.length > 0) {
      words.push(controls(f.controlsOutside.length));
    }
    const p = f.panel;
    if (p && !p.opened) {
      words.push(p.problem ? `panel: ${p.problem}` : "panel did not open");
    } else if (p) {
      if (!p.focusMovedIn) words.push("panel: focus stayed outside");
      if (p.controlsOutside.length > 0) {
        words.push(`panel: ${controls(p.controlsOutside.length)}`);
      }
      if (p.problem) words.push(`panel: ${p.problem}`);
      else if (!p.closed) words.push("panel did not close");
      else if (!p.focusReturned) words.push("panel: focus not returned");
    }
  }
  if (!f || (words.length === 0 && row.status !== "passed")) {
    words.push(`did not finish: ${row.errors[0] ?? row.status}`);
  }
  return words;
}

function sortProjects(a: string, b: string): number {
  const [wa, ta] = a.split("-");
  const [wb, tb] = b.split("-");
  return (
    WIDTH_ORDER.indexOf(wa) - WIDTH_ORDER.indexOf(wb) || ta.localeCompare(tb)
  );
}

/** "390, 768 and 1024": a list in words. */
function list(items: readonly string[]): string {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A test that measured its page (not skipped or cut short). */
const measured = (row: Row) =>
  row.finding !== null &&
  row.status !== "skipped" &&
  row.status !== "interrupted";

export default class BaselineReporter implements Reporter {
  private readonly rows: Row[] = [];
  private readonly outputDir: string;
  private readonly expected: Expected;

  constructor(options: { outputDir?: string; expected?: Expected } = {}) {
    this.outputDir = path.resolve(
      options.outputDir ?? "test-results/width-harness-report",
    );
    this.expected = options.expected ?? {
      urls: WIDTH_HARNESS_ROUTES.map((r) => r.url),
      projects: WIDTH_HARNESS_PROJECTS,
    };
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // Each page's check is titled with its URL. Another spec that shares the
    // config (`phone-top.spec.ts`, #5707) names no page, so it is no row.
    if (!this.expected.urls.includes(test.title)) return;
    const attachment = result.attachments.find(
      (a) => a.name === FINDING_ATTACHMENT && a.body,
    );
    this.rows.push({
      url: test.title,
      project: test.parent.project()?.name ?? "",
      status: result.status,
      finding: attachment?.body
        ? (JSON.parse(attachment.body.toString("utf8")) as HarnessFinding)
        : null,
      errors: result.errors.map((e) =>
        (e.message ?? String(e.value ?? ""))
          // Playwright colours its messages for a terminal.
          .replace(/\u001b\[[0-9;]*m/g, "")
          .split("\n")[0]
          .slice(0, 200),
      ),
    });
  }

  onEnd(result: FullResult): void {
    // `--list` and a run with nothing selected leave the last report alone.
    if (this.rows.length === 0) return;
    const full = this.isFullRun();
    const name = full ? "baseline" : "baseline-partial";
    fs.mkdirSync(this.outputDir, { recursive: true });
    fs.writeFileSync(
      path.join(this.outputDir, `${name}.json`),
      `${JSON.stringify(this.rows, null, 2)}\n`,
    );
    fs.writeFileSync(
      path.join(this.outputDir, `${name}.md`),
      this.markdown(result, full),
    );
    console.log(
      `Width harness ${full ? "baseline" : "partial run (the full baseline is unchanged)"}: ${path.join(this.outputDir, `${name}.md`)}`,
    );
  }

  /** Every expected page measured in every expected project. */
  private isFullRun(): boolean {
    const done = new Set(
      this.rows.filter(measured).map((r) => `${r.project} ${r.url}`),
    );
    return this.expected.urls.every((url) =>
      this.expected.projects.every((project) => done.has(`${project} ${url}`)),
    );
  }

  private markdown(result: FullResult, full: boolean): string {
    const byUrl = new Map<string, Row[]>();
    for (const row of this.rows) {
      byUrl.set(row.url, [...(byUrl.get(row.url) ?? []), row]);
    }
    const ran = [...new Set(this.rows.map((r) => r.project))].sort(
      sortProjects,
    );
    const failing = [...byUrl.entries()]
      .map(([url, rows]) => ({
        url,
        rows: rows
          .filter((r) => r.status !== "passed" && r.status !== "skipped")
          .sort((a, b) => sortProjects(a.project, b.project)),
      }))
      .filter((page) => page.rows.length > 0);
    const isFailing = (url: string) => failing.some((p) => p.url === url);
    // Passed, but part of the page is the mock's error, not its data.
    const partly = [...byUrl.entries()]
      .filter(([url]) => !isFailing(url))
      .map(([url, rows]) => ({
        url,
        gaps: [...new Set(rows.flatMap((r) => r.finding?.mockGaps ?? []))],
      }))
      .filter((page) => page.gaps.length > 0);
    const passing = [...byUrl.entries()]
      .filter(
        ([url, rows]) =>
          !isFailing(url) &&
          !partly.some((p) => p.url === url) &&
          ran.every((project) =>
            rows.some(
              (r) =>
                r.project === project && r.status === "passed" && measured(r),
            ),
          ),
      )
      .map(([url]) => url);

    const widths = WIDTH_ORDER.filter((w) =>
      ran.some((p) => p.startsWith(`${w}-`)),
    );
    const themes = WIDTH_HARNESS_THEMES.filter((t) =>
      ran.some((p) => p.endsWith(`-${t}`)),
    );
    const lines = [
      "# Admin redesign width harness: baseline",
      "",
      full
        ? `Run status: ${result.status}. Pages: ${byUrl.size}. Tests: ${this.rows.length} (each page at ${list(widths)} px, in ${list(themes)}).`
        : `Partial run, so baseline.md is unchanged. Run status: ${result.status}. ${byUrl.size} of ${this.expected.urls.length} pages, ${this.rows.length} tests, in these projects only: ${ran.join(", ")}.`,
      `Pages with a failure: ${failing.length}. Pages partly measured on the mock: ${partly.length}. ${
        full
          ? `Pages that pass everywhere: ${passing.length}.`
          : `Pages that passed in every project this run measured: ${passing.length}.`
      }`,
      "",
      "## Pages that fail",
      "",
      "| Page | Width and theme | Problem |",
      "| --- | --- | --- |",
    ];
    for (const page of failing) {
      // One line per distinct problem, with the widths and themes it shows at.
      const where = new Map<string, string[]>();
      for (const row of page.rows) {
        const key = problemWords(row).join("; ");
        where.set(key, [...(where.get(key) ?? []), row.project]);
      }
      for (const [problem, projects] of where) {
        lines.push(
          `| \`${page.url}\` | ${projects.join(", ")} | ${problem.replaceAll("\\", "\\\\").replaceAll("|", "\\|")} |`,
        );
      }
    }
    lines.push("", "## What sticks out, at the narrowest failing width", "");
    for (const page of failing) {
      const outside = (f: HarnessFinding): string[] => [
        ...f.controlsOutside.map((c) => `control outside: ${c}`),
        ...(f.panel?.controlsOutside ?? []).map(
          (c) => `control outside, in the open panel: ${c}`,
        ),
      ];
      const first = page.rows.find(
        (r) =>
          r.finding &&
          (r.finding.culprits.length > 0 || outside(r.finding).length > 0),
      );
      if (!first?.finding) continue;
      lines.push(`### \`${page.url}\` (${first.project})`, "");
      for (const culprit of first.finding.culprits) {
        lines.push(`- pushes the page wider: ${culprit}`);
      }
      const items = outside(first.finding);
      for (const item of items.slice(0, 8)) lines.push(`- ${item}`);
      if (items.length > 8) {
        lines.push(`- and ${items.length - 8} more controls outside`);
      }
      lines.push("");
    }
    lines.push(
      "## Partly measured on the mock",
      "",
      "These pages passed, but the mock has no endpoint for part of each, so that part drew an error in place of its data and was never measured.",
      "",
    );
    for (const page of partly.sort((a, b) => a.url.localeCompare(b.url))) {
      lines.push(`- \`${page.url}\`: ${page.gaps.join(", ")}`);
    }
    lines.push(
      "",
      full
        ? "## Pages that pass everywhere"
        : "## Pages that passed in every project this run measured",
      "",
    );
    for (const url of passing.sort()) lines.push(`- \`${url}\``);
    lines.push("");
    return lines.join("\n");
  }
}
