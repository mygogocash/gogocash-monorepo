import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Every guide page, and the shell and shop page they share, scrolls from the
 * top of the screen. A RefreshControl there without `progressViewOffset` draws
 * its iOS spinner by the clock and the Dynamic Island; offset, it needs a
 * zIndex too, or the page covers it while it holds open. A new one cannot ship
 * without both.
 */
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return entry.name.endsWith(".tsx") ? [full] : [];
  });
}

const SHARED = [
  "src/components/AccountPageShell.tsx",
  "src/screens/CustomerHomeScreen.tsx",
  "src/screens/CustomerShopDetailScreen.tsx",
].map((file) => path.join(appRoot, file));

describe("pull to refresh · spinner below the status bar", () => {
  it("every RefreshControl on a guide page, the account shell and the shop page sits below the status bar, on top", () => {
    const files = [...filesUnder(path.join(appRoot, "src/screens/guide")), ...SHARED];
    const missing: string[] = [];
    let seen = 0;
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(/<RefreshControl\b[\s\S]*?\/>/g)) {
        seen += 1;
        const lifted = match[0].includes("zIndex") || match[0].includes("styles.refreshSpinner");
        if (!match[0].includes("progressViewOffset") || !lifted) missing.push(path.relative(appRoot, file));
      }
    }
    expect(seen).toBeGreaterThanOrEqual(8);
    expect(missing).toEqual([]);
  });
});
