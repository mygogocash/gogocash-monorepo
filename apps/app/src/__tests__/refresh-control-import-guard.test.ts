import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Pull to refresh plays one `refreshStart` tick (owner, 2026-11-10, #6058),
 * and only `@mobile/components/RefreshControl` plays it. A page that imports
 * React Native's RefreshControl itself refreshes in silence while every other
 * page ticks. This scan keeps every page on the one control.
 */
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ALLOWED = new Set(["src/components/RefreshControl.tsx"]);
const SKIPPED_DIRS = new Set(["node_modules", "__tests__", "test-support"]);

/** A named import list from "react-native" that includes RefreshControl (type-only imports included). */
const NATIVE_REFRESH_IMPORT =
  /import\s+(?:type\s+)?\{[^}]*\bRefreshControl\b(?!Props)[^}]*\}\s*from\s*["']react-native["']/;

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

describe("RefreshControl import guard", () => {
  const files = ["src", "app"].flatMap((dir) => sourceFiles(path.join(mobileRoot, dir)));
  const toRelative = (file: string) => path.relative(mobileRoot, file).split(path.sep).join("/");

  it("scans the real app source", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.map(toRelative)).toContain("src/components/RefreshControl.tsx");
  });

  it("recognises React Native's control in any import list, and not the app's", () => {
    for (const source of [
      'import { RefreshControl } from "react-native";',
      "import { ScrollView, RefreshControl, View } from 'react-native';",
      'import {\n  FlatList,\n  RefreshControl,\n} from "react-native";',
    ]) {
      expect(source).toMatch(NATIVE_REFRESH_IMPORT);
    }
    expect('import { RefreshControl } from "@mobile/components/RefreshControl";').not.toMatch(
      NATIVE_REFRESH_IMPORT,
    );
    expect('import { type RefreshControlProps } from "react-native";').not.toMatch(
      NATIVE_REFRESH_IMPORT,
    );
  });

  it("no page imports React Native's RefreshControl directly", () => {
    const offenders = files
      .map(toRelative)
      .filter((relative) => !ALLOWED.has(relative))
      .filter((relative) =>
        NATIVE_REFRESH_IMPORT.test(fs.readFileSync(path.join(mobileRoot, relative), "utf8")),
      );

    // Import { RefreshControl } from "@mobile/components/RefreshControl" instead.
    expect(offenders).toEqual([]);
  });
});
