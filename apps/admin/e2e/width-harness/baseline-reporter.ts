import fs from "node:fs";
import path from "node:path";
import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

import { FINDING_ATTACHMENT, type HarnessFinding } from "./fixtures";

/**
 * Writes the width harness's baseline (#5705 S8): which pages fail at which
 * width and theme, and why. `baseline.md` is the list for the PR and for the
 * phone work (#5707); `baseline.json` keeps every finding for a later diff.
 */

type Row = {
  url: string;
  project: string;
  status: TestResult["status"];
  finding: HarnessFinding | null;
  /** The first line of each error, for tests that failed or never finished. */
  errors: string[];
};

const WIDTH_ORDER = ["390", "768", "1024", "1280"];

function controls(count: number): string {
  return `${count} control${count === 1 ? "" : "s"} outside`;
}

function problemWords(row: Row): string[] {
  const words: string[] = [];
  const f = row.finding;
  if (f) {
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

export default class BaselineReporter implements Reporter {
  private readonly rows: Row[] = [];
  private readonly outputDir: string;

  constructor(options: { outputDir?: string } = {}) {
    this.outputDir = path.resolve(
      options.outputDir ?? "test-results/width-harness-report",
    );
  }

  onTestEnd(test: TestCase, result: TestResult): void {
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
    fs.mkdirSync(this.outputDir, { recursive: true });
    fs.writeFileSync(
      path.join(this.outputDir, "baseline.json"),
      `${JSON.stringify(this.rows, null, 2)}\n`,
    );
    fs.writeFileSync(
      path.join(this.outputDir, "baseline.md"),
      this.markdown(result),
    );
    console.log(
      `Width harness baseline: ${path.join(this.outputDir, "baseline.md")}`,
    );
  }

  private markdown(result: FullResult): string {
    const byUrl = new Map<string, Row[]>();
    for (const row of this.rows) {
      byUrl.set(row.url, [...(byUrl.get(row.url) ?? []), row]);
    }
    const failing = [...byUrl.entries()]
      .map(([url, rows]) => ({
        url,
        rows: rows
          .filter((r) => r.status !== "passed" && r.status !== "skipped")
          .sort((a, b) => sortProjects(a.project, b.project)),
      }))
      .filter((page) => page.rows.length > 0);
    const passing = [...byUrl.keys()].filter(
      (url) => !failing.some((page) => page.url === url),
    );

    const lines = [
      "# Admin redesign width harness: baseline",
      "",
      `Run status: ${result.status}. Pages: ${byUrl.size}. Tests: ${this.rows.length} (each page at 390, 768, 1024 and 1280 px, in light and dark).`,
      `Pages with a failure: ${failing.length}. Pages that pass everywhere: ${passing.length}.`,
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
          `| \`${page.url}\` | ${projects.join(", ")} | ${problem.replace(/\|/g, "\\|")} |`,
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
    lines.push("## Pages that pass everywhere", "");
    for (const url of passing.sort()) lines.push(`- \`${url}\``);
    lines.push("");
    return lines.join("\n");
  }
}
