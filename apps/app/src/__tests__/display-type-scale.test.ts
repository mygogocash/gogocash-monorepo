import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { typography } from "@mobile/theme/tokens";

/*
 * The shipped scale stops at `pageTitle` 32/40, which is a HEADING size.
 * Editorial numbers need a size that cannot be mistaken for a title.
 *
 * THAI LEADING IS A CORRECTNESS REQUIREMENT, not a refinement. Anuphan carries
 * marks above and below the line that DM Sans has no equivalent for, so a line
 * box measured against Latin clips them. This is the same failure as #2630,
 * where a 36px amount field with no line box of its own clipped the top of its
 * own digits on iOS and the placeholder nought rendered as a bare "u" — and
 * happy-dom lays text out with NO font metrics, so no render test can ever
 * catch it. Display sizes make that failure bigger, not smaller.
 */
const DISPLAY_STEPS = ["display", "displayLg"] as const;

describe("the display scale", () => {
  it.each(DISPLAY_STEPS)("%s sits above the heading scale", (step) => {
    expect(typography[step].size).toBeGreaterThan(typography.pageTitle);
  });

  it.each(DISPLAY_STEPS)(
    "%s carries a Thai leading above its Latin one",
    (step) => {
      const { line, lineTh } = typography[step];
      expect(lineTh).toBeGreaterThan(line);
      // Anuphan needs roughly 1.12x; below 1.08 the marks start to clip.
      expect(lineTh / line).toBeGreaterThanOrEqual(1.08);
    },
  );

  it.each(DISPLAY_STEPS)("%s gives its type room to breathe", (step) => {
    const { size, line } = typography[step];
    expect(line).toBeGreaterThan(size);
  });

  it("keeps display steps above the heading scale", () => {
    expect(typography.pageTitle).toBe(34);
    expect(typography.pageTitleLineHeight).toBe(41);
    expect(typography.headline).toBe(28);
    expect(typography.title).toBe(22);
    expect(typography.titleLineHeight).toBe(28);
    expect(typography.body).toBe(17);
  });
});

/*
 * The scale above is sound in itself — and until now nothing checked that a
 * screen actually USED it. `amountInput` on the withdraw screen set
 * `fontSize: 44` by hand with no line box at all: display size, reached
 * without touching the display tokens, so every assertion above stayed green
 * while the exact #2630 failure sat one scale step larger in production.
 *
 * So this scans CONSUMERS, derived from the tree rather than from a list.
 *
 * Two corrections since the first version, both found by review:
 *
 * 1. It filtered blocks to the SHALLOWEST indentation in each file, copied
 *    from a helper that scans one stylesheet at a time. Applied file-wide that
 *    silently dropped every style of any sheet built inside a factory, because
 *    a shallower sibling literal set the floor — 151 blocks across 15 files,
 *    including all 46 on CustomerGoGoTrackScreen. The filter existed to reject
 *    nested literals like `shadowOffset: { width, height }`; a block without a
 *    `fontSize` is rejected anyway, so it is simply gone.
 *
 * 2. It resolved only integer literals and `typography.display*.size`, and
 *    skipped anything else IN SILENCE — decimals, scale names, computed sizes.
 *    Unresolved spellings are now recorded, and a new one fails here rather
 *    than disappearing.
 */
describe("display-size type in the app", () => {
  const SRC_ROOT = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  /** A named object-literal entry, of any shape. */
  /*
   * `[ \t]*` for the indent: `\s` matches a newline, so a blank line above a
   * style landed in the capture and the `\1` backreference then looked for a
   * closing line that does not exist — dropping the block in silence.
   */
  const STYLE_BLOCK = /\n([ \t]*)(\w+): \{([\s\S]*?)\n\1\},(?=\n)/g;

  /**
   * Spellings this scan cannot turn into a number. Recorded rather than
   * skipped: every one is far below the display floor today, and a NEW
   * spelling fails this test so somebody decides deliberately.
   */
  // The four GoGoSpend spellings left with the tracker (#6834).
  const UNRESOLVED_SPELLINGS = new Set<string>();

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || entry.name === "test-support")
          continue;
        out.push(...sourceFiles(full));
      } else if (/\.tsx?$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }

  const scale = typography as unknown as Record<string, unknown>;

  /** Pixels, or null when the expression is not a number this can read. */
  function resolveSize(expression: string): number | null {
    if (/^[\d.]+$/.test(expression)) return Number(expression);
    const step = /^typography\.(\w+)\.size$/.exec(expression);
    if (step) {
      const entry = scale[step[1]];
      if (typeof entry === "object" && entry !== null) {
        const size = (entry as { size?: unknown }).size;
        if (typeof size === "number") return size;
      }
      return null;
    }
    const named = /^typography\.(\w+)$/.exec(expression);
    if (named && typeof scale[named[1]] === "number") {
      return scale[named[1]] as number;
    }
    return null;
  }

  const offenders: string[] = [];
  const unresolved = new Set<string>();
  const scannedFiles = new Set<string>();
  let scanned = 0;

  for (const file of sourceFiles(SRC_ROOT)) {
    const source = fs.readFileSync(file, "utf8");
    let match: RegExpExecArray | null;
    STYLE_BLOCK.lastIndex = 0;
    while ((match = STYLE_BLOCK.exec(source))) {
      const name = match[2];
      const body = match[3];
      const declared = /fontSize:\s*([^,\n]+)/.exec(body);
      if (!declared) continue;
      scanned += 1;
      scannedFiles.add(path.relative(SRC_ROOT, file));

      const expression = declared[1].trim();
      const size = resolveSize(expression);
      if (size === null) {
        unresolved.add(expression);
        continue;
      }
      if (size < typography.display.size) continue;

      const rel = path.relative(SRC_ROOT, file);
      if (/lineHeight:\s*typography\.\w+\.lineTh/.test(body)) continue;
      const lineHeight = /lineHeight:\s*([\d.]+)/.exec(body);
      if (!lineHeight) {
        offenders.push(`${rel} → ${name} (${size}px, no lineHeight)`);
      } else if (Number(lineHeight[1]) / size < 1.08) {
        offenders.push(
          `${rel} → ${name} (${size}px / ${lineHeight[1]}px, ratio ${(
            Number(lineHeight[1]) / size
          ).toFixed(2)})`,
        );
      }
    }
  }

  it("scans the styles, not just the files", () => {
    // The first version asserted the file WALK found >100 files, which stays
    // true even if the block scan matches nothing and `offenders` is trivially
    // empty. Count what actually reached the rule.
    expect(scanned).toBeGreaterThan(300);
  });

  it("reaches stylesheets built inside a factory", () => {
    /*
     * These three return StyleSheet.create from a factory AND declare a
     * shallower sibling literal, so the old shallowest-indent filter set the
     * floor above every one of their style blocks and dropped the lot —
     * 46, 38 and 39 respectively. Asserted against the scan this suite
     * actually runs, not against a fresh regex, or it proves nothing.
     */
    for (const file of [
      "screens/CustomerGoGoTrackScreen.tsx",
      "screens/CustomerSubscriptionScreen.tsx",
      "components/shop/ShopCouponDeals.tsx",
    ]) {
      expect(scannedFiles.has(file), `${file} never reached the rule`).toBe(
        true,
      );
    }
  });

  it("can read every font size it meets, or says which it cannot", () => {
    expect([...unresolved].sort()).toEqual([...UNRESOLVED_SPELLINGS].sort());
  });

  it("gives every display-size style a Thai line box", () => {
    expect(offenders).toEqual([]);
  });
});
