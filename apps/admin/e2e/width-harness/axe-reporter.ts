import fs from "node:fs";
import path from "node:path";
import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

import {
  AXE_ATTACHMENT,
  AXE_PROJECTS,
  type AxeSweepRow,
  usedAllowEntries,
} from "./axe";
import { AXE_ALLOWLIST } from "./axe-allowlist";
import { WIDTH_HARNESS_ROUTES } from "./routes";

type AxeReporterOptions = { outputDir?: string };

/**
 * Writes the sweep's compact rows and fails a full run whose allowlist
 * excuses a violation that no longer happens.
 */
export default class AxeReporter implements Reporter {
  private readonly outputDir: string;
  private readonly rows: AxeSweepRow[] = [];

  constructor(options: AxeReporterOptions = {}) {
    this.outputDir = options.outputDir ?? "test-results/axe-sweep-report";
  }

  onTestEnd(_test: TestCase, result: TestResult): void {
    const attachment = result.attachments.find(
      (item) => item.name === AXE_ATTACHMENT,
    );
    if (!attachment) return;
    const text = attachment.body
      ? attachment.body.toString("utf8")
      : attachment.path
        ? fs.readFileSync(attachment.path, "utf8")
        : null;
    if (!text) return;
    this.rows.push(JSON.parse(text) as AxeSweepRow);
  }

  onEnd(result: FullResult): void {
    const expected = WIDTH_HARNESS_ROUTES.length * AXE_PROJECTS.length;
    const unexplainedPages = this.rows.filter(
      (row) => row.unexplained.length > 0,
    ).length;
    const allowedNodes = this.rows.reduce(
      (sum, row) => sum + row.allowedNodes,
      0,
    );
    const used = new Set<number>();
    for (const row of this.rows) {
      for (const entry of usedAllowEntries(row.hits, AXE_ALLOWLIST, row)) {
        used.add(AXE_ALLOWLIST.indexOf(entry));
      }
    }
    const stale = AXE_ALLOWLIST.filter((_entry, index) => !used.has(index)).map(
      (entry) =>
        `#${entry.issue} ${entry.rule} ${entry.selectorIncludes}${
          entry.url ? ` ${entry.url}` : ""
        }`,
    );
    const full = this.rows.length === expected;
    fs.mkdirSync(this.outputDir, { recursive: true });
    const summary = {
      routes: WIDTH_HARNESS_ROUTES.length,
      widths: 2,
      themes: 2,
      expected,
      recorded: this.rows.length,
      unexplainedPages,
      allowedNodes,
      status: result.status,
      durationMs: result.duration,
      staleChecked: full,
      stale,
      rows: this.rows.filter((row) => row.hits.length > 0),
    };
    fs.writeFileSync(
      path.join(this.outputDir, "summary.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    console.log(
      `[axe] ${summary.routes} routes × ${summary.widths} widths × ${summary.themes} themes = ${expected}. recorded ${summary.recorded}. unexplained pages ${unexplainedPages}. allowed nodes ${allowedNodes}. ${result.status}. ${result.duration}ms.`,
    );
    if (full && stale.length > 0) {
      throw new Error(
        `Allowlist entries matched nothing (delete them): ${stale.join("; ")}`,
      );
    }
    if (!full) {
      console.log(
        `[axe] allowlist stale check skipped (recorded ${this.rows.length} of ${expected}).`,
      );
    }
  }
}
