import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  figureColour,
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
} from "../test-support/spendFigureStyles";

/*
 * Expressive colour, on a screen full of money, is only safe under one rule:
 * it attaches to SURFACES and CATEGORIES, never to the figures. A gradient on
 * a balance reads as a promo rather than as money.
 *
 * The version of this guard that shipped read a hand-kept list of names in one
 * file, and a `colors.primary` on a baht figure lived in BOTH spend
 * stylesheets the whole time it was green. This one derives its subjects (see
 * spendFigureStyles.ts) and covers every spend file.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const sources = readSpendSources(mobileRoot);
const scan = scanSpendFigures(sources);

/**
 * The only colours a figure may take. SEMANTIC, never categorical.
 *
 * `colors.primary` is NOT here, and its absence is the point. It is #00CC99 in
 * BOTH palettes — roughly 2:1 on a white card, below even AA Large — which is
 * the same finding customer-credit-score.render.test.tsx already fences for
 * icons. Green-means-positive is a meaning worth keeping; `colors.accentSoft`
 * (#007D5E light, ~5.1:1) is how it is kept legible, and it is the token
 * duoValueIn and duoFillIn already use.
 */
const LIGHT_SAFE = new Set([
  "colors.ink",
  "colors.muted",
  "colors.textSoft",
  "colors.primaryDark",
  "colors.accentSoft",
  "colors.danger",
]);
/** The dark palette sits on a dark card, where the brand green is legible. */
const DARK_SAFE = new Set([...LIGHT_SAFE, "colors.primary"]);

/**
 * Returns the offending sub-expression, or null.
 *
 * This checks the SHAPE of the whole expression rather than searching it for
 * known-bad substrings, which is what closes the two holes the old guard had.
 * Substring matching whitelisted the head of a call (`pickThemed(`) and let
 * anything ride inside it; and searching for a hex literal cannot see a
 * category hue that arrives as a NAMED TOKEN and carries no hex at all. Here
 * every argument has to be a token from the allowed set by name — an unknown
 * identifier fails on the grounds that it is unknown.
 */
function colourViolation(value: string | null): string | null {
  if (value === null) return null;
  const flat = value.replace(/\s+/g, " ").trim();
  const themed = /^pickThemed\(\s*colors\s*,\s*([^,]+?)\s*,\s*([^,)]+?)\s*,?\s*\)$/.exec(
    flat,
  );
  if (themed) {
    if (!LIGHT_SAFE.has(themed[1])) return themed[1];
    if (!DARK_SAFE.has(themed[2])) return themed[2];
    return null;
  }
  return LIGHT_SAFE.has(flat) ? null : flat;
}

const everyFigure = [...scan].flatMap(([sheet, found]) =>
  [...found.all].sort().map((name) => [sheet, name] as const),
);

/**
 * The ONE figure allowed a colour outside the set, by name and with a reason.
 *
 * `introSumBig` is the first-look illustration's headline figure: ฿60 × 365,
 * a number nobody owns, painted on its own dark brown gradient frame
 * (#2F1F14 → #3E2A1B) where SPEND_INTRO_FRAME.figure reads at high contrast.
 * SPEND_INTRO_FRAME's own comment records why it is deliberately NOT the brand
 * green — "that belongs to the button alone". The monochrome rule protects a
 * member's own money from reading as a promo; this figure IS the promo.
 *
 * Pinned by count, not just by name: a second entry is a rule being eroded,
 * and has to be argued for rather than appended to.
 */
const COLOUR_EXCEPTIONS = new Map<string, string>([
  [
    "src/spend/spendStyles.ts::introSumBig",
    "first-look illustration figure on its own dark frame, not a member's money",
  ],
]);

describe("the monochrome rule has exactly one exception", () => {
  it("and it is the intro illustration's figure", () => {
    expect([...COLOUR_EXCEPTIONS.keys()]).toEqual([
      "src/spend/spendStyles.ts::introSumBig",
    ]);
  });

  it("still points at a style that exists", () => {
    for (const key of COLOUR_EXCEPTIONS.keys()) {
      const [sheet, name] = key.split("::");
      expect(styleBlocks(sources[sheet]).has(name), key).toBe(true);
    }
  });
});

describe("figures stay monochrome, in every spend file", () => {
  it("has figures to check in more than one sheet", () => {
    // A derivation that quietly matched nothing would pass for the wrong reason.
    expect(everyFigure.length).toBeGreaterThan(15);
    expect(new Set(everyFigure.map(([sheet]) => sheet)).size).toBeGreaterThan(1);
  });

  it.each(everyFigure)("%s / %s takes no category hue or gradient", (sheet, name) => {
    const body = styleBlocks(sources[sheet]).get(name)!;
    expect(body).not.toContain("spendCategoryPaint");
    expect(body).not.toContain("spendCategoryLine");
    expect(body).not.toContain("Gradient");
  });

  it.each(everyFigure)("%s / %s takes an allowed colour", (sheet, name) => {
    const body = styleBlocks(sources[sheet]).get(name)!;
    const offender = colourViolation(figureColour(body));
    const excused = COLOUR_EXCEPTIONS.get(`${sheet}::${name}`);
    if (excused) {
      // An excused style must still BE the thing that was excused.
      expect(offender, `${sheet} ${name} no longer needs its exception`).not.toBeNull();
      return;
    }
    expect(
      offender,
      `${sheet} ${name}: "${offender}" is not a colour a figure may take`,
    ).toBeNull();
  });
});

/*
 * A figure style whose ONLY property is a colour exists for one reason: to
 * recolour a number. That is the banned shape stated directly, and it is the
 * shape `frameValuePos` had in BOTH sheets.
 *
 * Direction is already on screen without it. Every one of these figures is
 * prefixed `+` or `−` and sits under its own label, and the duo balance swaps
 * the label too ("Short by" / "Left over").
 */
describe("no figure style exists only to recolour a number", () => {
  it.each(everyFigure)("%s / %s carries more than a colour", (sheet, name) => {
    const body = styleBlocks(sources[sheet]).get(name)!;
    const properties = body
      .split("\n")
      .map((line) => /^\s*([A-Za-z]+):/.exec(line)?.[1])
      .filter((key): key is string => key !== undefined);
    expect(
      properties,
      `${sheet} ${name} sets nothing but a colour — direction belongs to the sign and the label`,
    ).not.toEqual(["color"]);
  });
});

/*
 * Once colour is off the figure the SIGN is the only thing carrying direction,
 * so it has to be one glyph. CustomerSpendScreen.tsx used an ASCII hyphen in
 * the Left-over frame while both other sites used U+2212.
 */
describe("the minus sign is one glyph across the tabs", () => {
  it.each([
    "src/screens/CustomerSpendScreen.tsx",
    "src/screens/CustomerSpendAllScreen.tsx",
  ])("%s never renders a bare ASCII hyphen before an amount", (file) => {
    expect(sources[file]).not.toMatch(/["'`]-\$\{format/);
    expect(sources[file]).not.toMatch(/\? "-" :|: "-"/);
  });
});
