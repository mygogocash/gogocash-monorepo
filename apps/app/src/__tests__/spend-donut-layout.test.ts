import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
/*
 * The screen's markup and its stylesheet now live in two files — the styles
 * moved to `spend/spendStyles.ts` when the 2,549-line screen was split. These
 * assertions are about the spend screen as a whole, so they read both. Nothing
 * about what they assert changed; only where the source sits.
 */
const screen = [
  fs.readFileSync(
    path.resolve(testDir, "../screens/CustomerSpendScreen.tsx"),
    "utf8",
  ),
  fs.readFileSync(path.resolve(testDir, "../spend/spendStyles.ts"), "utf8"),
].join("\n");

/** The body of one entry in `createSpendStyles`, e.g. `donutWrap: { ... }`. */
function styleBlock(name: string): string {
  const start = screen.indexOf(`    ${name}: {`);
  if (start < 0) throw new Error(`no ${name} style in CustomerSpendScreen`);
  const end = screen.indexOf("\n    },", start);
  return screen.slice(start, end);
}

/**
 * How the ring and its names share the card's width (owner call 2026-09-07).
 *
 * The names sat in a `flex: 1` column, so they took every pixel the fixed
 * 104pt ring left behind — on a wide card that is a small ring beside a short
 * list of words and a large empty gap. The owner asked for the opposite: the
 * names take only the width their own text needs, and the ring spends whatever
 * is left, staying perfectly round as it grows.
 *
 * Pinned as source, the same way the home and shop layouts are: these are three
 * numbers someone chose, and a later "tidy-up" that puts `flex: 1` back on the
 * names would undo the decision silently.
 */
describe("GoGoSpend ring and legend share the card width", () => {
  it("given the names column > then it fits its own content rather than flexing", () => {
    const legend = styleBlock("donutLegend");
    expect(legend).not.toMatch(/\bflex:\s*1\b/);
    // Still allowed to give way on a narrow phone rather than push the ring out.
    expect(legend).toMatch(/flexShrink:\s*1/);
  });

  it("given the ring > then it takes the leftover width and stays square", () => {
    const ring = styleBlock("donutRing");
    expect(ring).toMatch(/\bflex:\s*1\b/);
    expect(ring).toMatch(/aspectRatio:\s*1\b/);
  });

  it("given the row > then the gap between ring and names is 24", () => {
    // `spacing.lg` is 24 — the token, not a loose number.
    expect(styleBlock("donutWrap")).toMatch(/gap:\s*spacing\.lg\b/);
  });

  it("given the ring is now elastic > then the Svg fills its box instead of a fixed 104", () => {
    const start = screen.indexOf("<View style={styles.donutRing}>");
    expect(start).toBeGreaterThan(-1);
    // From the ring's own box forward — the file has other Svgs before it.
    const donutSvg = screen.slice(start, screen.indexOf("</Svg>", start));
    expect(donutSvg).toContain('height="100%"');
    expect(donutSvg).toContain('width="100%"');
    // The viewBox keeps the drawing's own coordinates whatever size it renders.
    expect(donutSvg).toContain('viewBox="0 0 118 118"');
  });
});
