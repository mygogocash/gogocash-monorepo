import { describe, expect, it } from "vitest";

import { mobileShellLayout } from "@mobile/design/webDesignParity";
import {
  APP_OPEN_POPUP_CLOSE_INSET,
  APP_OPEN_POPUP_MAX_WIDTH_DESKTOP,
  APP_OPEN_POPUP_MAX_WIDTH_MOBILE,
  appOpenPopupCardFrame,
  appOpenPopupCloseControl,
  appOpenPopupImageRatio,
  appOpenPopupTapFollowsResize,
} from "@mobile/features/appOpenPopup/appOpenPopupLayout";
import { motion } from "@mobile/theme/motion";

/** What the close control needs from the top of a phone card to be drawn whole. */
const CLOSE_FOOTPRINT =
  APP_OPEN_POPUP_CLOSE_INSET + appOpenPopupCloseControl(390).size;

/** iPhone 14 class. Slot: 390 - 2*24 = 342 wide, 844 - 2*32 = 780 tall. */
const PHONE = { viewportHeight: 844, viewportWidth: 390 };
/** Laptop. Slot: min(1392, 880) = 880 wide, 900 - 2*(80 + 24) = 692 tall. */
const DESKTOP = { viewportHeight: 900, viewportWidth: 1440 };

describe("appOpenPopupImageRatio", () => {
  it("given a load event with real pixels > then it returns width over height", () => {
    expect(
      appOpenPopupImageRatio({ source: { height: 1350, width: 1080 } }),
    ).toBeCloseTo(0.8, 5);
  });

  it("given a zero height > then it returns null rather than Infinity", () => {
    expect(
      appOpenPopupImageRatio({ source: { height: 0, width: 1080 } }),
    ).toBeNull();
  });

  it("given a zero width > then it returns null rather than 0", () => {
    expect(
      appOpenPopupImageRatio({ source: { height: 1350, width: 0 } }),
    ).toBeNull();
  });

  it("given a missing or malformed payload > then it returns null", () => {
    expect(appOpenPopupImageRatio(null)).toBeNull();
    expect(appOpenPopupImageRatio(undefined)).toBeNull();
    expect(appOpenPopupImageRatio({})).toBeNull();
    expect(appOpenPopupImageRatio({ source: null })).toBeNull();
    expect(
      appOpenPopupImageRatio({
        source: { height: "1350", width: "1080" },
      } as never),
    ).toBeNull();
  });
});

describe("appOpenPopupCardFrame > before the artwork has been measured", () => {
  it("given a phone > then it keeps today's 3:4 shape at the full slot width", () => {
    expect(appOpenPopupCardFrame({ imageRatio: null, ...PHONE })).toEqual({
      height: 456,
      width: 342,
    });
  });

  it("given a desktop viewport > then it keeps today's 16:9 shape at the 880 cap", () => {
    expect(appOpenPopupCardFrame({ imageRatio: null, ...DESKTOP })).toEqual({
      height: 495,
      width: 880,
    });
  });

  it("given a ratio that is zero, negative or non-finite > then it falls back the same way", () => {
    for (const imageRatio of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(appOpenPopupCardFrame({ imageRatio, ...PHONE })).toEqual({
        height: 456,
        width: 342,
      });
    }
  });
});

describe("appOpenPopupCardFrame > once the artwork has been measured", () => {
  // The owner's rule: on mobile the width does not move, the height follows.
  it("given a 4:5 portrait on a phone > then the width is unchanged and the height follows", () => {
    expect(
      appOpenPopupCardFrame({ imageRatio: 1080 / 1350, ...PHONE }),
    ).toEqual({
      height: 428,
      width: 342,
    });
  });

  it("given a square on a phone > then the width is unchanged and the height matches it", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 1, ...PHONE })).toEqual({
      height: 342,
      width: 342,
    });
  });

  it("given a wide 16:9 on a phone > then the width is unchanged and the box is short", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 16 / 9, ...PHONE })).toEqual({
      height: 192,
      width: 342,
    });
  });

  it("given a 9:16 story shape on a phone > then the width is still unchanged", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 9 / 16, ...PHONE })).toEqual({
      height: 608,
      width: 342,
    });
  });

  it("given artwork exactly as tall as the slot > then nothing is narrowed", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 342 / 780, ...PHONE })).toEqual({
      height: 780,
      width: 342,
    });
  });

  // Safety net: past this point the popup would run off screen and take the
  // close control with it, so the width gives way instead.
  it("given artwork taller than the screen > then it is narrowed to fit rather than overflowing", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 1 / 3, ...PHONE })).toEqual({
      height: 780,
      width: 260,
    });
  });

  // The owner's rule is the artwork touching all four sides, so the floor has
  // to stay out of the way of every shape anyone would really upload. With the
  // 22pt mobile control a 728x90 leaderboard sits flush.
  it("given a 728x90 leaderboard > then it still sits flush with no band", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 728 / 90, ...PHONE })).toEqual({
      height: 42,
      width: 342,
    });
  });

  it("given artwork just wide enough to clear the floor > then nothing is padded", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 9, ...PHONE })).toEqual({
      height: 38,
      width: 342,
    });
  });

  // Past about 10:1 the card would be shorter than the close button, which
  // `overflow: "hidden"` would clip in half.
  it("given artwork past the floor > then the card still holds its close control", () => {
    expect(appOpenPopupCardFrame({ imageRatio: 12, ...PHONE }).height).toBe(
      CLOSE_FOOTPRINT,
    );
    expect(appOpenPopupCardFrame({ imageRatio: 40, ...PHONE }).height).toBe(
      CLOSE_FOOTPRINT,
    );
  });

  it("given any artwork shape > then the frame fits the slot and keeps the close control", () => {
    for (const imageRatio of [0.2, 0.5, 0.75, 1, 1.5, 2, 4, 8, 16, 40]) {
      const frame = appOpenPopupCardFrame({ imageRatio, ...PHONE });
      expect(frame.width).toBeLessThanOrEqual(342);
      expect(frame.height).toBeLessThanOrEqual(780);
      expect(frame.width).toBeGreaterThan(0);
      expect(frame.height).toBeGreaterThanOrEqual(CLOSE_FOOTPRINT);
    }
  });
});

describe("appOpenPopupCardFrame > slot rules", () => {
  it("given a narrow phone > then the width is the viewport less one gutter each side", () => {
    expect(
      appOpenPopupCardFrame({
        imageRatio: 1,
        viewportHeight: 640,
        viewportWidth: 360,
      }).width,
    ).toBe(312);
  });

  it("given a wide tablet still below the desktop breakpoint > then the mobile cap applies", () => {
    expect(
      appOpenPopupCardFrame({
        imageRatio: 1,
        viewportHeight: 800,
        viewportWidth: 1000,
      }).width,
    ).toBe(APP_OPEN_POPUP_MAX_WIDTH_MOBILE);
  });

  it("given a very wide desktop > then the width stops at the desktop cap", () => {
    expect(
      appOpenPopupCardFrame({
        imageRatio: 1,
        viewportHeight: 1200,
        viewportWidth: 2560,
      }).width,
    ).toBe(APP_OPEN_POPUP_MAX_WIDTH_DESKTOP);
  });

  // The desktop header paints above the popup, so a tall card must never reach
  // it — otherwise a wait-for-close popup loses its only close control.
  it("given portrait artwork on desktop > then the card clears the header band at both ends", () => {
    const frame = appOpenPopupCardFrame({ imageRatio: 0.8, ...DESKTOP });
    expect(frame).toEqual({ height: 692, width: 554 });
    const cardTop = (DESKTOP.viewportHeight - frame.height) / 2;
    expect(cardTop).toBeGreaterThanOrEqual(
      mobileShellLayout.desktopHeaderHeight,
    );
  });

  // The close-control floor must never beat the slot itself, or the card would
  // grow past a viewport too short to hold it.
  it("given a viewport shorter than the close control > then the card still fits it", () => {
    const frame = appOpenPopupCardFrame({
      imageRatio: 10,
      viewportHeight: 100,
      viewportWidth: 390,
    });
    expect(frame.height).toBeLessThanOrEqual(100 - 32 * 2);
  });

  it("given a viewport that has not been measured yet > then both sides are non-negative", () => {
    const frame = appOpenPopupCardFrame({
      imageRatio: 0.8,
      viewportHeight: 0,
      viewportWidth: 0,
    });
    expect(frame.width).toBeGreaterThanOrEqual(0);
    expect(frame.height).toBeGreaterThanOrEqual(0);
  });
});

describe("appOpenPopupTapFollowsResize", () => {
  const RESIZED_AT = 1_000_000;

  // The card is centred, so when the artwork's true shape lands the close
  // control moves — and for tall artwork the promo link takes over where it
  // used to be. A reach already in flight must not navigate the member out.
  it("given a tap in the same instant as the resize > then it is ignored", () => {
    expect(appOpenPopupTapFollowsResize(RESIZED_AT, RESIZED_AT)).toBe(true);
  });

  it("given a tap just inside the window > then it is ignored", () => {
    expect(
      appOpenPopupTapFollowsResize(
        RESIZED_AT + motion.duration.base - 1,
        RESIZED_AT,
      ),
    ).toBe(true);
  });

  it("given a tap once the window has passed > then it counts", () => {
    expect(
      appOpenPopupTapFollowsResize(
        RESIZED_AT + motion.duration.base,
        RESIZED_AT,
      ),
    ).toBe(false);
    expect(appOpenPopupTapFollowsResize(RESIZED_AT + 5_000, RESIZED_AT)).toBe(
      false,
    );
  });

  it("given a card that has never resized > then every tap counts", () => {
    expect(appOpenPopupTapFollowsResize(RESIZED_AT, 0)).toBe(false);
  });
});

describe("appOpenPopupCloseControl", () => {
  // Owner, 9 Sep 2026: 14x14 glyph, button hugging it with a 4pt gap.
  it("given a phone > then the glyph is 14x14 in a 22pt button", () => {
    const control = appOpenPopupCloseControl(PHONE.viewportWidth);
    expect(control.glyph).toBe(14);
    expect(control.lineHeight).toBe(14);
    expect(control.size).toBe(14 + 4 * 2);
    expect(control.inset).toBe(APP_OPEN_POPUP_CLOSE_INSET);
  });

  // 44pt is locked, so what the button gives up in ink it takes back in reach.
  it("given the smaller phone button > then it still touches 44pt", () => {
    const control = appOpenPopupCloseControl(PHONE.viewportWidth);
    expect(control.size + control.hitSlop * 2).toBeGreaterThanOrEqual(44);
  });

  it("given a desktop viewport > then the control is unchanged", () => {
    const control = appOpenPopupCloseControl(DESKTOP.viewportWidth);
    expect(control.glyph).toBe(18);
    expect(control.lineHeight).toBe(20);
    expect(control.size).toBe(44);
    expect(control.hitSlop).toBe(10);
  });

  it("given the desktop breakpoint exactly > then it is the desktop control", () => {
    expect(appOpenPopupCloseControl(1024).size).toBe(44);
    expect(appOpenPopupCloseControl(1023).size).toBe(22);
  });
});
