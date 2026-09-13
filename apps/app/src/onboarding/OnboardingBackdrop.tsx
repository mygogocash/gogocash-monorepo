import { memo } from "react";
import Svg, { Circle, G, Path } from "react-native-svg";

/**
 * The brand furniture behind every card: yellow rays rising from the bottom and
 * a scatter of four-point sparkles, lifted from the founder's launch deck.
 *
 * It is one static SVG, drawn once behind the pager rather than per card, so
 * the rays stay put while the content slides across them — that fixed horizon
 * is what makes three cards read as one surface instead of three screens.
 *
 * Pure decoration, so it is hidden from assistive tech; every claim the rays
 * support is written out in the copy above them.
 */
const RAY_COLOR = "#FFCC00";
const SPARKLE_COLOR = "#FFFFFF";

/** A four-point star with concave sides, drawn in a unit box around (0,0). */
const SPARKLE_PATH =
  "M0,-1 C0.12,-0.34 0.34,-0.12 1,0 C0.34,0.12 0.12,0.34 0,1 C-0.12,0.34 -0.34,0.12 -1,0 C-0.34,-0.12 -0.12,-0.34 0,-1 Z";

const SPARKLES: ReadonlyArray<{ x: number; y: number; r: number; o: number }> =
  [
    { x: 0.07, y: 0.22, r: 13, o: 0.85 },
    { x: 0.95, y: 0.31, r: 8, o: 0.55 },
    { x: 0.05, y: 0.44, r: 7, o: 0.5 },
    { x: 0.96, y: 0.52, r: 11, o: 0.7 },
  ];

export const OnboardingBackdrop = memo(function OnboardingBackdrop({
  height,
  width,
}: {
  height: number;
  width: number;
}) {
  if (width <= 0 || height <= 0) return null;
  // The rays converge below the fold, so only their upper arcs are visible —
  // the same framing the deck uses.
  const originX = width / 2;
  // Well below the fold: only the flattest top of each arc shows, so the rays
  // read as a horizon rather than as concentric rings.
  const originY = height * 1.42;
  return (
    <Svg
      accessibilityElementsHidden
      height={height}
      importantForAccessibility="no-hide-descendants"
      style={{
        left: 0,
        // In `style`, not as a prop: react-native-web deprecated the prop form
        // and the repo pins that (web-style-deprecation-parity).
        pointerEvents: "none",
        position: "absolute",
        top: 0,
      }}
      width={width}
    >
      {/*
       * Low opacity on purpose. Yellow at full strength over the brand green
       * mixes to olive and swallows the CTA sitting on top of it; at this
       * weight it warms the lower third and nothing more.
       */}
      <G>
        {[0.62, 0.8, 0.98].map((ratio, index) => (
          <Circle
            cx={originX}
            cy={originY}
            fill="none"
            key={ratio}
            r={width * ratio}
            stroke={RAY_COLOR}
            strokeOpacity={0.26 - index * 0.05}
            strokeWidth={width * 0.085}
          />
        ))}
      </G>
      {SPARKLES.map((sparkle) => (
        <Path
          d={SPARKLE_PATH}
          fill={SPARKLE_COLOR}
          fillOpacity={sparkle.o}
          key={`${sparkle.x}-${sparkle.y}`}
          transform={`translate(${sparkle.x * width}, ${sparkle.y * height}) scale(${sparkle.r})`}
        />
      ))}
    </Svg>
  );
});
