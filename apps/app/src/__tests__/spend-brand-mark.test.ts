import { describe, expect, it } from "vitest";

import { SPEND_BANKS } from "@mobile/spend/spendFrontPage";
import { brandMarkFill } from "@mobile/spend/brandMark";
import { SPEND_IMPORT_APPS } from "@mobile/spend/spendImportApps";

/*
 * Both monogram rows — the five Thai banks and the migrate-in apps — draw a
 * white three-letter mark on the brand's own colour. This is the guard that the
 * mark is actually readable on every one of them, and it covers both rows with
 * the same assertion because they are now one treatment rather than two.
 *
 * The brand hue is kept wherever it can carry white. Only the ones that cannot
 * move, and they move as little as possible: the brand is the entire reason
 * these tiles are coloured at all.
 */
const WHITE = "#FFFFFF";
const TEXT_MINIMUM = 4.5;

function relativeLuminance(hex: string): number {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map(
    (at) => parseInt(value.slice(at, at + 2), 16) / 255,
  );
  const [r, g, b] = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort(
    (x, y) => y - x,
  );
  return (high + 0.05) / (low + 0.05);
}

const EVERY_MARK = [
  ...SPEND_BANKS.map((bank) => [bank.code, bank.hue] as const),
  ...SPEND_IMPORT_APPS.map((app) => [app.code, app.hue] as const),
];

describe("every brand monogram carries a readable white mark", () => {
  it.each(EVERY_MARK)("%s", (_code, hue) => {
    expect(contrast(WHITE, brandMarkFill(hue))).toBeGreaterThanOrEqual(
      TEXT_MINIMUM,
    );
  });

  it("covers both rows, so a new bank or app is caught the day it lands", () => {
    expect(EVERY_MARK.length).toBeGreaterThanOrEqual(8);
  });
});

describe("the brand hue is kept wherever it can be", () => {
  it("leaves a hue that already carries white exactly as it is", () => {
    // SCB's purple reads 10.56:1 — nothing to fix, so nothing is touched.
    expect(brandMarkFill("#4E2A84")).toBe("#4E2A84");
  });

  it("moves only the hues that cannot carry white", () => {
    // MeowJot's orange at 3.42:1 and Money Lover's green at 3.30:1.
    expect(brandMarkFill("#E8602C")).not.toBe("#E8602C");
    expect(brandMarkFill("#16A34A")).not.toBe("#16A34A");
  });

  it("keeps a darkened hue recognisably its own colour", () => {
    // Channels scale toward black rather than blending to grey, so the
    // darkened orange stays an orange: red dominant, blue lowest.
    const darkened = brandMarkFill("#E8602C").replace("#", "");
    const [r, g, b] = [0, 2, 4].map((at) =>
      parseInt(darkened.slice(at, at + 2), 16),
    );
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });
});

describe("brandMarkFill is total", () => {
  it("passes a malformed hue straight back rather than throwing", () => {
    expect(brandMarkFill("nope")).toBe("nope");
  });
});
