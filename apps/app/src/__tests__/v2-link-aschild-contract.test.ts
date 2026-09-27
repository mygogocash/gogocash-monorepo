import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * expo-router's <Link asChild> forwards `style` through a Slot that throws at
 * runtime on web when the child's style is an array ("You are passing an array
 * of styles to a child of <Slot>"). Unit tests stub expo-router, so only a
 * browser caught it on the v2 shop page. The legacy screens flatten first;
 * every v2 file must too.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const v2Root = path.resolve(testDir, "../screens/v2");
// Shared v2 primitives (the shop-page kit links rows and circles too).
const v2ComponentsRoot = path.resolve(testDir, "../components/v2");

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return /\.tsx$/.test(entry.name) ? [full] : [];
  });
}

describe("v2 Link asChild styles", () => {
  it("given a v2 <Link asChild> > then its child never receives a style array literal", () => {
    const offenders: string[] = [];
    // BrandDetailLink is a <Link asChild> too (brand_detail_opened boundary).
    for (const root of [v2Root, v2ComponentsRoot]) {
      for (const file of files(root)) {
        const source = fs.readFileSync(file, "utf8");
        const pattern = /<(?:Link\s+asChild|BrandDetailLink)\b[^>]*>\s*<(\w+)([\s\S]*?)>/g;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(source))) {
          if (/\bstyle=\{\[/.test(match[2])) {
            offenders.push(`${path.relative(testDir, file)}: <${match[1]}> style array`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
