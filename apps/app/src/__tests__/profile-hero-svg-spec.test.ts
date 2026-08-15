import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Owner redesign 2026-08-12, previewed and approved before build. The source of
 * truth is GoGoCash_E2E_Customer_Card_Shadow.svg: a 1460-unit-wide card. The
 * phone card is 343pt, so every length is the SVG value / 4.256 and every
 * colour is copied verbatim. This suite pins those values so a later "tidy-up"
 * cannot quietly drift the card away from the approved design.
 *
 * Two owner amendments sit on top of the SVG and are asserted here too:
 *   1. glyphs come from @mobile/theme/icons, never the SVG's hand-drawn paths;
 *   2. a paid member's pill reads only the product name.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/**
 * Hex literals inside comments explain the design; they are not the design.
 * Matching them would let a real value be deleted while the suite stayed green.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function styleBlock(source: string, name: string): string {
  const start = source.indexOf(`${name}: {`);
  if (start === -1) {
    throw new Error(`style "${name}" not found`);
  }
  const end = source.indexOf("\n    },", start);
  return source.slice(start, end === -1 ? undefined : end);
}

const hero = stripComments(readMobileFile("src/components/ProfileHeroCard.tsx"));
const pill = stripComments(readMobileFile("src/components/ProfileStatusPill.tsx"));
const contrastPalette = stripComments(readMobileFile("src/theme/profileHeroContrast.ts"));

describe("hero card surface — the SVG's card rect", () => {
  it("uses the three-stop card gradient, verbatim", () => {
    // <linearGradient id="cardBg">: #126958 0 / #07594B .52 / #034A40 1, drawn
    // top-left to bottom-right (x1 0 y1 0 -> x2 1 y2 1) = CSS 135deg.
    // Svg-painted now (native parity): same three stops, same order.
    expect(hero).toContain('["0", "#126958"]');
    expect(hero).toContain('["0.52", "#07594B"]');
    expect(hero).toContain('["1", "#034A40"]');
    expect(hero).toContain('direction="diagonal135" stops={BANNER_DARK_STOPS}');
  });

  it("carries a solid fallback for native, where the gradient string is ignored", () => {
    // Same idiom as mobileTabletHeaderGradient in screens/home/homeAssets.ts.
    // Without this the card would be transparent on iOS/Android.
    expect(hero).toContain("#07594B");
  });

  it("keeps the card's own border and drop shadow", () => {
    const banner = styleBlock(hero, "bannerDark");
    expect(banner).toContain("#4A665F"); // stroke
    expect(banner).toContain("0 4px 10px rgba(0, 0, 0, 0.42)"); // dy 18, blur 22, 42%
  });

  it("rounds the dark card to the SVG radius, leaving light on its own token", () => {
    // Light stays at radii.lg because the web banner SVG bakes in rx 24 and is
    // stretched to fill — clipping tighter exposes its flat #00CC99 base.
    expect(styleBlock(hero, "bannerDark")).toContain("borderRadius: 18"); // rx 74
    expect(styleBlock(hero, "banner")).toContain("borderRadius: radii.lg");
  });
});

describe("hero meta rows — the SVG's field rects", () => {
  it("fills rows with the field gradient and its native fallback", () => {
    // The gradient string cannot live inside StyleSheet.create (backgroundImage
    // is not in the RN ViewStyle type), so it sits in a cast const beside it —
    // the same shape as bannerGradient. The fallback colour is in the block.
    expect(hero).toContain('["0", "#2B675E"]');
    expect(hero).toContain('["1", "#1E514A"]');
    expect(styleBlock(hero, "metaRow")).toContain("#255C54"); // midpoint fallback
  });

  it("keeps the row edge, radius, height and shadow", () => {
    const row = styleBlock(hero, "metaRow");
    expect(row).toContain("#4A6B64"); // stroke
    expect(row).toContain("borderRadius: 11"); // rx 48
    expect(row).toContain("height: 52"); // 222
    expect(row).toContain("0 2px 4px rgba(0, 29, 24, 0.32)"); // dy 7, blur 8, 32%
  });

  it("draws the mint icon badge with its own gradient and edge", () => {
    expect(hero).toContain('["0", "#F3FFFB"]');
    expect(hero).toContain('["1", "#DDF8F0"]');
    const badge = styleBlock(hero, "rowIconBadge");
    expect(badge).toContain("#F3FFFB"); // fallback
    expect(badge).toContain("#CFEDE5"); // stroke
    expect(badge).toContain("height: 33"); // r 70
  });

  it("gives the copy control the SVG's solid button, at the accessible size", () => {
    const button = styleBlock(hero, "iconButton");
    expect(button).toContain("#376C63");
    expect(button).toContain("height: 28"); // 116
    // The SVG export drew rx 28 (7 at app scale); the owner's 2026-08-15
    // fully-round-buttons rule supersedes it — see button-pill-parity.test.ts.
    expect(button).toContain("borderRadius: radii.chip");
  });

  it("restores the 44pt native tap target the 28pt box gives up", () => {
    // 28 + 8 either side = 44. react-native-web ignores hitSlop, which is why
    // the painted box is already >= the 24pt WCAG 2.2 SC 2.5.8 floor.
    expect(hero).toContain("hitSlop={8}");
  });

  it("sets the label and value type from the SVG", () => {
    expect(styleBlock(hero, "rowLabel")).toContain("fontSize: 10"); // 42
    expect(styleBlock(hero, "rowValue")).toContain("fontSize: 11.7"); // 50
  });
});

describe("owner amendment 1 — the app's own icons, not the SVG's paths", () => {
  it("takes every hero glyph from the shared icon adapter", () => {
    expect(hero).toContain('from "@mobile/theme/icons"');
    expect(hero).toMatch(/import\s*{[^}]*\bCopy\b[^}]*}\s*from "@mobile\/theme\/icons"/s);
    expect(hero).toMatch(/import\s*{[^}]*\bUser\b[^}]*}\s*from "@mobile\/theme\/icons"/s);
    expect(hero).toMatch(/import\s*{[^}]*\bLink2\b[^}]*}\s*from "@mobile\/theme\/icons"/s);
  });

  it("does not hand-draw the SVG's person, chain or copy paths", () => {
    // The literal path data from the source file. If any of it appears here the
    // card has forked away from the icon set again.
    expect(hero).not.toContain("M187 590");
    expect(hero).not.toContain("rotate(-45)");
    expect(hero).not.toContain('viewBox="0 0 256 256"');
  });

  it("uses the shared icon stroke weight so the glyphs match every other screen", () => {
    expect(hero).toContain("typography.iconStrokeWidth");
  });
});

describe("owner amendment 2 — a paid member's pill reads only the product name", () => {
  it("resolves the label through the shared resolver, not inline strings", () => {
    expect(pill).toContain('from "@mobile/account/profileStatusLabel"');
    expect(pill).toContain("resolveProfileStatusLabel(tier)");
    expect(pill).not.toContain('"GoGoCash User"');
    expect(pill).not.toContain('"GoGoPass"');
  });

  it("swaps the mint dot for the GoGoPass gold when the member pays", () => {
    expect(contrastPalette).toContain("#18D49A"); // free: SVG dot
    expect(contrastPalette).toContain("#D4AF37"); // paid: the GoGoPassBadge gold
  });

  it("gates the paid treatment on the same rollout flag as the rest of GoGoPass", () => {
    expect(pill).toContain("isGoGoPassEnabled()");
    expect(pill).toContain("isGoGoPassSubscriber(tier)");
  });

  it("matches the SVG pill: fill, edge, height and label size", () => {
    const box = styleBlock(pill, "pill");
    expect(box).toContain("#075044");
    expect(box).toContain("#19C38E");
    expect(box).toContain("height: 18"); // 76
    expect(styleBlock(pill, "label")).toContain("fontSize: 9.5"); // 40
  });

  it("mounts in the hero under the name", () => {
    expect(hero).toContain('from "@mobile/components/ProfileStatusPill"');
    expect(hero).toContain("<ProfileStatusPill");
  });
});

/**
 * The SVG paints white-ish text and mint marks on saturated greens. Every pair
 * is checked rather than eyeballed, because the design was approved as a
 * picture and pictures do not fail CI.
 */
describe("contrast — the approved palette against WCAG 2.2", () => {
  function channel(value: number): number {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }

  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  function ratio(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  const AA_TEXT = 4.5;
  const AA_GRAPHIC = 3; // SC 1.4.11 non-text contrast

  it("row label and value clear AA on the row gradient's lighter stop", () => {
    expect(ratio("#FAFAFA", "#2B675E")).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("pill label clears AA on the pill fill", () => {
    expect(ratio("#FAFAFA", "#075044")).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("the free member's mint dot is a visible mark, not decoration", () => {
    expect(ratio("#18D49A", "#075044")).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("the paid member's gold star clears the graphic threshold on the pill", () => {
    expect(ratio("#D4AF37", "#075044")).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("the icon glyph is legible on the mint badge", () => {
    expect(ratio("#142C28", "#DDF8F0")).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("the copy glyph is legible on its button", () => {
    expect(ratio("#FFFFFF", "#376C63")).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("the light pill's darker gold clears the graphic threshold on white", () => {
    // #D4AF37 sits at 1.9:1 on the near-white light pill, which is why the
    // light theme uses its own gold rather than reusing the badge colour.
    expect(ratio("#7A5C00", "#FFFFFF")).toBeGreaterThanOrEqual(AA_GRAPHIC);
    expect(ratio("#D4AF37", "#FFFFFF")).toBeLessThan(AA_GRAPHIC);
  });
});
