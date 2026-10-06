import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { currentPrivacyNoticeMarkdown } from "@mobile/legal/currentPrivacyNoticeMarkdown";
import {
  parseLegalMarkdown,
  type LegalMarkdownBlock,
} from "@mobile/legal/legalMarkdown";

/*
 * The sensitive-field disposition register (docs/migration/disposition-register.md,
 * #3027) cites the privacy notice by "notice §6 row N". Its lint reads the citable
 * rows from docs/migration/notice-section6.json rather than from this app, so this
 * test keeps that file equal to the live notice members see: the 3.0 base after
 * every currentPrivacyNoticeMarkdown patch, parsed the way the legal screen
 * parses it. When the notice changes its version or its §6 rows, this fails until
 * the JSON is updated and every register basis is checked against the new rows.
 */
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repoRoot = resolve(mobileRoot, "../..");
const SECTION6_FILE = "docs/migration/notice-section6.json";
const NOTICE_SOURCE = "apps/app/src/legal/currentPrivacyNoticeMarkdown.ts";
const REVISIT = `update ${SECTION6_FILE} and re-check every "notice §6 row N" basis in docs/migration/disposition-register.md`;

const recorded: unknown = JSON.parse(
  readFileSync(resolve(repoRoot, SECTION6_FILE), "utf8"),
);
const blocks = parseLegalMarkdown(currentPrivacyNoticeMarkdown);

type TableBlock = Extract<LegalMarkdownBlock, { kind: "table" }>;

/**
 * The row numbers of the first table under the `occurrence`-th `## 6.` heading
 * (0 English, 1 Thai), whose number column is headed `numberHeader`.
 */
function section6(
  occurrence: number,
  numberHeader: string,
): { heading: string; rows: number[] } {
  const starts = blocks.flatMap((block, index) =>
    block.kind === "heading" && block.level === 2 && /^6\.\s/.test(block.text)
      ? [index]
      : [],
  );
  const start = starts[occurrence];
  expect(start, `## 6. heading #${occurrence + 1}`).toBeDefined();
  let table: TableBlock | undefined;
  for (const block of blocks.slice(start + 1)) {
    if (block.kind === "heading" && block.level <= 2) break;
    if (block.kind === "table") {
      table = block;
      break;
    }
  }
  expect(table, `§6 table #${occurrence + 1}`).toBeDefined();
  expect(table!.headers[0]).toBe(numberHeader);
  for (const row of table!.rows) expect(row[0]).toMatch(/^\d+$/);
  const heading = blocks[start];
  return {
    heading: heading.kind === "heading" ? heading.text : "",
    rows: table!.rows.map((row) => Number(row[0])),
  };
}

function versions(label: string): string[] {
  return [
    ...currentPrivacyNoticeMarkdown.matchAll(
      new RegExp(`^\\*\\*${label}:\\*\\* (.+)$`, "gm"),
    ),
  ].map((match) => match[1].trim());
}

describe("notice-section6.json matches the live Privacy Notice (#3027)", () => {
  it("records the live notice's version and English §6 row numbers", () => {
    const english = section6(0, "#");
    expect(english.heading).toBe(
      "6. Purposes, Legal Bases, and Retention Periods",
    );
    const version = versions("Version");
    expect(version, "one English version line").toHaveLength(1);

    expect(recorded, REVISIT).toStrictEqual({
      notice: "privacy",
      source: NOTICE_SOURCE,
      version: version[0],
      section: 6,
      rows: english.rows,
    });
    expect(existsSync(resolve(repoRoot, NOTICE_SOURCE))).toBe(true);
  });

  it("the Thai copy has the same version and §6 row numbers", () => {
    expect(versions("เวอร์ชัน")).toStrictEqual(versions("Version"));
    expect(section6(1, "ลำดับ").rows).toStrictEqual(section6(0, "#").rows);
  });
});
