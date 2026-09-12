import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { typography } from "@mobile/theme/tokens";
import {
  AMOUNT_TYPE_LIFT,
  INTRO_HEADLINE_SIZE,
} from "@mobile/spend/spendLayout";
import {
  SPEND_INTRO_CAPTION_LIFT,
  SPEND_INTRO_CUP_LOOK,
} from "@mobile/spend/spendIntro";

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

  it("changes nothing in the shipped scale", () => {
    // Additive only — 149 files import this module.
    expect(typography.pageTitle).toBe(32);
    expect(typography.pageTitleLineHeight).toBe(40);
    expect(typography.headline).toBe(28);
    expect(typography.title).toBe(20);
    expect(typography.titleLineHeight).toBe(28);
    expect(typography.body).toBe(15);
  });
});

/*
 * The spec's Testing table asks for both halves of the same rule: every
 * display token carries a Thai leading (above), AND no figure style anywhere
 * in GoGoSpend sets a size above `pageTitle` without an explicit line height
 * of its own — the exact shape of the #2630 clipping bug, one scale step up.
 * Only the first half shipped; this is the second.
 *
 * This is a SOURCE assertion over spendStyles.ts, not a render assertion —
 * happy-dom has no font metrics, so a render test cannot see a clipped
 * ascender either. `fontSize` in that file is sometimes a numeric literal
 * (`14`) and sometimes an imported or dotted token (`typography.displayLg.size`,
 * `typography.headline + AMOUNT_TYPE_LIFT`) — a purely textual guard cannot
 * tell "56" from a token that HAPPENS to be 56 without resolving the token.
 * This guard resolves every identifier it finds against the SAME modules
 * spendStyles.ts itself imports them from (rather than a hand-typed number
 * that could drift from the source of truth), so it sees through the token
 * indirection instead of only matching literals. An identifier it does not
 * recognise fails LOUDLY (a strict `throw`, not a silent skip) naming the
 * exact expression, so a future style added with a genuinely unresolvable
 * fontSize cannot slip past this guard unnoticed the way the missing half of
 * this rule did.
 */
describe("no figure style sets a size above pageTitle without an explicit lineHeight", () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const spendStylesSource = fs.readFileSync(
    path.resolve(testDir, "../spend/spendStyles.ts"),
    "utf8",
  );

  /** Every identifier `spendStyles.ts` uses inside a `fontSize:` expression. */
  const KNOWN_VALUES: Record<string, number> = {
    "typography.title": typography.title,
    "typography.caption": typography.caption,
    "typography.label": typography.label,
    "typography.action": typography.action,
    "typography.headline": typography.headline,
    "typography.body": typography.body,
    "typography.displayLg.size": typography.displayLg.size,
    INTRO_HEADLINE_SIZE,
    AMOUNT_TYPE_LIFT,
    SPEND_INTRO_CAPTION_LIFT,
    "SPEND_INTRO_CUP_LOOK.fontSize": SPEND_INTRO_CUP_LOOK.fontSize,
  };

  /** Resolves a `fontSize:` right-hand side like `typography.headline + AMOUNT_TYPE_LIFT`. */
  function resolveFontSize(expr: string): number {
    const terms = expr.trim().split(/\s*([+-])\s*/);
    let total: number | undefined;
    let op = "+";
    for (const term of terms) {
      if (term === "+" || term === "-") {
        op = term;
        continue;
      }
      const value = term in KNOWN_VALUES ? KNOWN_VALUES[term] : Number(term);
      if (!Number.isFinite(value)) {
        throw new Error(
          `display-type-scale guard cannot resolve fontSize expression "${expr}" ` +
            `(unknown term "${term}") — add it to KNOWN_VALUES so this guard can see it`,
        );
      }
      total =
        total === undefined
          ? value
          : op === "+"
            ? total + value
            : total - value;
    }
    return total!;
  }

  it("holds for every style block spendStyles.ts defines", () => {
    // Matches every top-level `name: { ... },` entry inside StyleSheet.create,
    // the same indentation-backreference shape spend-tabular-figures.test.ts
    // and spend-figures-stay-monochrome.test.ts already use for one style at
    // a time — this walks all of them instead of a named subset. The trailing
    // `\n` is a lookahead, not consumed: two adjacent blocks share the blank
    // line between them, and consuming it would leave the next block with no
    // leading `\n` of its own to match, silently skipping every other block.
    const blockPattern = /\n(\s*)(\w+): \{([\s\S]*?)\n\1\},(?=\n)/g;
    let match: RegExpExecArray | null;
    let stylesWithLargeFontSize = 0;

    while ((match = blockPattern.exec(spendStylesSource))) {
      const [, , name, body] = match;
      const fontSizeMatch = /fontSize:\s*([^,\n]+),/.exec(body);
      if (!fontSizeMatch) continue;

      const size = resolveFontSize(fontSizeMatch[1]);
      if (size <= typography.pageTitle) continue;

      stylesWithLargeFontSize += 1;
      expect(
        body,
        `${name} sets fontSize ${size} (above pageTitle ${typography.pageTitle}) but has no explicit lineHeight`,
      ).toMatch(/lineHeight:/);
    }

    // A guard that silently matched nothing would pass for the wrong reason.
    // `introSumBig` (typography.displayLg.size, 56) is always in this file, so
    // this can never legitimately read 0.
    expect(stylesWithLargeFontSize).toBeGreaterThan(0);
  });

  it("the intro figure takes its leading from the display scale", () => {
    // 58/61 is a ratio of 1.05 — below the 1.08 Anuphan floor this same file
    // enforces on every display token. The hero figure of the first-look
    // screen was the one place that floor was not actually applied.
    const body = /\n(\s*)introSumBig: \{([\s\S]*?)\n\1\},/.exec(
      spendStylesSource,
    )?.[2];
    expect(body, "introSumBig is missing from spendStyles").toBeDefined();
    expect(body).toContain("fontSize: typography.displayLg.size");
    expect(body).toContain("lineHeight: typography.displayLg.lineTh");
  });

  it("leaves no orphaned intro figure tokens behind", () => {
    const layout = fs.readFileSync(
      path.resolve(testDir, "../spend/spendLayout.ts"),
      "utf8",
    );
    expect(layout).not.toContain("INTRO_FIGURE_SIZE");
    expect(layout).not.toContain("INTRO_FIGURE_LINE");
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
  const UNRESOLVED_SPELLINGS = new Set([
    "scaled(10.5)",
    "scaled(19)",
    "scaled(10)",
    "scaled(9.5)",
    "SPEND_INTRO_CUP_LOOK.fontSize",
    "typography.caption + SPEND_INTRO_CAPTION_LIFT",
    "INTRO_HEADLINE_SIZE",
    "typography.headline + AMOUNT_TYPE_LIFT",
  ]);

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
