import { describe, expect, it } from "vitest";

import { WELCOME_LOGO_SETS } from "@mobile/onboarding/v2/welcomeModel";
import {
  WELCOME_LOGO_RING,
  WELCOME_SCENE,
  WELCOME_SCENE_ART,
  containFitRect,
  welcomeMascotBox,
  welcomeSceneBubbleSquares,
  welcomeSceneSize,
} from "@mobile/onboarding/v2/onboardingV2Model";

/*
 * The v2 welcome's mascot scenes (owner mockup 2026-09-30). On the brands
 * slide the app places real partner logos in a ring around the mascot, so
 * the geometry must keep every logo on the art and off the mascot on every
 * phone width.
 */
describe("welcome scene geometry", () => {
  it.each([320, 375, 390, 430, 480])(
    "given a %ipt column > then the scene fits it and keeps its shape",
    (column) => {
      const size = welcomeSceneSize(column);
      expect(size.width).toBeLessThanOrEqual(Math.min(column, WELCOME_SCENE.maxWidth));
      expect(size.height).toBe(Math.round(size.width * WELCOME_SCENE.aspect));
    },
  );

  it("given large text > then the scene shrinks so the copy keeps its room", () => {
    expect(welcomeSceneSize(390, 1.6).width).toBeLessThan(welcomeSceneSize(390).width);
  });

  it("has a ring slot for every logo an authored market places", () => {
    for (const ids of Object.values(WELCOME_LOGO_SETS)) {
      expect(ids.length).toBeLessThanOrEqual(WELCOME_LOGO_RING.length);
    }
  });

  it.each([320, 390, 430])(
    "given a %ipt column > then every ring logo stays on the art and off the mascot",
    (column) => {
      const { width, height } = welcomeSceneSize(column);
      const tile = width * WELCOME_SCENE.logoTile;
      const mascot = welcomeMascotBox(true);
      const m = {
        left: mascot.x * width,
        right: (mascot.x + mascot.width) * width,
        top: mascot.y * height,
        bottom: (mascot.y + mascot.height) * height,
      };
      for (const slot of WELCOME_LOGO_RING) {
        const left = slot.x * width - tile / 2;
        const top = slot.y * height - tile / 2;
        const right = left + tile;
        const bottom = top + tile;
        expect(left, `slot ${JSON.stringify(slot)}`).toBeGreaterThanOrEqual(-1);
        expect(top).toBeGreaterThanOrEqual(-1);
        expect(right).toBeLessThanOrEqual(width + 1);
        expect(bottom).toBeLessThanOrEqual(height + 1);
        const overlaps =
          left < m.right && right > m.left && top < m.bottom && bottom > m.top;
        expect(overlaps, `slot ${JSON.stringify(slot)} covers the mascot`).toBe(false);
      }
    },
  );
});

/*
 * The cashback scene's art has three empty white discs above the mascot. The
 * app draws a mark in each, so the marks must follow the art wherever
 * `contentFit="contain"` puts it: letterboxed in a tall box, pillarboxed in a
 * wide one.
 */
describe("welcome scene contain fit", () => {
  const art = { width: 900, height: 596 };

  it("given a box taller than the art > then the art fills the width and is centred vertically", () => {
    const fit = containFitRect({ width: 300, height: 400 }, art);
    expect(fit.x).toBe(0);
    expect(fit.width).toBe(300);
    expect(fit.height).toBeCloseTo(198.667, 3);
    expect(fit.y).toBeCloseTo((400 - 198.667) / 2, 3);
  });

  it("given a box wider than the art > then the art fills the height and is centred horizontally", () => {
    const fit = containFitRect({ width: 600, height: 200 }, art);
    expect(fit.y).toBe(0);
    expect(fit.height).toBe(200);
    expect(fit.width).toBeCloseTo(302.013, 3);
    expect(fit.x).toBeCloseTo((600 - 302.013) / 2, 3);
  });

  it("given a box of the art's own shape > then the art fills it exactly", () => {
    expect(containFitRect({ width: 450, height: 298 }, art)).toEqual({
      x: 0,
      y: 0,
      width: 450,
      height: 298,
    });
  });

  it("given an empty box or art > then nothing is drawn rather than NaN", () => {
    const empty = { x: 0, y: 0, width: 0, height: 0 };
    expect(containFitRect({ width: 0, height: 300 }, art)).toEqual(empty);
    expect(containFitRect({ width: 300, height: 300 }, { width: 0, height: 596 })).toEqual(empty);
  });
});

describe("welcome cashback bubbles", () => {
  const cashback = WELCOME_SCENE_ART.cashback;

  it("records the art's intrinsic size and its three discs, largest first", () => {
    expect(cashback.size).toEqual({ width: 900, height: 596 });
    expect(cashback.bubbles).toHaveLength(3);
    const diameters = cashback.bubbles.map((bubble) => bubble.diameter);
    expect([...diameters].sort((a, b) => b - a)).toEqual(diameters);
    // Only the cashback art has empty bubbles to fill.
    expect(WELCOME_SCENE_ART.brands.bubbles).toEqual([]);
    expect(WELCOME_SCENE_ART.rewards.bubbles).toEqual([]);
  });

  it("given a width-limited box > then each mark is centred on its disc at 62% of its diameter", () => {
    // 300 x 400: the art is 300 x 198.67, letterboxed 100.67 from the top.
    const squares = welcomeSceneBubbleSquares({ width: 300, height: 400 }, cashback);
    const fit = containFitRect({ width: 300, height: 400 }, cashback.size);
    squares.forEach((square, index) => {
      const bubble = cashback.bubbles[index];
      expect(square.width).toBeCloseTo(bubble.diameter * 300 * 0.62, 6);
      expect(square.height).toBe(square.width);
      expect(square.x + square.width / 2).toBeCloseTo(bubble.x * 300, 6);
      expect(square.y + square.height / 2).toBeCloseTo(fit.y + bubble.y * fit.height, 6);
    });
    // Disc A (Shopee's) in image pixels: centre (111, 106), 78 across.
    expect(squares[0].x + squares[0].width / 2).toBeCloseTo(111 / 3, 6);
    expect(squares[0].y + squares[0].height / 2).toBeCloseTo(fit.y + 106 / 3, 6);
    expect(squares[0].width).toBeCloseTo((78 / 3) * 0.62, 6);
  });

  it("given a height-limited box > then the marks shift with the pillarboxed art", () => {
    const box = { width: 600, height: 200 };
    const fit = containFitRect(box, cashback.size);
    const scale = 200 / 596;
    const squares = welcomeSceneBubbleSquares(box, cashback);
    expect(squares[0].x + squares[0].width / 2).toBeCloseTo(fit.x + 111 * scale, 6);
    expect(squares[0].y + squares[0].height / 2).toBeCloseTo(106 * scale, 6);
    expect(squares[0].width).toBeCloseTo(78 * scale * 0.62, 6);
  });

  it.each([320, 390, 430])(
    "given a %ipt column > then every mark stays inside the art and off the other marks",
    (column) => {
      const { width, height } = welcomeSceneSize(column);
      const mascot = welcomeMascotBox(false);
      const box = { width: mascot.width * width, height: mascot.height * height };
      const fit = containFitRect(box, cashback.size);
      const squares = welcomeSceneBubbleSquares(box, cashback);
      expect(squares).toHaveLength(3);
      for (const square of squares) {
        expect(square.width).toBeGreaterThan(8);
        expect(square.x).toBeGreaterThanOrEqual(fit.x);
        expect(square.y).toBeGreaterThanOrEqual(fit.y);
        expect(square.x + square.width).toBeLessThanOrEqual(fit.x + fit.width);
        expect(square.y + square.height).toBeLessThanOrEqual(fit.y + fit.height);
      }
      squares.forEach((a, i) =>
        squares.slice(i + 1).forEach((b) => {
          const overlaps =
            a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
          expect(overlaps).toBe(false);
        }),
      );
    },
  );
});
