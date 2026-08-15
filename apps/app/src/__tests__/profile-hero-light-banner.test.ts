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

/*
 * The artwork moved from a CSS backgroundImage data-URI (web-only; native
 * painted the flat base) to a react-native-svg component — same drawing, both
 * platforms (native-gradient-parity.test.ts). Attribute spellings follow
 * react-native-svg (stopColor), values unchanged.
 */
const banner = (() => {
  const match = hero.match(
    /function ProfileBannerLightArtwork\(\) \{[\s\S]*?\n\}/,
  );
  if (!match) {
    throw new Error("ProfileBannerLightArtwork not found");
  }
  return match[0];
})();

describe("light profile hero banner — the gradients from svg.svg", () => {
  it("carries the radial sheen verbatim, transform and stops", () => {
    expect(banner).toContain(
      'gradientTransform="matrix(-358.675 174.318 -357.37 -177.911 335.432 33.2225)"',
    );
    expect(banner).toContain('<Stop stopColor="#83F2D6" />');
    expect(banner).toContain('<Stop offset="0.470937" stopColor="white" />');
  });

  it("carries the blue wash verbatim, endpoints and fade-out", () => {
    for (const endpoint of ['x1="-8.68882"', 'y1="4"', 'x2="120.143"', 'y2="173.897"']) {
      expect(banner).toContain(endpoint);
    }
    expect(banner).toContain('<Stop stopColor="#0064D6" />');
    expect(banner).toContain('<Stop offset="1" stopColor="#83F2D6" stopOpacity="0" />');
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
  it("still stretches to fill, on BOTH platforms now", () => {
    expect(banner).toContain('preserveAspectRatio="none"');
    // Themed split: dark paints its card fade, light mounts this artwork.
    expect(hero).toContain("<ProfileBannerLightArtwork />");
    expect(hero).toContain(
      'direction="diagonal135" stops={BANNER_DARK_STOPS}',
    );
  });

  it("keeps the artwork's own base as the flat colour beneath the paint", () => {
    // Covers any first-frame svg latency; #00CC99 was the OLD artwork's base.
    expect(hero).toContain('pickThemed(colors, "#00A148", "#07594B")');
  });

  it("leaves the dark card untouched", () => {
    expect(hero).toContain('["0", "#126958"]');
    expect(hero).toContain('["0.52", "#07594B"]');
    expect(hero).toContain('["1", "#034A40"]');
    expect(hero).toContain('borderColor: "#4A665F"');
  });
});
