"use client";

import {
  AnimatePresence,
  LazyMotion,
  MotionConfig,
  useIsPresent,
  useReducedMotionConfig,
  type FeatureBundle,
} from "motion/react";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

let features: Promise<FeatureBundle> | null = null;

/**
 * motion's features, asked for once per page: a chunk of their own, so the
 * page draws first. LazyMotion and MotionRoot share the one request.
 */
function loadFeatures(): Promise<FeatureBundle> {
  features ??= import("./motionFeatures").then((mod) => mod.default);
  return features;
}

const MotionReady = createContext(false);

/**
 * The kit's motion root (#5709 M2), at the root of the admin frame. It sets
 * `motion` to follow the device's reduced-motion setting everywhere inside
 * (`MotionConfig reducedMotion="user"`), loads motion's features lazily for
 * the kit's light `m` parts (`LazyMotion`; `strict` refuses the full `motion`
 * part in development, which would pull every feature into the first load),
 * and tells the kit through `useKitMotion` once they have arrived.
 *
 * Until then, and on a page outside the frame, the kit draws without motion:
 * a part that opens before the features arrive is simply there, never held at
 * its first frame.
 */
export default function MotionRoot({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    // LazyMotion asked first (a child's effect runs before its parent's), so
    // it has taken the features in before this says the kit may move.
    loadFeatures().then(
      () => {
        if (live) setReady(true);
      },
      () => {
        // The chunk did not load: LazyMotion's own request reports it, and
        // the kit carries on without motion, as on reduced motion.
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loadFeatures} strict>
        <MotionReady.Provider value={ready}>{children}</MotionReady.Provider>
      </LazyMotion>
    </MotionConfig>
  );
}

/**
 * For a kit part that moves: `ready` once MotionRoot has loaded motion's
 * features (never outside the frame), and `reduced` when the device asks for
 * reduced motion, so the part fades instead of moving.
 */
export function useKitMotion(): { ready: boolean; reduced: boolean } {
  const ready = useContext(MotionReady);
  const reduced = useReducedMotionConfig() === true;
  return { ready, reduced };
}

/**
 * Where a kit part that leaves with motion is drawn: `{open ? <Part key=… />
 * : null}`. While the kit's motion runs it is an AnimatePresence, so the part
 * plays its exit before it goes. Otherwise, outside the frame or before
 * motion has loaded, the part goes in the same render, exactly as plain
 * conditional drawing does, and nothing inside it runs once more.
 *
 * Inside a part that is itself leaving (a ConfirmDialog in a side panel that
 * closes, review round 1), its own part is let go at the same moment and the
 * outer part waits for it (`propagate`), so a dialog left open in a leaving
 * panel never keeps focus, Tab or Escape.
 */
export function KitPresence({ children }: { children: ReactNode }) {
  const { ready } = useKitMotion();
  return ready || children ? (
    <AnimatePresence propagate>{children}</AnimatePresence>
  ) : null;
}

/**
 * Whether the kit part this is drawn in (a DetailPanel, a ConfirmDialog, a
 * Dialog in KitPresence) is still open: false from its close while it plays
 * its exit, true outside any part that leaves with motion. A closed part's
 * body stays mounted for its exit (#5709 M2), so logic that took "unmounted"
 * to mean "closed" reads this instead (review round 3 of PR #5748, M1: Held
 * conversions' decision filed a late answer as said in a panel already shut).
 */
export function useKitPartOpen(): boolean {
  return useIsPresent();
}
