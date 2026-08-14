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
 *
 * The shape is unchanged; only its address is. Founder call 2026-08-14 put the same
 * control on the Missing Orders claim list, so the toolbar moved out of the wallet screen
 * into `ListFilterBar` — and this suite follows it, because the guarantee below belongs to
 * whichever file draws the pills, not to the wallet in particular.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const source = fs.readFileSync(
  path.join(mobileRoot, "src/components/ListFilterBar.tsx"),
  "utf8",
);
const walletSource = fs.readFileSync(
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

  it("markup > the pills sit in their own row", () => {
    expect(source).toMatch(
      /<View style=\{styles\.filterPillRow\}>[\s\S]{0,400}<FilterPill[\s\S]{0,400}<\/View>/,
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

/*
 * The extraction itself (2026-08-14). A shared component only earns its keep if the wallet
 * actually uses it — a copy left behind in the screen would drift the moment either page
 * was touched, which is the exact failure the move exists to prevent.
 */
describe("Wallet transaction filters — drawn by the shared component", () => {
  it("wallet > renders ListFilterBar rather than its own copy of the toolbar", () => {
    expect(walletSource).toContain(
      'from "@mobile/components/ListFilterBar"',
    );
    expect(walletSource).toContain("<ListFilterBar");
  });

  it("wallet > keeps no leftover toolbar markup, components or styles", () => {
    // Each of these was moved, not deleted. Any one still here means two toolbars exist.
    for (const leftover of [
      "function FilterPill(",
      "function WalletFilterOption(",
      "styles.searchPill",
      "styles.filterPill",
      "styles.dropdownMenu",
    ]) {
      expect(walletSource).not.toContain(leftover);
    }
  });

  it("wallet > still resets to page 1 on every filter change", () => {
    // `applyFilter` is what stops a shopper stranded on page 3 of a one-page result. The
    // toolbar moving out must not drop it: all three entry points still go through it.
    expect(walletSource).toMatch(
      /onSearchChange=\{\(next\) => applyFilter\(\(\) => setSearch\(next\)\)\}/,
    );
    expect(walletSource).toMatch(
      /onSelect: \(value\) => applyFilter\(\(\) => setDateDays\(Number\(value\)\)\)/,
    );
    expect(walletSource).toMatch(/applyFilter\(\(\) => setStatusFilter\(/);
  });

  it("date pill > keeps the calendar glyph the wallet always showed", () => {
    // `Calendar` and `CalendarDays` are DIFFERENT icons (PhCalendar vs PhCalendarBlank).
    // Picking the wrong one during the move would silently restyle the pill.
    expect(source).toContain("CalendarDays as CalendarIcon");
  });
});
