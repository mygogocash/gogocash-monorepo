import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * The direction segment — All / Income / Expense — and the totals row are
 * rendered by BOTH GoGoSpend tabs. They were two byte-identical copies, and on
 * 2026-09-12 the owner's brand-green call had to be typed into both by hand,
 * including the fourteen-line comment recording what that green costs.
 *
 * The copies did not diverge only because someone remembered. This guard is
 * the thing that remembers.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

const FRONT = "spend/spendStyles.ts";
const RECORDS = "screens/CustomerSpendAllScreen.tsx";
const SHARED = "spend/spendSharedControlStyles.ts";

/** The keys that now have exactly one declaration, in `SHARED`. */
const MOVED = [
  "segmentRow",
  "segmentButton",
  "segmentButtonActive",
  "segmentButtonLabel",
  "segmentButtonLabelActive",
  "framesRow",
  "message",
  "messageBad",
] as const;

/** Every top-level `name: { ... },` block in a `StyleSheet.create` body. */
function styleBlocks(source: string): Map<string, string> {
  const found = new Map<string, string>();
  const pattern = /\n(\s{4})(\w+): \{([\s\S]*?)\n\1\},/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) found.set(match[2], match[3].trim());
  return found;
}

describe("the shared spend controls have one declaration", () => {
  it.each(MOVED)("%s is declared in the shared module", (name) => {
    expect(styleBlocks(read(SHARED)).has(name)).toBe(true);
  });

  it.each(MOVED)("%s is not re-declared by either tab", (name) => {
    expect(styleBlocks(read(FRONT)).has(name), `${FRONT} re-declares ${name}`).toBe(false);
    expect(styleBlocks(read(RECORDS)).has(name), `${RECORDS} re-declares ${name}`).toBe(false);
  });

  it.each([FRONT, RECORDS])("%s spreads the shared factory", (file) => {
    expect(read(file)).toContain("...createSpendSharedControlStyles(colors),");
  });
});

/*
 * The wider sweep. 27 style blocks were byte-identical across the two files
 * before this branch; six of them are now shared. The rest are recorded here
 * WITH their reason rather than quietly tolerated, so a 28th copy cannot be
 * added without this list being edited and the reason being stated.
 */
const KNOWN_REMAINING_DUPLICATES: ReadonlyMap<string, string> = new Map([
  // `frameValue` is read out of spendStyles.ts by name in
  // test-support/spendFigureStyles.ts (FIGURE_STYLES), which two guards share.
  // Moving the frame tiles means teaching that helper about a second source
  // first — a separate change from this one.
  ["frameCard", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["frameLabel", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["frameValue", "read by name out of spendStyles.ts by spendFigureStyles.ts"],
  ["frameValuePos", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["card", "generic card surface; shared only by coincidence of values"],
  ["chipEmoji", "category chip row — its own extraction"],
  ["chipLabel", "category chip row — its own extraction"],
  ["chipLabelOn", "category chip row — its own extraction"],
  ["chipLabelOnNeutral", "category chip row — its own extraction"],
  ["chipOnNeutral", "category chip row — its own extraction"],
  ["chipRow", "category chip row — its own extraction"],
  ["monthDropdownLabel", "month picker — its own extraction"],
  ["monthMenu", "month picker — its own extraction"],
  ["monthMenuItem", "month picker — its own extraction"],
  ["monthMenuItemActive", "month picker — its own extraction"],
  ["monthMenuItemSub", "month picker — its own extraction"],
  ["monthMenuItemText", "month picker — its own extraction"],
  ["monthMenuItemTextActive", "month picker — its own extraction"],
  ["monthSection", "month picker — its own extraction"],
  ["placeholder", "one colour read as a prop, not a style"],
  ["primaryLabel", "Save label; its button `primaryButton` already differs"],
]);

describe("no NEW byte-identical style is copied between the two tabs", () => {
  it("every identical block is either shared or recorded with a reason", () => {
    const front = styleBlocks(read(FRONT));
    const records = styleBlocks(read(RECORDS));
    const identical = [...records]
      .filter(([name, body]) => front.get(name) === body)
      .map(([name]) => name)
      .sort();

    const unrecorded = identical.filter((name) => !KNOWN_REMAINING_DUPLICATES.has(name));
    expect(
      unrecorded,
      `copied byte-for-byte into both tabs with no recorded reason: ${unrecorded.join(", ")}`,
    ).toEqual([]);
  });

  it("the recorded list has not gone stale", () => {
    const front = styleBlocks(read(FRONT));
    const records = styleBlocks(read(RECORDS));
    for (const name of KNOWN_REMAINING_DUPLICATES.keys()) {
      expect(
        front.get(name) === records.get(name) && front.has(name),
        `${name} is no longer duplicated — drop it from KNOWN_REMAINING_DUPLICATES`,
      ).toBe(true);
    }
  });
});
