import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Owner call 2026-08-12: the light profile hero's background is banded and hard
 * -edged, and should be "as smooth as the svg file" — Desktop/svg.svg.
 *
 * Two reasons the old banner looked rough, both fixed by taking the artwork
 * from that file:
 *   1. it drew three large white "swoosh" circles clipped to the right edge, so
 *      the card carried three visible arcs;
 *   2. it was authored 696x173 (4.02:1) and stretched to a card that is roughly
 *      398x230 (1.73:1), so the radial sheen was squashed to over twice its
 *      intended height. The new artwork is authored 336x183 (1.84:1) — near the
 *      real card — so the same stretch barely distorts it.
 *
 * Only the background layers are taken from the file. Its content (bank glyph,
 * name, masked card number, the pink "Default" chip) belongs to a different
 * card and is not imported.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const hero = fs.readFileSync(
  path.resolve(testDir, "../components/ProfileHeroCard.tsx"),
  "utf8",
);

const banner = (() => {
  const match = hero.match(/const PROFILE_BANNER_SVG =\s*`([\s\S]*?)`;/);
  if (!match) {
    throw new Error("PROFILE_BANNER_SVG not found");
  }
  return match[1];
})();

describe("light profile hero banner — the gradients from svg.svg", () => {
  it("carries the radial sheen verbatim, transform and stops", () => {
    expect(banner).toContain(
      'gradientTransform="matrix(-358.675 174.318 -357.37 -177.911 335.432 33.2225)"',
    );
    expect(banner).toContain('<stop stop-color="#83F2D6"/>');
    expect(banner).toContain('<stop offset="0.470937" stop-color="white"/>');
  });

  it("carries the blue wash verbatim, endpoints and fade-out", () => {
    expect(banner).toContain('x1="-8.68882" y1="4" x2="120.143" y2="173.897"');
    expect(banner).toContain('<stop stop-color="#0064D6"/>');
    expect(banner).toContain('<stop offset="1" stop-color="#83F2D6" stop-opacity="0"/>');
  });

  it("keeps the file's own green base under the gradients", () => {
    expect(banner).toContain("#00A148");
    // The old base. If it comes back the artwork has been re-mixed.
    expect(banner).not.toContain("#00CC99");
  });
});

describe("light profile hero banner — what made it look rough is gone", () => {
  it("drops the three clipped swoosh circles", () => {
    // Their path data, and the clip that cut them into arcs at the right edge.
    expect(banner).not.toContain("M603 339.5");
    expect(banner).not.toContain("M655 364.5");
    expect(banner).not.toContain("M706 406.5");
    expect(banner).not.toContain("clip1_profile_banner");
  });

  it("is authored at the card's own proportions, not the old 4:1 strip", () => {
    // 336x183 is the drawing box of svg.svg's card rect (4,4 -> 340,187); the
    // gradients are defined in that user space, so the viewBox keeps the origin.
    expect(banner).toContain('viewBox="4 4 336 183"');
    expect(banner).not.toContain('viewBox="0 0 696 173"');
  });

  it("is full-bleed, so only the container rounds the corners", () => {
    // The old artwork baked rx="24" and was stretched, so its corner ellipse
    // never matched the container's clip and leaked the flat base colour.
    expect(banner).not.toContain('rx="24"');
    expect(banner).not.toContain("clipPath");
  });
});

describe("light profile hero banner — how it is applied", () => {
  it("still stretches to fill, on web only", () => {
    expect(banner).toContain('preserveAspectRatio="none"');
    expect(hero).toContain('backgroundSize: "100% 100%"');
    expect(hero).toContain("colors.isDark ? [styles.bannerDark, bannerDarkGradient] : bannerGradient");
  });

  it("gives native the artwork's own base as the flat fallback", () => {
    // Native ignores backgroundImage, so the solid colour beneath it is what
    // iOS/Android actually paint. #00CC99 was the OLD artwork's base.
    expect(hero).toContain('pickThemed(colors, "#00A148", "#07594B")');
  });

  it("leaves the dark card untouched", () => {
    expect(hero).toContain(
      "linear-gradient(135deg, #126958 0%, #07594B 52%, #034A40 100%)",
    );
    expect(hero).toContain('borderColor: "#4A665F"');
  });
});
