import { Animated } from "react-native";

export function createHeroDotOffset(
  scrollX: Animated.Value,
  pageWidth: number,
  count: number,
) {
  if (count <= 1 || pageWidth <= 0) return new Animated.Value(0);
  // Same loop coordinates as the cloned first/last slides, expressed as a
  // native graph. No JS scroll listener or per-frame setNativeProps work.
  return Animated.modulo(
    Animated.subtract(scrollX, pageWidth),
    count * pageWidth,
  );
}
