import type { GuideStop } from "./guideTokens";

type Rgb = readonly [number, number, number];

function parseHex(color: string): Rgb {
  const n = parseInt(color.replace("#", "").slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The gradient's colour at `t` (0–1 along its line), mixed between the two stops around it. */
function colorAt(stops: readonly GuideStop[], t: number): Rgb {
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (t <= first[0]) return parseHex(first[1]);
  if (t >= last[0]) return parseHex(last[1]);
  const index = stops.findIndex(([offset]) => offset >= t);
  const [fromOffset, fromColor] = stops[index - 1];
  const [toOffset, toColor] = stops[index];
  const f = toOffset === fromOffset ? 0 : (t - fromOffset) / (toOffset - fromOffset);
  const a = parseHex(fromColor);
  const b = parseHex(toColor);
  return [0, 1, 2].map((channel) => a[channel] + (b[channel] - a[channel]) * f) as unknown as Rgb;
}

const css = ([r, g, b]: Rgb) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;

/**
 * The colours along the TOP edge of a box painted with a guide gradient (CSS
 * angle, as GuideGradientFill draws it), as left → right stops. A fill laid
 * above the box with these stops at 90° continues its top edge seamlessly —
 * Quest uses it so a pull past the top shows more band, not a white gap.
 * Hex stops only (every guide gradient is).
 */
export function guideGradientTopEdge(stops: readonly GuideStop[], angleDeg: number, width: number, height: number): GuideStop[] {
  const a = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const length = Math.abs(width * dx) + Math.abs(height * dy);
  if (stops.length === 0) return [];
  if (!(length > 0)) {
    const only = css(colorAt(stops, 0));
    return [
      [0, only],
      [1, only],
    ];
  }
  // Where a point sits along the gradient line (0 at its start, 1 at its end).
  const along = (x: number, y: number) => 0.5 + ((x - width / 2) * dx + (y - height / 2) * dy) / length;
  const left = along(0, 0);
  const right = along(width, 0);
  const low = Math.min(left, right);
  const high = Math.max(left, right);
  const between: GuideStop[] = stops
    .filter(([offset]) => offset > low && offset < high)
    .map(([offset, color]): GuideStop => [Math.round(((offset - left) / (right - left)) * 1000) / 1000, color])
    .sort((p, q) => p[0] - q[0]);
  return [[0, css(colorAt(stops, left))], ...between, [1, css(colorAt(stops, right))]];
}
