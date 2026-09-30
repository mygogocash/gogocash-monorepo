import { describe, expect, it } from "vitest";

import { WELCOME_LOGO_SETS } from "@mobile/onboarding/v2/welcomeModel";
import {
  WELCOME_LOGO_RING,
  WELCOME_SCENE,
  welcomeMascotBox,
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
