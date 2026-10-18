import { useId, useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { splitStopColor } from "./guideStopColor";
import type { GuideStop } from "./guideTokens";

/**
 * The guide's gradients are CSS angles (135° = top-left to bottom-right at a
 * true 45° line, whatever the box shape). A unit-box SVG line would run corner
 * to corner instead, so this works the line out in pixels from the box size.
 */
export function cssAngleLine(width: number, height: number, angleDeg: number) {
  const a = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  const cx = width / 2;
  const cy = height / 2;
  return { x1: cx - dx * half, x2: cx + dx * half, y1: cy - dy * half, y2: cy + dy * half };
}

/** Paints the gradient behind its siblings. Mount first inside a box with `overflow: "hidden"`. */
export function GuideGradientFill({ angle = 135, stops }: { angle?: number; stops: readonly GuideStop[] }) {
  const id = `guideGradient${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [size, setSize] = useState<{ height: number; width: number } | null>(null);
  const line = size ? cssAngleLine(size.width, size.height, angle) : null;
  return (
    <View
      onLayout={(event) => {
        const { height, width } = event.nativeEvent.layout;
        if (!size || size.width !== width || size.height !== height) setSize({ height, width });
      }}
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
    >
      {size && line ? (
        <Svg height={size.height} width={size.width}>
          <Defs>
            <LinearGradient gradientUnits="userSpaceOnUse" id={id} x1={line.x1} x2={line.x2} y1={line.y1} y2={line.y2}>
              {stops.map(([offset, color]) => {
                const stop = splitStopColor(color);
                return <Stop key={offset} offset={offset} stopColor={stop.stopColor} stopOpacity={stop.opacity} />;
              })}
            </LinearGradient>
          </Defs>
          <Rect fill={`url(#${id})`} height={size.height} width={size.width} />
        </Svg>
      ) : null}
    </View>
  );
}
