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
 * `controlDisabled` / `controlPressed` are the same story between Records and
 * Import: two one-line opacity rules, declared byte-for-byte in both.
 *
 * The primary CTA label, the secondary button and its label, and the `step`
 * caption followed (#2668): each was declared byte-for-byte by two of the
 * three sheets, which this guard's own three-way sweep surfaced.
 *
 * The copies did not diverge only because someone remembered. This guard is
 * the thing that remembers — and it now watches all three stylesheets
 * pairwise, not just the front/records pair it started with. Import used to
 * be compared against NEITHER of the other two, which is exactly how
 * `controlDisabled` / `controlPressed` stayed duplicated, byte-for-byte,
 * through this guard staying green.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

const FRONT = "spend/spendStyles.ts";
const RECORDS = "screens/CustomerSpendAllScreen.tsx";
const IMPORT = "screens/CustomerSpendImportScreen.tsx";
const SHARED = "spend/spendSharedControlStyles.ts";
const SHEETS = [FRONT, RECORDS, IMPORT] as const;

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
  "controlDisabled",
  "controlPressed",
  "primaryLabel",
  "secondaryButton",
  "secondaryLabel",
  "step",
] as const;

/** Index of the `}` matching the `{` at `open`, skipping strings/comments. */
function matchBrace(source: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    const prev = source[i - 1];
    if (lineComment) {
      if (c === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (c === "/" && prev === "*") blockComment = false;
      continue;
    }
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && source[i + 1] === "/") {
      lineComment = true;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      blockComment = true;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new Error("unbalanced braces");
}

/**
 * Every top-level `name: { ... },` style block, however it is written — one
 * line or many. Depth-matched rather than indentation-matched, so a one-line
 * block like `controlDisabled: { opacity: 0.4 },` parses the same as a
 * multi-line one — the previous, indentation-anchored version of this
 * function could not see a one-line block at all, which is how
 * `controlDisabled` / `controlPressed` stayed invisible to this very guard.
 * Comment- and string-aware, so neither can fake a brace.
 *
 * Scoped to the one object each of these files builds its styles in — the
 * `StyleSheet.create({ ... })` call in three of them, `return { ... }` in
 * the shared module — found by matching THAT object's own braces rather than
 * assuming anything about what is inside it.
 */
function styleBlocks(source: string): Map<string, string> {
  const found = new Map<string, string>();
  const createAt = source.indexOf("StyleSheet.create(");
  const openBrace =
    createAt === -1
      ? source.indexOf("{", source.indexOf("return {"))
      : source.indexOf("{", createAt);
  if (openBrace === -1) return found;
  const closeBrace = matchBrace(source, openBrace);
  const body = source.slice(openBrace + 1, closeBrace);

  let i = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  while (i < body.length) {
    const c = body[i];
    const prev = body[i - 1];
    if (lineComment) {
      if (c === "\n") lineComment = false;
      i++;
      continue;
    }
    if (blockComment) {
      if (c === "/" && prev === "*") blockComment = false;
      i++;
      continue;
    }
    if (quote) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === "/" && body[i + 1] === "/") {
      lineComment = true;
      i++;
      continue;
    }
    if (c === "/" && body[i + 1] === "*") {
      blockComment = true;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      i++;
      continue;
    }
    const keyMatch = /^(\w+):\s*\{/.exec(body.slice(i));
    if (keyMatch) {
      const valueOpen = i + keyMatch[0].length - 1;
      const valueClose = matchBrace(body, valueOpen);
      found.set(keyMatch[1], body.slice(valueOpen, valueClose + 1).trim());
      i = valueClose + 1;
      continue;
    }
    i++;
  }
  return found;
}

describe("the shared spend controls have one declaration", () => {
  it.each(MOVED)("%s is declared in the shared module", (name) => {
    expect(styleBlocks(read(SHARED)).has(name)).toBe(true);
  });

  it.each(MOVED)("%s is not re-declared by either tab", (name) => {
    expect(styleBlocks(read(FRONT)).has(name), `${FRONT} re-declares ${name}`).toBe(false);
    expect(styleBlocks(read(RECORDS)).has(name), `${RECORDS} re-declares ${name}`).toBe(
      false,
    );
  });

  /*
   * `controlDisabled` / `controlPressed` are the two of the original ten
   * that Import used to declare too, verbatim. `message` / `messageBad` are
   * deliberately NOT asserted against Import here: the import tab still renders a flat,
   * untoned message string of its own (no `tone`, no `messageBad`, no alert
   * role) — porting it to this shared tone model is scoped, not done, and is
   * reported separately rather than implemented.
   */
  it.each(["controlDisabled", "controlPressed"] as const)(
    "%s is not re-declared by the import tab either",
    (name) => {
      expect(styleBlocks(read(IMPORT)).has(name), `${IMPORT} re-declares ${name}`).toBe(
        false,
      );
    },
  );

  /*
   * The four moved in #2668 were copied in Import as well — `primaryLabel`
   * matched Records, the other three matched the front page.
   */
  it.each(["primaryLabel", "secondaryButton", "secondaryLabel", "step"] as const)(
    "%s is not re-declared by the import tab either (#2668)",
    (name) => {
      expect(styleBlocks(read(IMPORT)).has(name), `${IMPORT} re-declares ${name}`).toBe(
        false,
      );
    },
  );

  /*
   * The front page's `cardTitle` and `primaryButton` were byte-identical to
   * Import's, but nothing on the Overview ever read them — the only consumers
   * of `createSpendStyles` are CustomerSpendScreen and SpendIntroScreen. They
   * were deleted rather than shared, so Import now owns both alone; sharing
   * `primaryButton` would have made Records override it with its own,
   * different body after the spread.
   */
  it.each(["cardTitle", "primaryButton"] as const)(
    "%s is not declared by the front page, which never rendered it (#2668)",
    (name) => {
      expect(styleBlocks(read(FRONT)).has(name), `${FRONT} declares ${name}`).toBe(false);
      for (const consumer of [
        "screens/CustomerSpendScreen.tsx",
        "spend/SpendIntroScreen.tsx",
      ]) {
        expect(read(consumer), `${consumer} reads styles.${name}`).not.toMatch(
          new RegExp(`styles\\.${name}\\b`),
        );
      }
    },
  );

  it.each([FRONT, RECORDS, IMPORT])("%s spreads the shared factory", (file) => {
    expect(read(file)).toContain("...createSpendSharedControlStyles(colors),");
  });
});

/*
 * The wider sweep, now three-way. 27 style blocks were byte-identical between
 * front and records before this branch; six of them are now shared (plus
 * `controlDisabled` / `controlPressed`, shared as of this fix, and the four
 * CTA/caption styles of #2668, which also retired the front page's unused
 * `cardTitle` / `primaryButton` copies). The rest are
 * recorded here WITH their reason rather than quietly tolerated, so a new
 * copy cannot be added without this list being edited and the reason being
 * stated.
 *
 * Recorded by NAME, not by pair: a name here is tolerated wherever it turns
 * up duplicated among the three sheets, and "the recorded list has not gone
 * stale" below only asks that it still be duplicated SOMEWHERE — the reason
 * text is what pins down which pair and why.
 */
const KNOWN_REMAINING_DUPLICATES: ReadonlyMap<string, string> = new Map([
  // `frameValue` is read out of spendStyles.ts by name in
  // test-support/spendFigureStyles.ts (scanSpendFigures), which the figure
  // guards share. Moving the frame tiles means teaching that helper about a
  // second source first — a separate change from this one.
  ["frameCard", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["frameLabel", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["frameValue", "read by name out of spendStyles.ts by spendFigureStyles.ts"],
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
]);

/** Every `{name, body}` pair identical between two of the three sheets. */
function pairwiseIdenticalBlocks(): Array<{ a: string; b: string; name: string }> {
  const parsed = new Map(SHEETS.map((file) => [file, styleBlocks(read(file))] as const));
  const found: Array<{ a: string; b: string; name: string }> = [];
  for (let i = 0; i < SHEETS.length; i++) {
    for (let j = i + 1; j < SHEETS.length; j++) {
      const a = SHEETS[i];
      const b = SHEETS[j];
      const aBlocks = parsed.get(a)!;
      const bBlocks = parsed.get(b)!;
      for (const [name, body] of aBlocks) {
        if (bBlocks.get(name) === body) found.push({ a, b, name });
      }
    }
  }
  return found;
}

describe("no NEW byte-identical style is copied between any two of the three tabs", () => {
  it("every identical block, in every pair, is either shared or recorded with a reason", () => {
    const unrecorded = pairwiseIdenticalBlocks()
      .filter(({ name }) => !KNOWN_REMAINING_DUPLICATES.has(name))
      .map(({ a, b, name }) => `${name} (${a} <-> ${b})`)
      .sort();

    expect(
      unrecorded,
      `copied byte-for-byte with no recorded reason: ${unrecorded.join(", ")}`,
    ).toEqual([]);
  });

  it("the recorded list has not gone stale", () => {
    const duplicatedNames = new Set(pairwiseIdenticalBlocks().map((entry) => entry.name));
    for (const [name, reason] of KNOWN_REMAINING_DUPLICATES) {
      expect(
        duplicatedNames.has(name),
        `${name} is no longer duplicated anywhere — drop it from KNOWN_REMAINING_DUPLICATES (recorded reason: "${reason}")`,
      ).toBe(true);
    }
  });
});
