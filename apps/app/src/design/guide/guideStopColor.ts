/**
 * A stop's colour and opacity apart. react-native-svg on iOS paints an rgba()
 * stop at full strength, so a see-through stop (the Quest glint's ends) would
 * show as a solid block; opacity goes on the stop instead, as the app's other
 * gradients do.
 */
export function splitStopColor(color: string): { opacity: number; stopColor: string } {
  const match = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i.exec(color.trim());
  if (!match) return { opacity: 1, stopColor: color };
  const [, r, g, b, alpha] = match;
  return { opacity: Math.min(1, Math.max(0, Number(alpha))), stopColor: `rgb(${r}, ${g}, ${b})` };
}
