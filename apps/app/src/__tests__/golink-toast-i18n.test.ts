import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * UX-11-AC01/UX-05-AC01 — GoGoLink failure toasts must read in the active
 * locale. Both entry points (home hero, dedicated sheet) share the remedy
 * verdict; the shared verdict is worthless if one entry announces it in
 * hard-coded English.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const GOLINK_ENTRIES = [
  "screens/CustomerHomeScreen.tsx",
  "screens/CustomerGoLinkScreen.tsx",
] as const;

describe("GoGoLink failure toasts (UX-11-AC01)", () => {
  it.each([...GOLINK_ENTRIES])("%s has no hard-coded toast literals", (file) => {
    // Multiline-aware: the call paren and the literal may sit on different lines.
    const literals = read(file).match(/showToast\(\s*"[A-Za-z][^"]*"/g) ?? [];
    expect(literals).toEqual([]);
  });

  it("both entries announce the same remedies through the catalog", () => {
    for (const file of GOLINK_ENTRIES) {
      const source = read(file);
      expect(source).toContain("goLinkFailureRemedy(outcome)");
      expect(source).toContain(
        'tc("Cashback isn\'t available for this shop\'s products yet.")',
      );
    }
  });
});
