import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #5707: below 768px the frame's dock covers the window's bottom edge, and the
 * frame publishes its height as `--admin-dock-height` on itself and on the
 * window's root (0 at other widths). Anything else pinned to the window's
 * bottom must stand clear of it, or a Save bar, a toast's Undo or a panel's
 * last button sits under the dock. Every class string in src/redesign that
 * sticks or is fixed to the bottom reads the variable (the dock itself
 * aside), and so does the side panel's height.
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

/** Quoted strings and template literals that hold `position` (any variant). */
function classStringsWith(
  source: string,
  position: "sticky" | "fixed",
): string[] {
  const holds = new RegExp(`(^|\\s)(?:[a-z-]+:)*${position}(\\s|$)`);
  return [...source.matchAll(/(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)]
    .map((match) => match[2])
    .filter((text) => holds.test(text));
}

const stickyClassStrings = (source: string) =>
  classStringsWith(source, "sticky");

/** The `bottom-*` offsets in class strings of one position, and those that leave the dock out. */
function bottomOffsets(
  position: "sticky" | "fixed",
  skip: readonly string[] = [],
) {
  const offenders: string[] = [];
  let found = 0;
  for (const file of sourceFiles()) {
    const name = relative(REDESIGN, file);
    if (skip.includes(name)) continue;
    for (const text of classStringsWith(readFileSync(file, "utf8"), position)) {
      const bottoms = text
        .split(/\s+/)
        .filter((token) => /^(?:[a-z-]+:)*bottom-/.test(token));
      for (const bottom of bottoms) {
        found += 1;
        if (!bottom.includes("var(--admin-dock-height,0px)")) {
          offenders.push(`${name}: ${bottom}`);
        }
      }
    }
  }
  return { found, offenders };
}

describe("the dock's space at the bottom (#5707)", () => {
  it("given a sticky bar pinned to the bottom anywhere in src/redesign > then its offset adds the dock's height", () => {
    const { found, offenders } = bottomOffsets("sticky");
    // UnsavedBar, CreateBar and the Sign-in options bar today.
    expect(found).toBeGreaterThanOrEqual(3);
    expect(offenders).toEqual([]);
  });

  it("given a toast or a line fixed to the window's bottom anywhere in src/redesign > then its offset adds the dock's height too, the dock itself aside (review L1)", () => {
    const { found, offenders } = bottomOffsets("fixed", [
      join("frame", "FrameDock.tsx"),
    ]);
    // Create brand's carried toast, the Brands toast and Markets' waiting line today.
    expect(found).toBeGreaterThanOrEqual(3);
    expect(offenders).toEqual([]);
  });

  it("given the scan > then it finds a fixed bottom offset with a variant and one that leaves the dock out", () => {
    const source = `const a = "fixed md:bottom-6 right-6"; const b = "sm:fixed bottom-[calc(var(--admin-dock-height,0px)+1.5rem)]";`;
    const tokens = classStringsWith(source, "fixed").flatMap((text) =>
      text.split(/\s+/).filter((token) => /^(?:[a-z-]+:)*bottom-/.test(token)),
    );
    expect(tokens).toEqual([
      "md:bottom-6",
      "bottom-[calc(var(--admin-dock-height,0px)+1.5rem)]",
    ]);
  });

  it("given the side panel's phone sheet (#5707 S10) > then it covers the dock from above, under a dialog, rather than standing beside it", () => {
    const zOf = (file: string, position: "sticky" | "fixed") => {
      const source = readFileSync(join(REDESIGN, file), "utf8");
      return classStringsWith(source, position).flatMap((text) =>
        text
          .split(/\s+/)
          .map((name) => /^(?:[a-z-]+:)*z-(\d+)$/.exec(name)?.[1])
          .filter((z): z is string => z !== undefined)
          .map(Number),
      );
    };
    const [sheet] = zOf("ui/DetailPanelDock.tsx", "fixed");
    const [dock] = zOf("frame/FrameDock.tsx", "fixed");
    const [topBar] = zOf("frame/FrameTopBar.tsx", "sticky");
    const [dialog] = zOf("ui/Dialog.tsx", "fixed");
    expect(sheet).toBeGreaterThan(dock);
    expect(sheet).toBeGreaterThan(topBar);
    // A ConfirmDialog the panel opens still draws over the sheet. Every other
    // part drawn at the body does too: src/lib/redesignPortalsGate.test.ts
    // checks each one it lists, and Create brand's carried toast (review
    // round 2 L3).
    expect(sheet).toBeLessThan(dialog);
    // It covers the window to its foot: no bottom offset to clear the dock.
    expect(
      classStringsWith(
        readFileSync(join(REDESIGN, "ui/DetailPanelDock.tsx"), "utf8"),
        "fixed",
      ).flatMap((text) => text.split(/\s+/)),
    ).toContain("max-md:inset-0");
  });

  it("given the side panel's pinned box from 768px > then its height leaves the dock's height free", () => {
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
