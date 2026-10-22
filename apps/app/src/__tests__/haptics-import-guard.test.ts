import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Only `src/lib/haptics.ts` may import expo-haptics.
 *
 * The wrapper is where the haptic language lives (one feel per kind on both
 * platforms), where the member's Haptics switch is checked, and where web and
 * a missing native module are made harmless. A raw `Haptics.selectionAsync()`
 * bypasses all three: the tab bar had one, which buzzed on every tab change
 * for members who never asked for it and could not turn it off. This scan is
 * what keeps that from coming back.
 */
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ALLOWED = new Set(["src/lib/haptics.ts"]);
const SKIPPED_DIRS = new Set(["node_modules", "__tests__", "test-support"]);

/** `import … from "expo-haptics"`, `import "expo-haptics"`, `import("expo-haptics")`, `require("expo-haptics")`, subpaths included. */
const EXPO_HAPTICS_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']expo-haptics(?:\/[^"']*)?["']/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) out.push(...sourceFiles(path.join(dir, entry.name)));
    } else if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

describe("expo-haptics import guard", () => {
  const files = ["src", "app"].flatMap((dir) => sourceFiles(path.join(mobileRoot, dir)));

  it("scans the real app source", () => {
    // A broken walk would pass the guard by finding nothing to check.
    expect(files.length).toBeGreaterThan(500);
    expect(files.map((file) => path.relative(mobileRoot, file))).toContain("src/lib/haptics.ts");
  });

  it("the pattern recognises every import form", () => {
    for (const line of [
      'import * as Haptics from "expo-haptics";',
      "import { selectionAsync } from 'expo-haptics';",
      'import "expo-haptics";',
      'const mod = await import("expo-haptics");',
      'const mod = require("expo-haptics");',
      'import { AndroidHaptics } from "expo-haptics/build/Haptics.types";',
    ]) {
      expect(line).toMatch(EXPO_HAPTICS_IMPORT);
    }
    expect('import { haptics } from "@mobile/lib/haptics";').not.toMatch(EXPO_HAPTICS_IMPORT);
  });

  it("no module but src/lib/haptics.ts imports expo-haptics", () => {
    const offenders = files
      .map((file) => path.relative(mobileRoot, file).split(path.sep).join("/"))
      .filter((relative) => !ALLOWED.has(relative))
      .filter((relative) => EXPO_HAPTICS_IMPORT.test(fs.readFileSync(path.join(mobileRoot, relative), "utf8")));

    expect(offenders).toEqual([]);
  });
});
