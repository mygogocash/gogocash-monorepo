import { describe, expect, it } from "vitest";

import {
  REORDER_ROW_FALLBACK_HEIGHT,
  clampDragOffset,
  dropOffset,
  isHoldBroken,
  moveItem,
  moveServiceTo,
  reorderActionNames,
  reorderTargetIndex,
  restingRowShift,
  rowHeights,
} from "@mobile/screens/guide/services/servicesReorder";

/*
 * All services · Edit: press and hold a row of "Your services", drag it, drop it
 * (owner, 2026-10-18: "hold the icon and reorganize seamlessly"). The drag math is
 * pure so the screen only forwards a finger's travel.
 */
const SEVEN = [56, 56, 56, 56, 56, 56, 56];

describe("services reorder · where a dragged row drops", () => {
  it("target > given no travel > it stays where it was", () => {
    expect(reorderTargetIndex(3, 0, SEVEN)).toBe(3);
  });

  it("target > given travel short of the next row's middle > it stays", () => {
    expect(reorderTargetIndex(0, 28, SEVEN)).toBe(0);
    expect(reorderTargetIndex(3, -28, SEVEN)).toBe(3);
  });

  it("target > given travel past the next row's middle > it takes that row's slot", () => {
    expect(reorderTargetIndex(0, 29, SEVEN)).toBe(1);
    expect(reorderTargetIndex(3, -29, SEVEN)).toBe(2);
  });

  it("target > given two and a bit rows down > two slots on", () => {
    expect(reorderTargetIndex(0, 120, SEVEN)).toBe(2);
  });

  it("target > given travel past either end > the first or last slot, never outside", () => {
    expect(reorderTargetIndex(2, 10_000, SEVEN)).toBe(6);
    expect(reorderTargetIndex(4, -10_000, SEVEN)).toBe(0);
  });

  it("target > given a taller row on the way (a name on two lines) > its own middle counts", () => {
    const heights = [56, 80, 56];
    expect(reorderTargetIndex(0, 40, heights)).toBe(0);
    expect(reorderTargetIndex(0, 41, heights)).toBe(1);
    expect(reorderTargetIndex(2, -41, heights)).toBe(1);
  });
});

describe("services reorder · the dragged row stays on the card", () => {
  it("clamp > given travel inside the card > unchanged", () => {
    expect(clampDragOffset(2, 40, SEVEN)).toBe(40);
    expect(clampDragOffset(2, -40, SEVEN)).toBe(-40);
  });

  it("clamp > given travel past the top or the bottom > held at the edge", () => {
    expect(clampDragOffset(2, -500, SEVEN)).toBe(-112);
    expect(clampDragOffset(2, 500, SEVEN)).toBe(4 * 56);
    expect(clampDragOffset(0, -5, SEVEN)).toBe(0);
    expect(clampDragOffset(6, 5, SEVEN)).toBe(0);
  });
});

describe("services reorder · the other rows make room", () => {
  it("shift > given a row dragged down two slots > the two it passed move up by its height", () => {
    expect([0, 1, 2, 3].map((index) => restingRowShift(index, 0, 2, 56))).toEqual([0, -56, -56, 0]);
  });

  it("shift > given a row dragged up > the rows it passed move down by its height", () => {
    expect([0, 1, 2, 3, 4].map((index) => restingRowShift(index, 3, 1, 60))).toEqual([0, 60, 60, 0, 0]);
  });

  it("shift > given the row back where it started > nothing moves", () => {
    expect([0, 1, 2].map((index) => restingRowShift(index, 1, 1, 56))).toEqual([0, 0, 0]);
  });

  it("drop > given the slot it lands in > the distance from its own slot to there", () => {
    expect(dropOffset(0, 2, [56, 60, 70])).toBe(130);
    expect(dropOffset(2, 0, [56, 60, 70])).toBe(-116);
    expect(dropOffset(1, 1, [56, 60, 70])).toBe(0);
  });
});

describe("services reorder · rows not measured yet", () => {
  it("heights > given a row with no height yet (or 0, as before layout) > the drawn row height", () => {
    expect(rowHeights([undefined, 0, 72])).toEqual([REORDER_ROW_FALLBACK_HEIGHT, REORDER_ROW_FALLBACK_HEIGHT, 72]);
    expect(REORDER_ROW_FALLBACK_HEIGHT).toBe(56);
  });
});

describe("services reorder · a hold, not a scroll", () => {
  it("hold > given a finger that stays within 10dp > still a hold", () => {
    expect(isHoldBroken(6, 8)).toBe(false);
  });

  it("hold > given a finger that moves further before the row lifts > a scroll, so no lift", () => {
    expect(isHoldBroken(0, 11)).toBe(true);
    expect(isHoldBroken(-9, -9)).toBe(true);
  });
});

describe("services reorder · the new order", () => {
  it("move > given an item moved down > the ones between close up", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
  });

  it("move > given an item moved up > the ones between step down", () => {
    expect(moveItem(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
  });

  it("move > given the list > never changed in place", () => {
    const list = ["a", "b", "c"] as const;
    moveItem(list, 0, 2);
    expect(list).toEqual(["a", "b", "c"]);
  });

  it("services > given a pinned id and a new slot > Home's order with it there", () => {
    expect(moveServiceTo(["shop", "travel", "deals", "quest"], "deals", 0)).toEqual(["deals", "shop", "travel", "quest"]);
  });

  it("services > given the same slot, an unknown id or a slot off the list > nothing to save", () => {
    expect(moveServiceTo(["shop", "travel"], "travel", 1)).toBeNull();
    expect(moveServiceTo(["shop", "travel"], "quest", 0)).toBeNull();
    expect(moveServiceTo(["shop", "travel"], "shop", 2)).toBeNull();
    expect(moveServiceTo(["shop", "travel"], "shop", -1)).toBeNull();
  });
});

describe("services reorder · moving without a drag (screen readers)", () => {
  it("actions > given the first, a middle and the last row > only the moves that exist", () => {
    expect(reorderActionNames(0, 7)).toEqual(["moveDown"]);
    expect(reorderActionNames(3, 7)).toEqual(["moveUp", "moveDown"]);
    expect(reorderActionNames(6, 7)).toEqual(["moveUp"]);
  });

  it("actions > given a single row > nothing to move", () => {
    expect(reorderActionNames(0, 1)).toEqual([]);
  });
});
