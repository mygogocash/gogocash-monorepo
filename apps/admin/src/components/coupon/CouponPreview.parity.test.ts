import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Owner, 2026-09-05: the coupon editor shows a preview of the customer card. The real card
 * is a React Native component and cannot render here, so admin draws its own.
 * Two drawings of one thing drift, and a preview that lies is worse than none.
 *
 * These assertions read the phone app directly. If someone changes a line on
 * the customer card, or the wording behind it, this fails until the preview is
 * brought back into step.
 */
const APP = resolve(__dirname, "../../../../app/src");
const ADMIN_LINES = resolve(__dirname, "../../lib/couponPreviewLines.ts");
const BRAND_SHELL = resolve(
  __dirname,
  "../../../../../packages/brand-shell/src",
);

const card = readFileSync(
  resolve(APP, "components/shop/ShopCouponDeals.tsx"),
  "utf8",
);
const catalogue = JSON.parse(
  readFileSync(resolve(APP, "messages/mobile-overlay.en.json"), "utf8"),
) as Record<string, string>;
const previewLines = readFileSync(ADMIN_LINES, "utf8");

/** The lines the card paints on its face, in the order it paints them. */
function cardFaceTestIds(): string[] {
  return [...card.matchAll(/testID="(coupon-[a-z-]+)"/g)].map((m) => m[1]);
}

describe("coupon preview parity", () => {
  it("given the customer card > then the preview covers every line on its face", () => {
    const onCard = new Set(cardFaceTestIds());
    // Rendered by the card but deliberately not previewed: the description
    // moved off the face and now waits inside the terms panel, which is behind
    // a tap. The preview draws the face only.
    const notPreviewed = new Set(["coupon-terms-description"]);

    const previewed: Record<string, string> = {
      "coupon-brand": "brand",
      "coupon-name": "name",
      "coupon-headline": "headline",
      "coupon-conditions": "conditions",
      "coupon-quantity": "quantity",
      "coupon-period": "period",
    };

    const missing = [...onCard]
      .filter((id) => !notPreviewed.has(id))
      .filter((id) => !(id in previewed));
    expect(missing).toEqual([]);

    for (const field of Object.values(previewed)) {
      expect(previewLines).toContain(`${field}:`);
    }
  });

  it("given the card's wording > then the preview repeats every phrase it uses", () => {
    // Derived, not hand-listed: a hand-written list is exactly how the per-user
    // limit slipped through — the card gained two phrases and this guard, which
    // only knew the old ones, stayed green.
    const onTheFace = Object.entries(catalogue).filter(
      ([key, value]) =>
        key.startsWith("coupon") && card.includes(`tc("${value}"`),
    );

    // Wording the card uses somewhere other than the face of the coupon, which
    // the preview does not draw.
    const notOnTheFace = new Set<string>([]);

    const missing = onTheFace
      .filter(([key]) => !notOnTheFace.has(key))
      .filter(([, value]) => {
        // Strip placeholders: the preview builds the same sentence around its
        // own values, so only the literal words have to match.
        const words = value
          .split(/\{[a-z]+\}/i)
          .map((part) => part.trim())
          .filter((part) => part.length > 0);
        return !words.every((part) => previewLines.includes(part));
      })
      .map(([key]) => key);

    expect(missing).toEqual([]);
    expect(onTheFace.length).toBeGreaterThanOrEqual(9);
  });

  it("given the card's date format > then the preview prints the same month names", () => {
    const appDates = readFileSync(resolve(APP, "api/upsizeEndDate.ts"), "utf8");
    const months = [...appDates.matchAll(/"([A-Z][a-z]{2})",/g)].map(
      (m) => m[1],
    );
    expect(months.length).toBeGreaterThanOrEqual(12);
    for (const month of months.slice(0, 12)) {
      expect(previewLines).toContain(`"${month}"`);
    }
  });
});

const cardStyleSource = readFileSync(
  resolve(__dirname, "../../lib/couponCardStyle.ts"),
  "utf8",
);
const palette = readFileSync(resolve(APP, "theme/colorPalettes.ts"), "utf8");
const brandShellTheme = readFileSync(resolve(BRAND_SHELL, "theme.ts"), "utf8");
const brandShellTokens = readFileSync(
  resolve(BRAND_SHELL, "tokens.ts"),
  "utf8",
);

/** The body of a named entry in the app's StyleSheet, e.g. `couponBody`. */
function appStyle(name: string): string {
  const start = card.indexOf(`${name}: {`);
  if (start === -1) throw new Error(`no style named ${name} on the card`);
  const end = card.indexOf("\n    },", start);
  return card.slice(start, end);
}

function appNumber(styleName: string, property: string): number {
  const match = new RegExp(`${property}:\\s*(-?[\\d.]+)`).exec(
    appStyle(styleName),
  );
  if (!match) throw new Error(`${styleName}.${property} is not a number`);
  return Number(match[1]);
}

/**
 * The hex brand-shell's light theme hands out for `key`. theme.ts maps each key
 * to a token (`    card: brandColors.card,`) and tokens.ts holds the hex, so both
 * are read as text. Throws if either shape changes, rather than guessing.
 */
function brandShellLight(key: string): string {
  const mapping = new RegExp(`\\n    ${key}: brandColors\\.(\\w+),`).exec(
    brandShellTheme,
  );
  if (!mapping) throw new Error(`brand-shell theme.ts has no ${key} mapping`);
  const hex = new RegExp(`\\n  ${mapping[1]}: "(#[0-9A-Fa-f]{6})"`).exec(
    brandShellTokens,
  );
  if (!hex) throw new Error(`brand-shell tokens.ts has no ${mapping[1]}`);
  return hex[1];
}

/** Resolve `colors.ink` (or a literal) to the hex the light palette uses. */
function appColor(styleName: string, property: string): string {
  const block = appStyle(styleName);
  const token = new RegExp(`${property}:\\s*colors\\.(\\w+)`).exec(block);
  if (token) {
    // A colour brand-shell shares is read from it (`card: brandLight.card,`),
    // so its hex comes from brand-shell's own tokens.
    const shared = new RegExp(`\\n  ${token[1]}: brandLight\\.(\\w+),`).exec(
      palette,
    );
    if (shared) return brandShellLight(shared[1]).toUpperCase();
    const hex = new RegExp(`\\n  ${token[1]}: "(#[0-9A-Fa-f]{6})"`).exec(
      palette,
    );
    if (!hex) {
      throw new Error(`palette has no hex or brandLight for ${token[1]}`);
    }
    return hex[1].toUpperCase();
  }
  const literal = new RegExp(`${property}:\\s*"(#[0-9A-Fa-f]{6})"`).exec(block);
  if (!literal) throw new Error(`${styleName}.${property} is not a colour`);
  return literal[1].toUpperCase();
}

describe("coupon preview geometry", () => {
  // Owner, 2026-09-05: "i want it 100% the same". Every number the preview
  // draws with is checked against the phone's own stylesheet here, so a change
  // on the card cannot quietly leave the preview behind.
  const cases: [string, number | string][] = [
    [String(appNumber("couponBody", "borderRadius")), "radius: 26"],
    [String(appNumber("couponBody", "paddingTop")), "paddingTop: 22"],
    [String(appNumber("couponBody", "paddingBottom")), "paddingBottom: 18"],
    [String(appNumber("couponBody", "paddingHorizontal")), "paddingX: 20"],
    [String(appNumber("couponBrand", "fontSize")), "size: 22"],
    [String(appNumber("couponName", "fontSize")), "size: 17"],
    [String(appNumber("couponName", "letterSpacing")), "letterSpacing: 1.2"],
    [String(appNumber("headlineBand", "paddingHorizontal")), "paddingX: 14"],
    [String(appNumber("headlineBand", "paddingVertical")), "paddingY: 10"],
    [String(appNumber("headlineText", "fontSize")), "size: 22"],
    [String(appNumber("conditionsText", "fontSize")), "size: 15"],
    [String(appNumber("conditionsText", "lineHeight")), "lineHeight: 19"],
    [String(appNumber("quantityText", "fontSize")), "size: 20"],
    [String(appNumber("periodText", "fontSize")), "size: 15"],
    [String(appNumber("perforation", "marginTop")), "marginTop: 14"],
    [String(appNumber("perforation", "marginBottom")), "marginBottom: 4"],
    [String(appNumber("perforationNotch", "height")), "size: 16"],
    [String(appNumber("perforationNotch", "top")), "top: -8"],
    [String(appNumber("actionPill", "minHeight")), "minHeight: 52"],
    [String(appNumber("actionPill", "paddingLeft")), "paddingLeft: 18"],
    [String(appNumber("actionPill", "paddingRight")), "paddingRight: 6"],
    [String(appNumber("actionLabel", "fontSize")), "size: 20"],
    [String(appNumber("actionArrow", "height")), "size: 40"],
  ];

  it.each(cases)(
    "given the card measures %s > then the preview writes %s",
    (value, written) => {
      expect(written.toString().split(": ")[1]).toBe(value);
      expect(cardStyleSource).toContain(written.toString());
    },
  );

  const colours: [string, string][] = [
    [appColor("couponBody", "backgroundColor"), "body.background"],
    [appColor("couponBrand", "color"), "brand.color"],
    [appColor("headlineBand", "backgroundColor"), "band.background"],
    [appColor("headlineText", "color"), "headline.color"],
    [appColor("conditionsText", "color"), "conditions.color"],
    [appColor("quantityText", "color"), "quantity.color"],
    [appColor("periodText", "color"), "period.color"],
    [appColor("perforation", "borderColor"), "perforation.color"],
    [appColor("perforationNotch", "backgroundColor"), "notch.background"],
    [appColor("actionLabel", "color"), "label.color"],
    [appColor("actionArrow", "backgroundColor"), "arrow.background"],
  ];

  it.each(colours)(
    "given the card paints %s > then the preview carries it (%s)",
    (hex) => {
      expect(cardStyleSource.toUpperCase()).toContain(hex);
    },
  );

  it("given the card's lift > then the preview copies the same shadow", () => {
    const shadow = /boxShadow:\s*"([^"]+)"/.exec(appStyle("couponBody"));
    expect(shadow).not.toBeNull();
    expect(cardStyleSource).toContain(shadow![1]);
  });

  it("given the band's tilt > then the preview tilts by the same degrees", () => {
    expect(appStyle("headlineBand")).toContain('rotate: "-2deg"');
    expect(appStyle("headlineText")).toContain('rotate: "1deg"');
    expect(cardStyleSource).toContain("rotate: -2");
    expect(cardStyleSource).toContain("rotate: 1");
  });
});
