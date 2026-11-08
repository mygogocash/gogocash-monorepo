/**
 * What a Tailwind grid's class list draws at a given container width, so a
 * test can pin the columns a page shows instead of the class text (#5707
 * review round 1, M1). happy-dom does no layout, so this reads the classes the
 * way the browser resolves them:
 *
 * - `grid-cols-<n>` and `grid-cols-[<template>]`, with or without a container
 *   query prefix `@min-[<w>px]:` (the widest one that fits the room wins);
 * - a template of `repeat(<n>, ...)`, or `repeat(auto-fit|auto-fill,
 *   minmax(<min>, 1fr))` with `<min>` as `<n>px` or `min(<n>px,100%)`;
 * - the column gap from `gap-<n>`, `gap-x-<n>` (4px a step) or `gap-[<n>px]`.
 *
 * Anything else (a viewport prefix such as `md:`, another template) throws, so
 * a grid this cannot read fails its test instead of passing by accident.
 */

const SPACING_PX = 4;

type Columns = {
  /** Tracks the template makes at this width. */
  tracks: number;
  /** The track's minimum, as written: `max-content`, `200px`, `0`. */
  floor: string;
  /** Whether empty tracks collapse (auto-fit). */
  autoFit: boolean;
};

function gapPx(classes: readonly string[]): number {
  let gap = 0;
  for (const name of classes) {
    const step = /^gap(?:-x)?-(\d+(?:\.\d+)?)$/.exec(name);
    if (step) gap = Number(step[1]) * SPACING_PX;
    const px = /^gap(?:-x)?-\[(\d+)px\]$/.exec(name);
    if (px) gap = Number(px[1]);
  }
  return gap;
}

function pxOf(min: string): number {
  const plain = /^(\d+)px$/.exec(min);
  if (plain) return Number(plain[1]);
  const clamped = /^min\((\d+)px,100%\)$/.exec(min);
  if (clamped) return Number(clamped[1]);
  throw new Error(`gridColumns: cannot read the track minimum "${min}"`);
}

function readTemplate(value: string, room: number, gap: number): Columns {
  if (/^\d+$/.test(value)) {
    return { tracks: Number(value), floor: "0", autoFit: false };
  }
  const template = /^\[(.*)\]$/.exec(value)?.[1];
  if (!template) {
    throw new Error(`gridColumns: cannot read grid-cols-${value}`);
  }
  const fixed = /^repeat\((\d+),minmax\(([^,]+),1fr\)\)$/.exec(template);
  if (fixed) {
    return { tracks: Number(fixed[1]), floor: fixed[2], autoFit: false };
  }
  const auto = /^repeat\(auto-(fit|fill),minmax\((.+),1fr\)\)$/.exec(template);
  if (auto) {
    const min = pxOf(auto[2]);
    const tracks = Math.max(1, Math.floor((room + gap) / (min + gap)));
    return { tracks, floor: auto[2], autoFit: auto[1] === "fit" };
  }
  throw new Error(`gridColumns: cannot read the template "${template}"`);
}

/** The columns the grid makes in a container `room` px wide. */
export function gridColumnsAt(className: string, room: number): Columns {
  const classes = className.split(/\s+/).filter(Boolean);
  const gap = gapPx(classes);
  let best: { at: number; value: string } | null = null;
  for (const name of classes) {
    const match = /^(?:@min-\[(\d+)px\]:)?grid-cols-(.+)$/.exec(name);
    if (!match) {
      if (/:grid-cols-/.test(name)) {
        throw new Error(`gridColumns: cannot read the prefix of "${name}"`);
      }
      continue;
    }
    const at = match[1] ? Number(match[1]) : 0;
    if (at <= room && (!best || at >= best.at)) {
      best = { at, value: match[2] };
    }
  }
  if (!best) throw new Error("gridColumns: no grid-cols class");
  return readTemplate(best.value, room, gap);
}

/**
 * How many of `count` items sit on each row, top to bottom. Auto-fit drops
 * its empty tracks, so a short set stretches across one row.
 */
export function gridRowsAt(
  className: string,
  room: number,
  count: number,
): number[] {
  const { tracks } = gridColumnsAt(className, room);
  const rows: number[] = [];
  for (let left = count; left > 0; left -= tracks) {
    rows.push(Math.min(tracks, left));
  }
  return rows;
}

/** One item's width in px when every track takes an equal share. */
export function gridItemWidthAt(
  className: string,
  room: number,
  count: number,
): number {
  const { tracks, autoFit } = gridColumnsAt(className, room);
  const used = autoFit ? Math.min(tracks, count) : tracks;
  const gap = gapPx(className.split(/\s+/));
  return (room - gap * (used - 1)) / used;
}
