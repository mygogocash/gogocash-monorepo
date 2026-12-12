import type { ReactNode } from "react";

/**
 * The DeltaChip, ported from Loopo's `components/delta-chip.tsx` (Ingot UI,
 * MIT, Copyright (c) 2026 Ingot UI, github.com/jubayer910/Loopo) onto the ggc
 * tokens: a soft pill with Loopo's filled triangle, up in the accent, down in
 * the danger tone, and no triangle for no change. The words stay the page's
 * own ("Up 8.2%"), so a screen reader hears the direction as well as the eye
 * sees it; the triangle is decoration.
 */
type DeltaDirection = "up" | "down" | "flat";

const CHIP =
  "rounded-ggc-pill text-ggc-caption inline-flex h-5 w-fit items-center gap-1 px-1.5 font-medium tabular-nums";

const TONE: Record<DeltaDirection, string> = {
  up: "bg-ggc-accent-soft text-ggc-accent-strong",
  down: "bg-ggc-danger-soft text-ggc-danger-strong",
  flat: "bg-ggc-subtle text-ggc-ink-muted",
};

export default function DeltaChip({
  direction,
  children,
}: {
  direction: DeltaDirection;
  children: ReactNode;
}) {
  return (
    <span className={`${CHIP} ${TONE[direction]}`} data-direction={direction}>
      {direction === "flat" ? null : (
        <svg
          width="8"
          height="8"
          viewBox="0 0 8 8"
          aria-hidden="true"
          className={direction === "down" ? "rotate-180" : undefined}
        >
          <path d="M4 1.2 L7.2 6.4 H0.8 Z" fill="currentColor" />
        </svg>
      )}
      {children}
    </span>
  );
}
