import { useId } from "react";
import { StyleSheet } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { toSvgStop } from "@mobile/components/gradientStop";

/*
 * The one way this app paints a linear gradient.
 *
 * `backgroundImage` is react-native-web-only: the browser showed the fade, the
 * shipped phone silently painted the flat fallback — the wallet hero's exact
 * defect (see wallet-hero-gradient-native.test.ts), which had been copied to
 * six more surfaces before native-gradient-parity.test.ts retired the pattern.
 * Svg renders identically on both platforms, and is already how every other
 * gradient here is drawn (AccountPageShell, quest cards, payout method card).
 *
 * Fills its parent absolutely — mount it as the FIRST child of a
 * position-relative (default) container, content after it. A rounded parent
 * needs `overflow: "hidden"` or the fill's corners poke out on native.
 */
export type GradientFillStop = readonly [offset: string, color: string];


/** CSS-angle equivalents, as unit-box gradient lines centred on the box. */
export const GRADIENT_DIRECTIONS = {
  /** `linear-gradient(90deg| to right, …)` */
  toRight: { x1: "0", y1: "0", x2: "1", y2: "0" },
  /** `linear-gradient(180deg, …)` */
  toBottom: { x1: "0", y1: "0", x2: "0", y2: "1" },
  /** `linear-gradient(135deg, …)` — top-left toward bottom-right */
  diagonal135: { x1: "0", y1: "0", x2: "1", y2: "1" },
  /** `linear-gradient(120deg, …)` — the 120° line, centred (d = (0.866, 0.5)) */
  diagonal120: { x1: "0.067", y1: "0.25", x2: "0.933", y2: "0.75" },
} as const;

export function LinearGradientFill({
  direction,
  heightScale = 1,
  size,
  stops,
}: {
  direction: keyof typeof GRADIENT_DIRECTIONS;
  /**
   * Extra height as a factor of `size.height`, top-aligned. Use when the
   * parent box can grow/shrink and a stale `"100%"` SVG would expose the
   * flat fallback colour underneath.
   */
  heightScale?: number;
  /** Numeric box from the parent's `onLayout`. Omit to fill `"100%"`. */
  size?: { readonly height: number; readonly width: number };
  stops: ReadonlyArray<GradientFillStop>;
}) {
  // Unique per mount: on web every Svg shares one document, so a repeated
  // constant id would make one instance's gradient paint all of them.
  const id = `gradientFill${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const line = GRADIENT_DIRECTIONS[direction];
  const svgWidth = size ? size.width : "100%";
  const svgHeight = size ? size.height * heightScale : "100%";
  const sizedStyle = size
    ? {
        height: size.height * heightScale,
        left: 0,
        pointerEvents: "none" as const,
        position: "absolute" as const,
        top: 0,
        width: size.width,
      }
    : null;

  return (
    <Svg
      height={svgHeight}
      style={sizedStyle ?? [StyleSheet.absoluteFill, { pointerEvents: "none" }]}
      width={svgWidth}
    >
      <Defs>
        <LinearGradient id={id} x1={line.x1} x2={line.x2} y1={line.y1} y2={line.y2}>
          {stops.map(([offset, color]) => (
            <Stop key={offset} offset={offset} {...toSvgStop(color)} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect fill={`url(#${id})`} height="100%" width="100%" />
    </Svg>
  );
}
