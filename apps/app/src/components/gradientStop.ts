const RGBA = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

/**
 * Split a stop colour into an opaque `stopColor` and a `stopOpacity`.
 *
 * react-native-svg on Android drops the alpha of an `rgba()` stopColor, so a
 * fade meant to reach transparent painted a solid band on the phone (the v2 bar
 * glow shipped as a 26dp green block) while the browser looked right.
 * `stopOpacity` is honoured on every platform.
 */
export function toSvgStop(color: string): { stopColor: string; stopOpacity: number } {
  const match = RGBA.exec(color.trim());
  if (!match) return { stopColor: color, stopOpacity: 1 };
  const [, r, g, b, a] = match;
  const alpha = a === undefined ? 1 : Math.min(1, Math.max(0, Number(a)));
  return { stopColor: `rgb(${r}, ${g}, ${b})`, stopOpacity: alpha };
}
