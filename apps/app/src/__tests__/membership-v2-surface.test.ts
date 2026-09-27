import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Source rules for the v2 GoGoPass paywall (brief sections 3 and 10, slice B1)
 * that a render in happy-dom cannot observe: the OS text-size multiplier and
 * where a price string comes from.
 */
const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../screens/v2/membership");
const sources = readdirSync(dir)
  .filter((file) => /\.(ts|tsx)$/.test(file))
  .map((file) => ({ file, source: readFileSync(resolve(dir, file), "utf8") }));

describe("membership v2 > 200% system text", () => {
  it("clamps no line and caps no font scale anywhere on the paywall", () => {
    // Prices, the renewal disclosure and the CTA must wrap at 200%, never
    // truncate or shrink: a clipped "Renews automatically" line is a
    // disclosure the member did not get to read.
    for (const { file, source } of sources) {
      expect(source, file).not.toMatch(/numberOfLines|maxFontSizeMultiplier|adjustsFontSizeToFit/);
    }
  });

  it("gives text no fixed height, so a scaled line grows its row", () => {
    const planCard = sources.find((entry) => entry.file === "MembershipPlanCard.tsx")?.source ?? "";
    expect(planCard).toContain("minHeight: 52");
    expect(planCard).not.toMatch(/\n\s{4}(price|period|disclosure|ctaLabel|savings): \{[^}]*\bheight:/);
  });
});

describe("membership v2 > prices come from the store", () => {
  it("contains no GoGoPass price or trial literal", () => {
    for (const { file, source } of sources) {
      expect(source, file).not.toMatch(/฿\s?(39|49|390|490)\b/);
      expect(source, file).not.toMatch(/\b(39|49|390|490)\s?(THB|baht)\b/i);
      expect(source, file).not.toMatch(/3 months free/i);
    }
  });
});
