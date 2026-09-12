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
 * Each floor sits well under today's count (131 / 8 / 51 / 41) — low enough to
 * survive ordinary pruning, high enough that a parse that quietly stopped
 * reading, which is this scanner's real failure mode, cannot slip under it.
 */
const MIN_BLOCKS: Record<string, number> = {
  "src/spend/spendStyles.ts": 100,
  "src/spend/spendSharedControlStyles.ts": 6,
  "src/screens/CustomerSpendAllScreen.tsx": 40,
  "src/screens/CustomerSpendImportScreen.tsx": 30,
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

  it("pairs every consumer with a sheet that is itself scanned", () => {
    for (const [consumer, sheet] of SPEND_STYLE_CONSUMERS) {
      expect(SPEND_STYLE_SHEETS, consumer).toContain(sheet);
    }
  });

  it("keeps a block floor for every sheet it scans", () => {
    expect(Object.keys(MIN_BLOCKS).sort()).toEqual(
      [...SPEND_STYLE_SHEETS].sort(),
    );
  });
});

describe("the scanner reads the real tree", () => {
  it("finds every spend stylesheet's top-level blocks", () => {
    for (const sheet of SPEND_STYLE_SHEETS) {
      // A scanner that silently read nothing would make every downstream
      // guard pass for the wrong reason.
      expect(styleBlocks(sources[sheet]).size, sheet).toBeGreaterThanOrEqual(
        MIN_BLOCKS[sheet],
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
    // The live violation, in the file the old guard DID scan.
    expect(spendStyles.all).toContain("frameValuePos");
    expect(spendStyles.all).toContain("duoBalanceLeft");
    expect(spendStyles.all).toContain("duoBalanceShort");
    expect(spendStyles.all).toContain("introSumBig");

    // The file the old guard never opened.
    const allScreen = scan.get("src/screens/CustomerSpendAllScreen.tsx")!;
    expect(allScreen.all).toContain("frameValuePos");
    expect(allScreen.all).toContain("rowIn");
    expect(allScreen.all).toContain("rowOut");
    // D3: a figure style in spendStyles.ts is a figure style here too.
    expect(allScreen.all).toContain("amountCurrency");
    expect(allScreen.all).toContain("amountInput");
  });

  it("separates the styles that paint a formatted baht amount", () => {
    const allScreen = scan.get("src/screens/CustomerSpendAllScreen.tsx")!;
    expect(allScreen.money).toContain("rowIn");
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
      fontSize: 14,
    },
`;
  const NAMED_HUE = `
    frameValue: {
      color: pickThemed(colors, colors.ink, CATEGORY_FUN_HUE),
      fontSize: 14,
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
