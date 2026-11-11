/**
 * Motion proof helpers (#5709 M6). Playwright-free so the config pin can
 * unit-test the 50 ms gate and the screenshot compare.
 *
 * Chromium's long-animation-frame observer only emits a frame that has
 * already crossed about 50 ms. An empty list means none crossed that line.
 * A browser without the entry type is not a pass.
 */

export const LOAF_LIMIT_MS = 50;

/** Light only. The card asks for widths, and the two shots share one test. */
export const MOTION_PROJECTS = ["390", "1280"] as const;

export type LoafFrame = {
  duration: number;
  startTime: number;
};

/** Frames strictly over the card's limit. 50 ms itself stays inside. */
export function framesOverLimit(
  frames: readonly LoafFrame[],
  limit = LOAF_LIMIT_MS,
): LoafFrame[] {
  return frames.filter((frame) => frame.duration > limit);
}

export function maxFrameDuration(frames: readonly LoafFrame[]): number {
  return frames.reduce((max, frame) => Math.max(max, frame.duration), 0);
}

export function formatMotionReading(input: {
  width: number;
  id: string;
  preference: "no-preference" | "reduce";
  supported: boolean;
  frames: readonly LoafFrame[];
}): string {
  const max = input.supported
    ? maxFrameDuration(input.frames).toFixed(1)
    : "n/a";
  return `[motion] ${input.width} ${input.id} ${input.preference} supported=${input.supported} frames=${input.frames.length} maxMs=${max}`;
}

/** Said instead of a pass when the browser cannot record the frames. */
export function loafUnsupportedNote(id: string, width: number): string {
  return `${id} at ${width}: PerformanceObserver type "long-animation-frame" is missing from supportedEntryTypes, so frames over 50 ms were not measured. This browser needs a fallback note instead of a pass.`;
}

export type PngDiff = {
  equal: boolean;
  normalBytes: number;
  reducedBytes: number;
  differingBytes: number;
  firstOffset: number | null;
};

/** Byte compare. No pixel tolerance: a mismatch is reported, not widened. */
export function comparePngBuffers(
  normal: Uint8Array,
  reduced: Uint8Array,
): PngDiff {
  const shared = Math.min(normal.length, reduced.length);
  let differing = Math.abs(normal.length - reduced.length);
  let first: number | null = differing > 0 ? shared : null;
  for (let index = 0; index < shared; index += 1) {
    if (normal[index] !== reduced[index]) {
      differing += 1;
      if (first === null || index < first) first = index;
    }
  }
  return {
    equal: differing === 0,
    normalBytes: normal.length,
    reducedBytes: reduced.length,
    differingBytes: differing,
    firstOffset: first,
  };
}

export function formatPngDiff(
  id: string,
  width: number,
  diff: PngDiff,
): string {
  return [
    `[motion] ${width} ${id} screenshot=${diff.equal ? "equal" : "differ"}`,
    `differingBytes=${diff.differingBytes}`,
    `firstOffset=${diff.firstOffset ?? "none"}`,
    `normalBytes=${diff.normalBytes}`,
    `reducedBytes=${diff.reducedBytes}`,
  ].join(" ");
}
