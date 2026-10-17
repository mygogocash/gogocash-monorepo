import { useId, type ReactElement } from "react";
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { scoreTierLook } from "./scoreGuideModel";

/** Phosphor Medal, fill weight — the Quest ranking medal the owner picked for the levels (2026-10-16). */
const MEDAL =
  "M216 96a88 88 0 1 0-144 67.83V240a8 8 0 0 0 11.58 7.16L128 225l44.43 22.21a8.1 8.1 0 0 0 3.57.79 8 8 0 0 0 8-8v-76.17A87.85 87.85 0 0 0 216 96M56 96a72 72 0 1 1 72 72 72.08 72.08 0 0 1-72-72m16 0a56 56 0 1 1 56 56 56.06 56.06 0 0 1-56-56";

/** The fill for a level: its guide colour, or Platinum's gradient (owner, 2026-10-16). */
export function useTierPaint(name: string): { defs: ReactElement | null; paint: string } {
  // Unique per drawing and safe inside url(#…).
  const id = `score-tier-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const look = scoreTierLook(name);
  if (look.kind === "solid") return { defs: null, paint: look.color };
  return {
    defs: (
      <Defs>
        <LinearGradient id={id} x1="0" x2="1" y1="0" y2="1">
          {look.stops.map(([offset, color]) => (
            <Stop key={offset} offset={offset} stopColor={color} />
          ))}
        </LinearGradient>
      </Defs>
    ),
    paint: `url(#${id})`,
  };
}

export function TierMedal({ name, size }: { name: string; size: number }) {
  const { defs, paint } = useTierPaint(name);
  return (
    <Svg height={size} viewBox="0 0 256 256" width={size}>
      {defs}
      <Path d={MEDAL} fill={paint} />
    </Svg>
  );
}

/** The 14 dot beside the level's name in the score frame. */
export function TierDot({ name }: { name: string }) {
  const { defs, paint } = useTierPaint(name);
  return (
    <Svg height={14} viewBox="0 0 14 14" width={14}>
      {defs}
      <Circle cx={7} cy={7} fill={paint} r={6.5} stroke="rgba(0, 0, 0, 0.14)" strokeWidth={1} />
    </Svg>
  );
}
