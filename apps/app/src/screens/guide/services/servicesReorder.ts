/*
 * Press-and-hold reordering of "Your services" on All services (owner, 2026-10-18:
 * "hold the icon and reorganize seamlessly"). Pure math only: the view forwards a
 * finger's vertical travel and the measured row heights, and this decides where
 * the row would drop, how far the others slide, and the order that is saved.
 */

/** How long a finger rests on a row before the row lifts (ms). */
export const REORDER_HOLD_MS = 300;
/** Movement before the lift that makes the touch a scroll instead of a hold (dp). */
export const REORDER_HOLD_SLOP = 10;
/** The edit row's drawn height (its 56 minimum), used for a row not measured yet. */
export const REORDER_ROW_FALLBACK_HEIGHT = 56;
/** A lifted row grows this much; with Reduce Motion it does not. */
export const REORDER_LIFT_SCALE = 1.02;

export type ReorderActionName = "moveUp" | "moveDown";

/** Measured row heights; a row not laid out yet (or laid out at 0) reads as the drawn height. */
export function rowHeights(measured: readonly (number | undefined)[]): number[] {
  return measured.map((height) => (height !== undefined && height > 0 ? height : REORDER_ROW_FALLBACK_HEIGHT));
}

/** True once a finger has moved too far for a hold: the touch is a scroll, so the row never lifts. */
export function isHoldBroken(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > REORDER_HOLD_SLOP;
}

function sum(heights: readonly number[], start: number, end: number): number {
  let total = 0;
  for (let index = start; index < end; index += 1) total += heights[index];
  return total;
}

/** The dragged row's travel, held so it never leaves the card. */
export function clampDragOffset(from: number, offsetY: number, heights: readonly number[]): number {
  const up = sum(heights, 0, from);
  const down = sum(heights, from + 1, heights.length);
  const clamped = Math.min(down, Math.max(-up, offsetY));
  // The first row held at the top reads 0, not -0.
  return clamped === 0 ? 0 : clamped;
}

/**
 * The slot the dragged row would drop into: it takes a neighbour's slot once it
 * has travelled past that neighbour's middle, so a taller row (a name on two
 * lines) needs a longer reach.
 */
export function reorderTargetIndex(from: number, offsetY: number, heights: readonly number[]): number {
  let to = from;
  let travelled = 0;
  if (offsetY > 0) {
    for (let index = from + 1; index < heights.length; index += 1) {
      if (offsetY <= travelled + heights[index] / 2) break;
      to = index;
      travelled += heights[index];
    }
  } else if (offsetY < 0) {
    for (let index = from - 1; index >= 0; index -= 1) {
      if (-offsetY <= travelled + heights[index] / 2) break;
      to = index;
      travelled += heights[index];
    }
  }
  return to;
}

/** How far a resting row slides to make room while another moves from `from` to `to`. */
export function restingRowShift(index: number, from: number, to: number, draggedHeight: number): number {
  if (from < to && index > from && index <= to) return -draggedHeight;
  if (to < from && index >= to && index < from) return draggedHeight;
  return 0;
}

/** From the dragged row's own slot to the slot it drops into: where it settles. */
export function dropOffset(from: number, to: number, heights: readonly number[]): number {
  if (to > from) return sum(heights, from + 1, to + 1);
  if (to < from) return -sum(heights, to, from);
  return 0;
}

/** A copy of `items` with the one at `from` moved to `to`. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Home's order with `id` moved to slot `to`, or null when nothing would change. */
export function moveServiceTo(ids: readonly string[], id: string, to: number): readonly string[] | null {
  const from = ids.indexOf(id);
  if (from < 0 || to < 0 || to >= ids.length || to === from) return null;
  return moveItem(ids, from, to);
}

/** The screen-reader moves a row offers: none past either end. */
export function reorderActionNames(index: number, count: number): ReorderActionName[] {
  const names: ReorderActionName[] = [];
  if (index > 0) names.push("moveUp");
  if (index < count - 1) names.push("moveDown");
  return names;
}
