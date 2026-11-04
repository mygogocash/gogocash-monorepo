import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  FIXTURE_PREVIEW_OLDER_SERVER,
  FIXTURE_SUMMARY,
} from "./refreshFixtures";

/**
 * #5211: page 22's tests draw the month preview from FIXTURE_SUMMARY, and no
 * sample-data mock serves `POST /admin/money-operations/involve-refresh/preview`,
 * so the fixture and `PartnerRefreshSummary` are the admin's only copies of
 * the server's answer. Their keys are read from the API's source, as
 * `heldConversions.contract-parity.test.ts` reads its service. Each block is
 * captured exactly once and then read inside, so a key renamed, added or
 * dropped on either side fails here.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const SERVICE_PATH =
  "apps/api/src/admin/money-operations/admin-money-operations.service.ts";
const CLIENT_PATH = "apps/admin/src/lib/api/moneyOperationsApi.ts";

function source(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

/** The first group of the one match of `pattern` in `text`. */
function captureOnce(
  text: string,
  pattern: RegExp,
  what: string,
  path: string,
): string {
  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  const found = [...text.matchAll(new RegExp(pattern.source, flags))];
  const group = found.length === 1 ? found[0][1] : undefined;
  if (group === undefined) {
    throw new Error(
      `Expected one ${what} in ${path}, found ${found.length}. ` +
        "If it was renamed or moved, update this guard; do not delete it.",
    );
  }
  return group;
}

/** The keys of an object literal or type, at `indent` spaces. */
function keysAt(body: string, indent: number): string[] {
  const key = new RegExp(`^ {${indent}}([A-Za-z_][A-Za-z0-9_]*)\\??[:,]`, "gm");
  return [...body.matchAll(key)].map((match) => match[1]);
}

/** `summarizeCohortPreview`'s answer, which every month preview spreads in. */
function diffBlock(): string {
  const method = captureOnce(
    source(SERVICE_PATH),
    /\n {2}private summarizeCohortPreview\(([\s\S]*?)\n {2}\}\n/,
    "summarizeCohortPreview",
    SERVICE_PATH,
  );
  return captureOnce(
    method,
    /\n {4}return \{\n([\s\S]*?)\n {4}\};/,
    "summarizeCohortPreview's return",
    SERVICE_PATH,
  );
}

/** What `previewInvolveRefresh` (page 22's preview) sends around that answer. */
function previewBlock(): string {
  const method = captureOnce(
    source(SERVICE_PATH),
    /\n {2}async previewInvolveRefresh\(([\s\S]*?)\n {2}\}\n/,
    "previewInvolveRefresh",
    SERVICE_PATH,
  );
  return captureOnce(
    method,
    /\n {4}const summary = \{\n([\s\S]*?)\n {4}\};/,
    "previewInvolveRefresh's summary",
    SERVICE_PATH,
  );
}

/** The body of one of the admin's exported object types. */
function clientTypeBlock(name: string): string {
  return captureOnce(
    source(CLIENT_PATH),
    new RegExp(`\\nexport type ${name} = \\{\\n([\\s\\S]*?)\\n\\};`),
    name,
    CLIENT_PATH,
  );
}

/** The keys of one of the admin's exported object types. */
function clientTypeKeys(name: string): string[] {
  return keysAt(clientTypeBlock(name), 2).sort();
}

describe("the month preview: page 22's fixture and type against the API's source (#5211)", () => {
  it("FIXTURE_SUMMARY and PartnerRefreshSummary carry exactly the keys the API's month preview sends, new_rows_by_status among them", () => {
    const preview = previewBlock();
    expect(preview).toMatch(/^ {6}\.\.\.diff,$/m);
    const apiKeys = [...keysAt(diffBlock(), 6), ...keysAt(preview, 6)].sort();
    expect(apiKeys).toContain("new_rows_by_status");
    expect(Object.keys(FIXTURE_SUMMARY).sort()).toEqual(apiKeys);
    expect(clientTypeKeys("PartnerRefreshSummary")).toEqual(apiKeys);
    // A server before #5211 PR 3 sends the same answer without the new field.
    expect(Object.keys(FIXTURE_PREVIEW_OLDER_SERVER.summary).sort()).toEqual(
      apiKeys.filter((key) => key !== "new_rows_by_status"),
    );
  });

  it("the API builds new_rows_by_status as it builds transitions, and newly_approved with the same count and exact payout_by_currency; the admin's CountAndCommission carries exactly those keys (#5211 round 2)", () => {
    const diff = diffBlock();
    const builderOf = (key: string) =>
      captureOnce(
        diff,
        new RegExp(
          `^ {6}${key}: ([A-Za-z_][A-Za-z0-9_]*)\\([A-Za-z_][A-Za-z0-9_]*\\),$`,
          "m",
        ),
        `${key}'s builder`,
        SERVICE_PATH,
      );
    const functionBody = (name: string) =>
      captureOnce(
        source(SERVICE_PATH),
        new RegExp(`\\nfunction ${name}\\(([\\s\\S]*?)\\n\\}\\n`),
        `function ${name}`,
        SERVICE_PATH,
      );
    const perKey = builderOf("new_rows_by_status");
    expect(builderOf("transitions")).toBe(perKey);
    const entry = builderOf("newly_approved");
    // The per-key builder gives every key the entry builder's answer.
    expect(functionBody(perKey)).toMatch(
      new RegExp(`\\[key, ${entry}\\(money\\)\\]`),
    );
    const answer = captureOnce(
      functionBody(entry),
      /\n {2}return \{\n([\s\S]*?)\n {2}\};/,
      `${entry}'s answer`,
      SERVICE_PATH,
    );
    expect(answer).toMatch(/^ {4}payout_by_currency: sumDecimalsByCurrency\(/m);
    // Its keys: those it always sends, and the one it adds when needed.
    const sometimes = [
      ...answer.matchAll(/\{ ([A-Za-z_][A-Za-z0-9_]*): /g),
    ].map((match) => match[1]);
    const apiKeys = [...keysAt(answer, 4), ...sometimes].sort();
    expect(apiKeys).toEqual(["count", "payout_by_currency", "payout_unknown"]);
    expect(clientTypeKeys("CountAndCommission")).toEqual(apiKeys);
    const summaryType = clientTypeBlock("PartnerRefreshSummary");
    expect(summaryType).toMatch(
      /^ {2}new_rows_by_status\?: Record<string, CountAndCommission>;$/m,
    );
    expect(summaryType).toMatch(/^ {2}newly_approved: CountAndCommission;$/m);
    const entries = [
      ...Object.values(FIXTURE_SUMMARY.transitions),
      ...Object.values(FIXTURE_SUMMARY.new_rows_by_status ?? {}),
      FIXTURE_SUMMARY.newly_approved,
    ];
    expect(entries).toHaveLength(4);
    for (const value of entries) {
      expect(apiKeys).toEqual(expect.arrayContaining(Object.keys(value)));
    }
  });
});
