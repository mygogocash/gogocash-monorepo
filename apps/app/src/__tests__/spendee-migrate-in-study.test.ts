import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { SPEND_IMPORT_APPS } from "@mobile/spend/spendImportApps";

/*
 * #2514 / GGC-299 / GGC-307 — Spendee study-case for easy migrate-in.
 * Internal draft only. Do not ship, publish, or message Spendee users.
 * Parser already fails closed on legacy .xls; the in-app step must not
 * tell the member to pick a format we cannot read.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const repoRoot = path.resolve(mobileRoot, "../..");

function readRepo(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const SPENDEE_XLSX_STEP = "Choose CSV or XLSX, and the longest period offered";

describe("Spendee study-case (#2514)", () => {
  it("is an internal knowledge draft that forbids publishing or messaging Spendee users", () => {
    const study = readRepo("knowledge/product/spendee-migrate-in.md");
    expect(study).toMatch(/Do not ship, publish, or message Spendee users/i);
    expect(study).not.toMatch(/https?:\/\/(www\.)?spendee\.com\/blog/i);
    expect(study).not.toMatch(/mailto:.*spendee/i);
    expect(study).toContain("audience:internal");
  });

  it("Spendee in-app export step asks for XLSX, not legacy XLS", () => {
    const spendee = SPEND_IMPORT_APPS.find((app) => app.id === "spendee");
    expect(spendee?.theirSteps).toContain(SPENDEE_XLSX_STEP);
    expect(spendee?.theirSteps.join("\n")).not.toMatch(/\bXLS\b/);
    expect(translateCopy(SPENDEE_XLSX_STEP, "th")).not.toBe(SPENDEE_XLSX_STEP);
    expect(translateCopy(SPENDEE_XLSX_STEP, "vi")).not.toBe(SPENDEE_XLSX_STEP);
    expect(translateCopy(SPENDEE_XLSX_STEP, "th")).toMatch(/XLSX/);
  });
});
