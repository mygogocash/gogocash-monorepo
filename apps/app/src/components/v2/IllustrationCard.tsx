import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import {
  LinearGradientFill,
  type GRADIENT_DIRECTIONS,
  type GradientFillStop,
} from "@mobile/components/GradientFill";

type IllustrationCardProps = {
  readonly width: number;
  readonly height: number;
  /** A flat colour, or gradient stops painted through LinearGradientFill. */
  readonly fill: string | ReadonlyArray<GradientFillStop>;
  /** Gradient direction; ignored for a flat fill. */
  readonly direction?: keyof typeof GRADIENT_DIRECTIONS;
  readonly radius?: number;
  /** Art and content, laid over the fill in the card's own coordinates. */
  readonly children?: ReactNode;
  readonly testID?: string;
};

/*
 * Gojek's illustration card (story intro, welcome screen): a saturated,
 * soft-cornered plate with no shadow and no border, whose art is allowed to
 * break past its edges.
 *
 * That is why there are two layers. The outer frame never clips. Only the
 * inner fill layer is rounded and clipped, so a gradient's corners stay inside
 * the radius on native while children (hero art, sparkles) can rise above the
 * top edge.
 *
 * Accessibility: the fill is decorative and hidden from assistive tech on
 * every platform. Children are NOT hidden by the card. They render in a
 * sibling overlay, outside the hidden subtree, so content that carries
 * meaning (the onboarding brand logos, with role image and a label) still
 * reaches screen readers and tests. Decorative children hide themselves:
 * ServiceArt and SparkleField already do.
 */
export function IllustrationCard({
  width,
  height,
  fill,
  direction = "toBottom",
  radius = 32,
  children,
  testID,
}: IllustrationCardProps) {
  const flat = typeof fill === "string";
  return (
    <View style={[styles.frame, { height, width }]} testID={testID}>
      <View
        accessible={false}
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[
          StyleSheet.absoluteFill,
          styles.fill,
          {
            // The flat colour doubles as the gradient's first-paint fallback.
            backgroundColor: flat ? fill : fill[0]?.[1],
            borderRadius: radius,
          },
        ]}
      >
        {flat ? null : (
          <LinearGradientFill
            direction={direction}
            size={{ height, width }}
            stops={fill}
          />
        )}
      </View>
      {children ? (
        <View style={[StyleSheet.absoluteFill, styles.overlay]}>
          {children}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { overflow: "visible" },
  fill: { overflow: "hidden" },
  overlay: { overflow: "visible", pointerEvents: "box-none" },
});
