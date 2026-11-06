import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #5707: below 768px the frame's dock covers the window's bottom edge, and the
 * frame publishes its height as `--admin-dock-height` (0 at other widths and
 * while the on-screen keyboard is open). Anything else pinned to the window's
 * bottom must stand clear of it, or a Save bar or a panel's last button sits
 * under the dock. Every class string in src/redesign that sticks to the bottom
 * reads the variable, and so does the side panel's height.
 */
const REDESIGN = resolve(process.cwd(), "src/redesign");

function sourceFiles(dir = REDESIGN): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** Quoted strings and template literals that hold `sticky`. */
function stickyClassStrings(source: string): string[] {
  return [...source.matchAll(/(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)]
    .map((match) => match[2])
    .filter((text) => /(^|\s)sticky(\s|$)/.test(text));
}

describe("the dock's space at the bottom (#5707)", () => {
  it("given a sticky bar pinned to the bottom anywhere in src/redesign > then its offset adds the dock's height", () => {
    const offenders: string[] = [];
    let found = 0;
    for (const file of sourceFiles()) {
      for (const text of stickyClassStrings(readFileSync(file, "utf8"))) {
        const bottoms = text
          .split(/\s+/)
          .filter((name) => /^(?:[a-z-]+:)*bottom-/.test(name));
        for (const bottom of bottoms) {
          found += 1;
          if (!bottom.includes("var(--admin-dock-height,0px)")) {
            offenders.push(`${relative(REDESIGN, file)}: ${bottom}`);
          }
        }
      }
    }
    // UnsavedBar, CreateBar and the Sign-in options bar today.
    expect(found).toBeGreaterThanOrEqual(3);
    expect(offenders).toEqual([]);
  });

  it("given the side panel's pinned box > then its height leaves the dock's height free", () => {
    const source = readFileSync(
      join(REDESIGN, "ui/DetailPanelDock.tsx"),
      "utf8",
    );
    const heights = stickyClassStrings(source).flatMap((text) =>
      text.split(/\s+/).filter((name) => name.startsWith("h-[")),
    );
    expect(heights).toEqual([
      "h-[calc(100dvh-var(--admin-header-bottom,0px)-var(--admin-dock-height,0px)-0.5rem)]",
    ]);
  });
});
