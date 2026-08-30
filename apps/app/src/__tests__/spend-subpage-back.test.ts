import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Both GoGoSpend sub-pages are reached from GoGoSpend and nowhere else.
 *
 * `ProfileSubPageFrame`'s default back row links to /profile, which is correct
 * for the four Profile pages that own that layout and wrong for everything
 * else — the frame says so itself, and the money pages and Quest History all
 * pass `onBackPress` for exactly this reason. Without one, tapping back from
 * "More ways to add" drops the member on Profile: not where they came from,
 * and two taps from the page they were actually using.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const SUBPAGES = [
  {
    name: "More ways to add",
    file: "src/screens/CustomerSpendImportScreen.tsx",
  },
  { name: "View all", file: "src/screens/CustomerSpendAllScreen.tsx" },
] as const;

describe.each(SUBPAGES)("$name — back goes to GoGoSpend", ({ file }) => {
  const source = fs.readFileSync(path.join(mobileRoot, file), "utf8");

  it("hands the frame its own back handler", () => {
    expect(source).toContain("onBackPress=");
  });

  it("returns the member where they came from when there is history", () => {
    expect(source).toMatch(/router\.canGoBack\(\)/);
    expect(source).toMatch(/router\.back\(\)/);
  });

  it("falls back to GoGoSpend, not Profile, on a cold open", () => {
    // A deep link or a fresh start has no history to pop. The parent page is
    // GoGoSpend; /profile would be a page the member was never standing on.
    expect(source).toMatch(/router\.replace\("\/spend"\)/);
  });
});
