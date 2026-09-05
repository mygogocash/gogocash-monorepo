import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../../..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!entry.endsWith(".tsx")) continue;
    if (entry.endsWith(".test.tsx")) continue;
    out.push(full);
  }
  return out;
}

/**
 * Every `<Modal ...>` opening tag in a file, with its attribute text.
 *
 * Stopping at the first ">" is wrong: an `onClose={() => ...}` attribute
 * contains one, which truncated the tag before `isFullscreen` and made the rule
 * below silently pass. The tag ends at the first ">" outside any braces.
 */
function modalOpeningTags(source: string): string[] {
  const tags: string[] = [];
  const opener = /<Modal\b/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(source)) !== null) {
    let depth = 0;
    let index = match.index + match[0].length;
    for (; index < source.length; index += 1) {
      const char = source[index];
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
      else if (char === ">" && depth === 0) break;
    }
    tags.push(source.slice(match.index + match[0].length, index));
  }
  return tags;
}

function isFullscreenTruthy(attributes: string): boolean {
  if (!attributes.includes("isFullscreen")) return false;
  return !/isFullscreen=\{false\}/.test(attributes);
}

/**
 * Owner, 2026-09-05: a full-screen sheet paints over the menu bar and the header, so while
 * it is open there is no way to reach any other admin screen. The owner's rule
 * is that every screen keeps its menu bar on the left and its header on top, so
 * a full-bleed panel must fill the content area rather than the viewport.
 */
describe("full-screen admin modals", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const source = readFileSync(file, "utf8");
    for (const attributes of modalOpeningTags(source)) {
      if (!isFullscreenTruthy(attributes)) continue;
      if (attributes.includes("fillsContentArea")) continue;
      offenders.push(relative(SRC, file));
    }
  }

  it("given any full-screen modal > then it fills the content area, not the viewport", () => {
    expect(offenders).toEqual([]);
  });

  it("the scan actually finds the modals it is meant to police", () => {
    // A silent zero-match scan would pass the rule above forever.
    const seen = sourceFiles(SRC).filter((file) =>
      modalOpeningTags(readFileSync(file, "utf8")).some(isFullscreenTruthy),
    );
    expect(seen.length).toBeGreaterThanOrEqual(3);
  });
});
