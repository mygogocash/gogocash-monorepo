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
 * So this scans CONSUMERS, derived from the tree rather than from a list. A
 * screen written tomorrow is covered the day it is written.
 */
describe("display-size type in the app", () => {
  const SRC_ROOT = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  /** Top-level entries of a StyleSheet-shaped object literal. */
  const STYLE_BLOCK = /\n(\s*)(\w+): \{([\s\S]*?)\n\1\},(?=\n)/g;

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

  const offenders: string[] = [];
  for (const file of sourceFiles(SRC_ROOT)) {
    const source = fs.readFileSync(file, "utf8");
    const found: Array<{ indent: number; name: string; body: string }> = [];
    let match: RegExpExecArray | null;
    STYLE_BLOCK.lastIndex = 0;
    while ((match = STYLE_BLOCK.exec(source))) {
      found.push({
        indent: match[1].length,
        name: match[2],
        body: match[3],
      });
    }
    if (found.length === 0) continue;
    const top = Math.min(...found.map((entry) => entry.indent));
    for (const entry of found) {
      if (entry.indent !== top) continue;
      const literal = /fontSize:\s*(\d+)/.exec(entry.body);
      const token = /fontSize:\s*typography\.(display\w*)\.size/.exec(
        entry.body,
      );
      const size = token
        ? typography[token[1] as (typeof DISPLAY_STEPS)[number]].size
        : literal
          ? Number(literal[1])
          : null;
      if (size === null || size < typography.display.size) continue;

      const thaiToken = /lineHeight:\s*typography\.\w+\.lineTh/.test(
        entry.body,
      );
      if (thaiToken) continue;
      const lineHeight = /lineHeight:\s*(\d+)/.exec(entry.body);
      const rel = path.relative(SRC_ROOT, file);
      if (!lineHeight) {
        offenders.push(`${rel} → ${entry.name} (${size}px, no lineHeight)`);
      } else if (Number(lineHeight[1]) / size < 1.08) {
        offenders.push(
          `${rel} → ${entry.name} (${size}px / ${lineHeight[1]}px, ratio ${(
            Number(lineHeight[1]) / size
          ).toFixed(2)})`,
        );
      }
    }
  }

  it("scans a real tree", () => {
    // Without this the assertion below passes when the walk finds nothing.
    expect(sourceFiles(SRC_ROOT).length).toBeGreaterThan(100);
  });

  it("gives every display-size style a Thai line box", () => {
    expect(offenders).toEqual([]);
  });
});
