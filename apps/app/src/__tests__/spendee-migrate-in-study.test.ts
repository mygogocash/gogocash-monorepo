import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * #2514 / GGC-299 / GGC-307 — Spendee study-case for easy migrate-in.
 * Internal draft only. Do not ship, publish, or message Spendee users.
 *
 * The in-app Spendee export step this file also pinned left with the GoGoSpend
 * tracker (#6834). The study stays in the repo, so its internal-only guard
 * stays too.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const repoRoot = path.resolve(mobileRoot, "../..");

function readRepo(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("Spendee study-case (#2514)", () => {
  it("is an internal knowledge draft that forbids publishing or messaging Spendee users", () => {
    const study = readRepo("knowledge/product/spendee-migrate-in.md");
    expect(study).toMatch(/Do not ship, publish, or message Spendee users/i);
    expect(study).not.toMatch(/https?:\/\/(www\.)?spendee\.com\/blog/i);
    expect(study).not.toMatch(/mailto:.*spendee/i);
    expect(study).toContain("audience:internal");
  });
});
