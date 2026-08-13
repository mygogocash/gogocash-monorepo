import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-13: the transaction filters are re-sectioned into two rows —
 * search across the full width, then Date Range and Status as equal halves beneath it.
 *
 * They were one wrapping row, so what a member saw depended on how the three happened
 * to reflow: at 375pt search took the first line and the two pills shared the second,
 * but at a slightly wider phone the search and one pill shared a line and the other
 * dropped, and the pair stopped reading as a pair.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const source = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerWalletScreen.tsx"),
  "utf8",
);

function styleBody(name: string): string {
  const match = source.match(new RegExp(`\\n\\s*${name}: \\{([\\s\\S]*?)\\n\\s*\\},`));
  if (!match) {
    throw new Error(`style "${name}" not found`);
  }
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("*") && !line.startsWith("/*"))
    .join(" ");
}

describe("Wallet transaction filters — two sections, not one wrapping row", () => {
  it("outer > stacks the two sections instead of wrapping three controls", () => {
    const filterRow = styleBody("filterRow");

    expect(filterRow).toContain('flexDirection: "column"');
    // Wrapping is what made the arrangement depend on screen width; with two explicit
    // rows there is nothing left to wrap.
    expect(filterRow).not.toContain("flexWrap");
  });

  it("row 1 > search runs the full width", () => {
    // `flexBasis: 170` + `flexGrow` was what let search share a line with a pill.
    const searchPill = styleBody("searchPill");

    expect(searchPill).not.toContain("flexBasis");
    expect(searchPill).toContain('width: "100%"');
  });

  it("row 2 > Date Range and Status are equal halves", () => {
    expect(styleBody("filterPillRow")).toContain('flexDirection: "row"');
    const filterPill = styleBody("filterPill");

    // Equal halves, so neither pill's label decides the split. `minWidth: 120` would
    // have kept them uneven at 375pt, where half is ~166.
    expect(filterPill).toContain("flexBasis: 0");
    expect(filterPill).toContain("flexGrow: 1");
    expect(filterPill).not.toContain("minWidth: 120");
  });

  it("markup > the two pills sit in their own row", () => {
    expect(source).toMatch(
      /<View style=\{styles\.filterPillRow\}>\s*<FilterPill[\s\S]{0,200}<FilterPill[\s\S]{0,200}<\/View>/,
    );
  });

  it("both rows keep the 48pt control height and the pill radius", () => {
    // Unchanged from before the re-section — this is a re-arrangement, not a restyle.
    for (const name of ["searchPill", "filterPill"]) {
      expect(styleBody(name)).toContain("minHeight: 48");
      expect(styleBody(name)).toContain("borderRadius: radii.chip");
    }
  });
});
