/**
 * Working customer type scale (#2747). Remap is by the size that is already
 * on the declaration, not by style name — names in this app do not match sizes.
 *
 * Apple text styles: Footnote 13, Subhead 15, Body 17, Title 3 20, Title 2 22,
 * Title 1 28, Large Title 34. Hero numerals stay put.
 */

const SIZE_TO_RUNG = new Map<number, number>([
  [9, 13],
  [9.5, 13],
  [10, 13],
  [11, 13],
  [11.5, 13],
  [11.7, 13],
  [12, 13],
  [12.5, 13],
  [13, 15],
  [13.5, 15],
  [14, 15],
  [14.5, 15],
  [15, 17],
  [16, 17],
  [17, 20],
  [17.5, 20],
  [18, 20],
  [19, 20],
  [20, 22],
  [21, 22],
  [22, 22],
  [24, 28],
  [25, 28],
  [26, 28],
  [26.4, 28],
  [28, 28],
  [29, 28],
  [30, 28],
  [32, 34],
  [34, 34],
]);

const LINE_FOR_RUNG: Record<number, number> = {
  13: 18,
  15: 20,
  17: 22,
  20: 25,
  22: 28,
  28: 34,
  34: 41,
};

/** Sizes that may appear as `fontSize:` literals after the sweep. */
export const ALLOWED_FONT_SIZES = new Set([
  13, 15, 17, 20, 22, 28, 34, 40, 42, 44, 56, 72, 180,
]);

export function remapFontSize(size: number): number {
  return SIZE_TO_RUNG.get(size) ?? size;
}

export function remapLineHeight(
  _oldSize: number,
  oldLine: number | undefined,
  newSize: number,
): number | undefined {
  if (oldLine == null) return undefined;
  if (oldLine >= newSize) return oldLine;
  return LINE_FOR_RUNG[newSize] ?? Math.ceil(newSize * 1.2);
}
