import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  figureColour,
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
  styleExpression,
  textElements,
  SPEND_STYLE_CONSUMERS,
  SPEND_STYLE_SHEETS,
} from "../test-support/spendFigureStyles";

/*
 * The guard this feeds used to read a HAND-KEPT list of style names in ONE
 * file. Both halves of that failed at once: `frameValuePos` was missing from
 * the list (so the scanned file's own violation was invisible) AND
 * CustomerSpendAllScreen.tsx was never opened at all. A list a human maintains
 * is a list that goes stale silently, so this derives the set from the source
 * and this file is the proof that the derivation actually sees what it claims.
 *
 * happy-dom paints no text, so there is no rendered colour to sample here.
 * These are source assertions on purpose: the question "does this style paint a
 * number" is answered by the source or not at all.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const sources = readSpendSources(mobileRoot);
const scan = scanSpendFigures(sources);

/*
 * A floor per sheet, not one number for all four: the shared control module
 * declares eight controls and the front page declares over a hundred, so a
 * single threshold is either useless on one end or a false alarm on the other.
 *
 * `blocks` floors the PARSE. `all` and `money` floor the DERIVATION, which is a
 * separate failure: every other assertion in this file names a specific style,
 * so a regression that still returns the pinned names while quietly dropping
 * the unpinned ones passes all of them. A JSX shape this scanner cannot read —
 * a fragment-wrapped child, a template-literal attribute — would take
 * `spendStyles.money` from ten to four, and the guard fed by it would then
 * check four figures instead of ten while staying green. That is the failure
 * this whole module exists to end, relocated one level down.
 *
 * Today: 130/14/9, 8/0/0, 49/6/3, 41/0/0 (Task 6 removed frameValuePos and
 * collapsed rowIn/rowOut into rowAmount). Each floor is about three quarters
 * of that, nudged to a round number, so that NO floor tolerates more than a
 * 30% collapse (the worst is money on the front page, 7 of 10) while ordinary
 * pruning — the previous task deleted thirteen style keys — stays green.
 *
 * The two zeroes are facts, not blanks: neither sheet declares a figure today.
 * What keeps them honest is the disk walk above, which fails if either stops
 * being scanned at all.
 */
const FLOORS: Record<string, { blocks: number; all: number; money: number }> = {
  "src/spend/spendStyles.ts": { blocks: 100, all: 11, money: 7 },
  "src/spend/spendSharedControlStyles.ts": { blocks: 6, all: 0, money: 0 },
  "src/screens/CustomerSpendAllScreen.tsx": { blocks: 40, all: 6, money: 3 },
  "src/screens/CustomerSpendImportScreen.tsx": { blocks: 30, all: 0, money: 0 },
};

/** Every spend source on disk: all of `src/spend`, plus the Spend screens. */
function spendFilesOnDisk(): string[] {
  const found: string[] = [];
  for (const [dir, keep] of [
    ["src/spend", () => true],
    ["src/screens", (name: string) => name.includes("Spend")],
  ] as const) {
    for (const entry of fs.readdirSync(path.join(mobileRoot, dir))) {
      if (!/\.tsx?$/.test(entry) || !keep(entry)) continue;
      found.push(`${dir}/${entry}`);
    }
  }
  return found.sort();
}

/** Every `.ts`/`.tsx` under `src`, so nothing can hide one directory over. */
function everySourceFile(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(mobileRoot, dir), {
      withFileTypes: true,
    })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(entry.name)) found.push(rel);
    }
  };
  walk("src");
  return found.sort();
}

const read = (file: string) =>
  fs.readFileSync(path.join(mobileRoot, file), "utf8");

describe("the two lists cannot go stale the way the old one did", () => {
  /*
   * Route 1 of the original failure was an UNSCANNED FILE. Naming the files by
   * hand is what let that happen, so the list is checked against the disk: any
   * spend file that declares styles must be scanned, whether or not anybody
   * remembered to add it.
   */
  it("names every spend file that declares its own styles", () => {
    const declaring = spendFilesOnDisk().filter((file) =>
      /StyleSheet\.create\(|:\s*(?:View|Text)Style\b/.test(read(file)),
    );
    expect(declaring.length).toBeGreaterThan(0);
    expect([...SPEND_STYLE_SHEETS].sort()).toEqual(declaring);
  });

  it("names every spend file that applies styles to text", () => {
    const applying = spendFilesOnDisk().filter((file) => {
      const source = read(file);
      return source.includes("<Text") && /\bstyles\.\w/.test(source);
    });
    expect(applying.length).toBeGreaterThan(0);
    expect(SPEND_STYLE_CONSUMERS.map(([consumer]) => consumer).sort()).toEqual(
      applying,
    );
  });

  /*
   * The walk above only looks in `src/spend` and at `src/screens/*Spend*`. A
   * spend figure rendered from a shared component one directory over would be
   * unscanned AND unflagged — route 1 again, moved into the directory pair. So
   * the blind spot announces itself: this searches ALL of `src` for anything
   * that reaches a spend stylesheet and fails if it lies outside the two lists.
   *
   * Reading every source costs about 13MB per run, which is why it checks for
   * REACHING a sheet rather than re-deriving figures repo-wide. `src/__tests__`
   * and `src/test-support` are excluded: they read the sheets in order to guard
   * them (spend-shared-controls.test.ts asserts on the literal text
   * `...createSpendSharedControlStyles(colors),`), which is not rendering.
   *
   * WHAT THIS STILL CANNOT SEE: a baht figure painted somewhere else from a
   * style of its own — a hard-coded `color` and `fontSize` on a `<Text>`, or a
   * sheet copied rather than imported — is invisible here and to every other
   * guard in this file. Reach-detection finds files that borrow a spend
   * stylesheet; a figure that borrows nothing leaves nothing to detect. Closing
   * that needs the derivation run repo-wide, not this search widened.
   */
  it("leaves no spend stylesheet reader outside the two walked directories", () => {
    const REACHES_A_SHEET =
      /from "[^"]*spend\/(?:spendStyles|spendSharedControlStyles)"|createSpend(?:Styles|SharedControlStyles)\(/;
    const known = new Set<string>([
      ...SPEND_STYLE_SHEETS,
      ...SPEND_STYLE_CONSUMERS.map(([consumer]) => consumer),
    ]);
    const everySource = everySourceFile();
    // The walk itself must not be the silent one.
    expect(everySource).toEqual(expect.arrayContaining([...known]));
    const strays = everySource.filter(
      (file) =>
        !known.has(file) &&
        !file.startsWith("src/__tests__/") &&
        !file.startsWith("src/test-support/") &&
        REACHES_A_SHEET.test(read(file)),
    );
    expect(strays).toEqual([]);
  });

  it("pairs every consumer with a sheet that is itself scanned", () => {
    for (const [consumer, sheet] of SPEND_STYLE_CONSUMERS) {
      expect(SPEND_STYLE_SHEETS, consumer).toContain(sheet);
    }
  });

  it("keeps floors for every sheet it scans", () => {
    expect(Object.keys(FLOORS).sort()).toEqual([...SPEND_STYLE_SHEETS].sort());
  });
});

describe("the scanner reads the real tree", () => {
  it("finds every spend stylesheet's top-level blocks", () => {
    for (const sheet of SPEND_STYLE_SHEETS) {
      // A scanner that silently read nothing would make every downstream
      // guard pass for the wrong reason.
      expect(styleBlocks(sources[sheet]).size, sheet).toBeGreaterThanOrEqual(
        FLOORS[sheet].blocks,
      );
    }
  });

  it("derives as many figure styles as it does today", () => {
    // The size check the pinned names cannot make: they would all still pass
    // while the rest of the set quietly emptied out underneath them.
    for (const sheet of SPEND_STYLE_SHEETS) {
      const found = scan.get(sheet)!;
      expect(found.all.size, `${sheet} all`).toBeGreaterThanOrEqual(
        FLOORS[sheet].all,
      );
      expect(found.money.size, `${sheet} money`).toBeGreaterThanOrEqual(
        FLOORS[sheet].money,
      );
    }
  });

  it("reads the shared control module the two tabs spread in", () => {
    // It carries TEXT styles that paint (`message`, `messageBad`), so it is a
    // sheet in its own right even though no figure lives there today.
    const blocks = styleBlocks(
      sources["src/spend/spendSharedControlStyles.ts"],
    );
    expect([...blocks.keys()]).toEqual([
      "segmentRow",
      "segmentButton",
      "segmentButtonActive",
      "segmentButtonLabel",
      "segmentButtonLabelActive",
      "framesRow",
      "message",
      "messageBad",
      // Single-line declarations, and invisible until the scanner learned to
      // close a block on its brace rather than on a newline. They are piece 2's
      // own control-state styles, so the guards that exist to check control
      // states had never once been shown them.
      "controlDisabled",
      "controlPressed",
      // Moved in from the tabs' own sheets by #2668.
      "primaryLabel",
      "secondaryButton",
      "secondaryLabel",
      "step",
    ]);
    expect(figureColour(blocks.get("messageBad")!)).toBe("colors.danger");
  });

  it("derives the figure styles the hand-kept list used to name", () => {
    const spendStyles = scan.get("src/spend/spendStyles.ts")!;
    for (const name of [
      "amountCurrency",
      "amountInput",
      "cashbackValue",
      "deltaDown",
      "deltaUp",
      "metric",
      "frameValue",
      "duoValueIn",
      "duoValueOut",
    ]) {
      expect(spendStyles.all, name).toContain(name);
    }
  });

  it("derives the figure styles the hand-kept list MISSED", () => {
    const spendStyles = scan.get("src/spend/spendStyles.ts")!;
    // frameValuePos was the live violation this test used to pin — Task 6
    // deleted it, so it is gone from the derivation by design, not by drift.
    expect(spendStyles.all).not.toContain("frameValuePos");
    expect(spendStyles.all).toContain("duoBalanceLeft");
    expect(spendStyles.all).toContain("duoBalanceShort");
    expect(spendStyles.all).toContain("introSumBig");

    // The file the old guard never opened.
    const allScreen = scan.get("src/screens/CustomerSpendAllScreen.tsx")!;
    // frameValuePos, rowIn and rowOut are gone the same way — rowIn/rowOut
    // collapsed into the single monochrome rowAmount (Task 6).
    expect(allScreen.all).not.toContain("frameValuePos");
    expect(allScreen.all).not.toContain("rowIn");
    expect(allScreen.all).not.toContain("rowOut");
    expect(allScreen.all).toContain("rowAmount");
    // D3: a figure style in spendStyles.ts is a figure style here too.
    expect(allScreen.all).toContain("amountCurrency");
    expect(allScreen.all).toContain("amountInput");
  });

  it("separates the styles that paint a formatted baht amount", () => {
    const allScreen = scan.get("src/screens/CustomerSpendAllScreen.tsx")!;
    expect(allScreen.money).toContain("rowAmount");
    // Typed into, not formatted out — it is a figure, but not a rendered amount.
    expect(allScreen.money).not.toContain("amountInput");
  });

  it("reads a style expression past a `>` that is not the tag's end", () => {
    // `leftOver >= 0 && styles.frameValuePos` — a non-greedy `<Text...>` match
    // ends at the `>` of `>=` and loses every style after it.
    const el = textElements(
      "<Text\n  style={[\n    styles.frameValue,\n    leftOver >= 0 && styles.frameValuePos,\n  ]}\n>\n  {formatBaht(x)}\n</Text>",
    );
    expect(el).toHaveLength(1);
    expect(styleExpression(el[0].attrs)).toContain("styles.frameValuePos");
  });
});

describe("the scanner sees through the two known evasions", () => {
  // Both of these pass the guard as it shipped. Verified by running its exact
  // logic over these same strings: (a) captures the bare text "pickThemed("
  // because `.` stops at the newline, (b) matches `colors.ink` in ALLOWED and
  // carries no hex at all.
  const WRAPPED_HEX = `
    frameValue: {
      color: pickThemed(
        colors,
        "#F0A868",
        "#33D9AD",
      ),
      fontSize: 15,
    },
`;
  const NAMED_HUE = `
    frameValue: {
      color: pickThemed(colors, colors.ink, CATEGORY_FUN_HUE),
      fontSize: 15,
    },
`;

  it("captures a prettier-wrapped colour whole, newlines and all", () => {
    const body = styleBlocks(`${WRAPPED_HEX}\n`).get("frameValue")!;
    const colour = figureColour(body)!;
    expect(colour).toContain("#F0A868");
    expect(colour).toContain("#33D9AD");
  });

  it("captures a colour passed as a named token whole", () => {
    const body = styleBlocks(`${NAMED_HUE}\n`).get("frameValue")!;
    expect(figureColour(body)).toContain("CATEGORY_FUN_HUE");
  });

  it("still reads an ordinary single-line colour", () => {
    const body = styleBlocks(
      "\n    frameValue: {\n      color: colors.ink,\n    },\n\n",
    ).get("frameValue")!;
    expect(figureColour(body)).toBe("colors.ink");
  });

  it("returns null for a figure that inherits its colour", () => {
    const body = styleBlocks(
      "\n    rowSubNote: {\n      flexShrink: 1,\n    },\n\n",
    ).get("rowSubNote")!;
    expect(figureColour(body)).toBeNull();
  });

  it("does not mistake backgroundColor for color", () => {
    const body = styleBlocks(
      "\n    duoFillIn: {\n      backgroundColor: colors.danger,\n    },\n\n",
    ).get("duoFillIn")!;
    expect(figureColour(body)).toBeNull();
  });
});

describe("an overlay style is not a base", () => {
  it("classifies a `&&`-guarded style as an overlay", () => {
    const sheet = "sheet.ts";
    const scanned = scanSpendFigures({
      [sheet]:
        '\n    base: {\n      fontVariant: ["tabular-nums"],\n    },\n\n    pos: {\n      color: colors.ink,\n    },\n\n' +
        "<Text style={[styles.base, up && styles.pos]}>{formatBaht(n)}</Text>",
    });
    const found = scanned.get(sheet)!;
    expect(found.all).toContain("pos");
    expect(found.overlays).toContain("pos");
    expect(found.overlays).not.toContain("base");
  });
});
