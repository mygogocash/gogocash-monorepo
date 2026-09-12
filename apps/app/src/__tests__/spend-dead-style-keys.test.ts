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
 * Removed, and pinned removed: a dead block is cheap to re-add by copying a
 * neighbour and expensive to notice.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

const REMOVED: ReadonlyArray<readonly [string, string]> = [
  ["spend/spendStyles.ts", "cardLabel"],
  ["spend/spendStyles.ts", "cameraGlyph"],
  ["spend/spendStyles.ts", "summaryTop"],
  ["spend/spendStyles.ts", "summaryOut"],
  ["spend/spendStyles.ts", "summaryIn"],
  ["spend/spendStyles.ts", "bigNumber"],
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

  it.each(REMOVED)("%s does not read styles.%s either", (file, name) => {
    // The other half: a block may only come back WITH a consumer, and a
    // consumer with no block would be a runtime undefined rather than a
    // type error only if someone reached for it dynamically.
    expect(read(file)).not.toContain(`styles.${name}`);
  });
});
