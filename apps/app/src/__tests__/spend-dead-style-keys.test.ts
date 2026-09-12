import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Thirteen GoGoSpend style blocks had no consumer at all. Two of them —
 * `summaryTop` / `bigNumber` — describe a summary layout the front page has
 * not rendered since the card was rebuilt, and `dayHeader` and its four
 * neighbours describe a day-by-day diary header the records list does not
 * draw. A stylesheet that still carries them reads as if it does.
 *
 * A fourteenth follows the same shape from a different direction: `amountHint`
 * sat in the since-deleted `FIGURE_STYLES` list with two tests defending it
 * and zero consumers anywhere. A style nothing renders is a style nobody
 * checks against a screen, and a guard pointed at one spends its evidence on
 * nothing.
 *
 * Removed, and pinned removed: a dead block is cheap to re-add by copying a
 * neighbour and expensive to notice.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

/*
 * Where a `styles.<name>` consumer would actually live: the three spend
 * screens, plus the two spend stylesheets themselves. Neither sheet
 * self-references a style by name today, but nothing guarantees that stays
 * true, and either way the file that DECLARED a removed block is not a
 * stand-in for this list: spendStyles.ts and spendSharedControlStyles.ts
 * declare styles, they do not consume them — `styles.` never appears in
 * either — so checking only the declaring file could never fail no matter
 * what still reads the name elsewhere.
 */
const CONSUMING_SOURCES: readonly string[] = [
  "spend/spendStyles.ts",
  "spend/spendSharedControlStyles.ts",
  "screens/CustomerSpendScreen.tsx",
  "screens/CustomerSpendAllScreen.tsx",
  "screens/CustomerSpendImportScreen.tsx",
];

const REMOVED: ReadonlyArray<readonly [string, string]> = [
  ["spend/spendStyles.ts", "cardLabel"],
  ["spend/spendStyles.ts", "cameraGlyph"],
  ["spend/spendStyles.ts", "summaryTop"],
  ["spend/spendStyles.ts", "summaryOut"],
  ["spend/spendStyles.ts", "summaryIn"],
  ["spend/spendStyles.ts", "bigNumber"],
  ["spend/spendStyles.ts", "amountHint"],
  ["screens/CustomerSpendAllScreen.tsx", "dayHeader"],
  ["screens/CustomerSpendAllScreen.tsx", "dayDate"],
  ["screens/CustomerSpendAllScreen.tsx", "dayTotals"],
  ["screens/CustomerSpendAllScreen.tsx", "dayOut"],
  ["screens/CustomerSpendAllScreen.tsx", "dayIn"],
  ["screens/CustomerSpendAllScreen.tsx", "rowTitle"],
  ["screens/CustomerSpendImportScreen.tsx", "lead"],
];

describe("GoGoSpend carries no style block nothing renders", () => {
  it.each(REMOVED)("%s no longer declares %s", (file, name) => {
    expect(read(file)).not.toMatch(new RegExp(`\\n\\s{4}${name}: \\{`));
  });

  it.each(REMOVED)("%s does not read styles.%s either", (_file, name) => {
    // The other half: a block may only come back WITH a consumer, and a
    // consumer with no block would be a runtime undefined rather than a
    // type error only if someone reached for it dynamically. Anchored with
    // \b so a later, legitimately-consumed style that merely has one of
    // these names as a prefix (e.g. `dayInfo` next to the old `dayIn`)
    // cannot false-fail this guard. Checked against every CONSUMING_SOURCES
    // file, not just the one that declared the block — the declaring file is
    // never where a consumer lives, so that alone would assert nothing.
    for (const source of CONSUMING_SOURCES) {
      expect(read(source), `${source} styles.${name}`).not.toMatch(
        new RegExp(`styles\\.${name}\\b`),
      );
    }
  });

  it("does not false-fail when a new style has a removed name as a prefix", () => {
    // Pins the word-boundary fix above. Without \b, `.includes("styles.dayIn")`
    // would match inside `styles.dayInfo` and this synthetic source — which
    // never mentions the real `dayIn` — would wrongly look dead-key-violating.
    // `rowIn`/`rowOut` already sit where `dayIn`/`dayOut` used to, and
    // `introSum`/`introSumWash`/`introSumSmall`/`introSumBig` in
    // spendStyles.ts show this prefix-family naming is already how the
    // codebase works, not a hypothetical.
    const syntheticSource = [
      "  dayInfo: {",
      "    color: colors.ink,",
      "  },",
      "  <Text style={styles.dayInfo}>{summary}</Text>",
    ].join("\n");
    expect(syntheticSource).not.toMatch(new RegExp(`styles\\.dayIn\\b`));
  });
});
