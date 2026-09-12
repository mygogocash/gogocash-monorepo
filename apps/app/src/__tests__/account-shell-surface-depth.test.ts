import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { styleBlocks } from "../test-support/spendFigureStyles";

/*
 * Depth comes from the elevation scale, not from a number somebody typed.
 *
 * `profileSurfaceMobile` carried `boxShadow: "0 4px 10px rgba(0, 0, 0, 0.1)"` —
 * a literal that appears in no token file. It is, exactly, piece 1's `raised`
 * level in CSS form (offset-y 4, radius 10, opacity 0.1), so the shell had
 * reinvented a token that already existed a directory away.
 *
 * The cost was dark mode. `elevationCss` picks per palette, and dark `raised` is
 * offset-y 3 / radius 7 / opacity 0.38 — far stronger, because a faint black
 * shadow on a dark surface is no shadow at all. The hard-typed light value was
 * used in both themes, so the Profile hub's mobile surface read flat on dark.
 *
 * Its desktop twin two lines below was already on a token. This pins both.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const SHELL = "src/components/AccountPageShell.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SHELL), "utf8");
const styles = styleBlocks(source);

describe("the account shell's surfaces", () => {
  it("declares the two profile surfaces this pins", () => {
    // Without this a rename turns both assertions below into silent passes.
    expect(styles.has("profileSurfaceMobile")).toBe(true);
    expect(styles.has("profileSurfaceDesktop")).toBe(true);
  });

  it("takes the mobile surface's depth from the elevation scale", () => {
    const body = styles.get("profileSurfaceMobile") as string;
    expect(body).toContain("elevationCss(");
    expect(body).not.toMatch(/boxShadow:\s*"/);
  });

  it("records the one remaining hand-typed shadow, so a new one cannot slip in", () => {
    /*
     * `cashbackSummaryCard` carries `0 2px 16px rgba(0,0,0,0.06)`, which
     * matches no level on the elevation scale. Unlike `profileSurfaceMobile`,
     * migrating it would CHANGE how it looks — that is a design decision and
     * not this change's to make. It is recorded rather than converted, so a
     * SECOND hand-typed shadow fails here and gets a deliberate answer.
     */
    // Read from the raw source: this file declares more than one StyleSheet,
    // and `styleBlocks` keeps a single indent level per file, so it sees only
    // one of them.
    const literals = [...source.matchAll(/boxShadow:\s*"([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(literals).toEqual(["0 2px 16px rgba(0,0,0,0.06)"]);
  });
});
