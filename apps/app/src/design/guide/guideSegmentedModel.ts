/*
 * The guide tabs' sliding pill (owner ask, 2026-10-18: switching Leaderboard /
 * Tasks / How to earn points should feel premium). Pure rules here; the pill
 * itself lives in GuideBlocks' GuideSegmented.
 */

/** One tab's box inside the track, as its onLayout reports it. */
export type SegmentBox = { width: number; x: number };

/**
 * How the pill reaches the picked tab: it is simply placed the first time a
 * tab is measured (opening a page never slides) and under Reduce Motion;
 * after that it springs there.
 */
export function segmentThumbMotion({ placed, reducedMotion }: { placed: boolean; reducedMotion: boolean }): "place" | "spring" {
  return !placed || reducedMotion ? "place" : "spring";
}

/** The boxes with one tab's new measure, or the same object when nothing moved (no re-render loop). */
export function withSegmentBox<T extends string>(boxes: Partial<Record<T, SegmentBox>>, value: T, box: SegmentBox): Partial<Record<T, SegmentBox>> {
  const known = boxes[value];
  if (known && known.x === box.x && known.width === box.width) return boxes;
  return { ...boxes, [value]: box };
}

/**
 * Whether a mark pops into place (owner ask, 2026-10-18: "improve the dopamine").
 * Only a touch that newly picks or saves it does: `was` is what it was when the
 * touch landed, and undefined means no touch (a page opening, a heart that
 * loads saved). Never under Reduce Motion.
 */
export function guidePop({ now, reducedMotion, was }: { now: boolean; reducedMotion: boolean; was: boolean | undefined }): boolean {
  return was === false && now && !reducedMotion;
}
