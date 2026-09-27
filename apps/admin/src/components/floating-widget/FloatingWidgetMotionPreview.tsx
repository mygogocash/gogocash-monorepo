import type { FloatingWidgetMotion } from "@gogocash/contracts";

/**
 * In-browser preview of the v2 Home floating bubble and its motion preset.
 *
 * CSS keyframes that follow the app's rhythm (plan, Per-feature UX spec §4):
 * rise 720ms, settle 720ms, rest 1400ms, transform-only. `bob` lifts 7px,
 * `pulse` grows to 1.08, `wiggle` tilts ±8° three times. The app drives the
 * same presets with Reanimated; this is an approximation for the operator,
 * not the source of truth.
 *
 * Reduce Motion is honoured the way the app honours it: no loop, and the
 * static image instead of the animated one (`<picture>` swaps the source under
 * `prefers-reduced-motion`).
 */

const RISE_MS = 720;
const SETTLE_MS = 720;
const REST_MS = 1400;
const CYCLE_MS = RISE_MS + SETTLE_MS + REST_MS;
const ACTIVE_MS = RISE_MS + SETTLE_MS;

function at(ms: number): string {
  return `${((ms / CYCLE_MS) * 100).toFixed(2)}%`;
}

/** Wiggle: three ±8° swings inside the active window, then rest. */
const WIGGLE_STOPS: ReadonlyArray<[number, number]> = [
  [0, 0],
  [120, 8],
  [360, -8],
  [600, 8],
  [840, -8],
  [1080, 8],
  [1320, -8],
  [ACTIVE_MS, 0],
];

const PREVIEW_CSS = `
@keyframes gc-fw-bob {
  0% { transform: translateY(0); animation-timing-function: ease-out; }
  ${at(RISE_MS)} { transform: translateY(-7px); animation-timing-function: ease-in; }
  ${at(ACTIVE_MS)}, 100% { transform: translateY(0); }
}
@keyframes gc-fw-pulse {
  0% { transform: scale(1); animation-timing-function: ease-out; }
  ${at(RISE_MS)} { transform: scale(1.08); animation-timing-function: ease-in; }
  ${at(ACTIVE_MS)}, 100% { transform: scale(1); }
}
@keyframes gc-fw-wiggle {
  ${WIGGLE_STOPS.map(([ms, deg]) => `${at(ms)} { transform: rotate(${deg}deg); }`).join("\n  ")}
  100% { transform: rotate(0deg); }
}
.gc-fw-bubble[data-motion="bob"] { animation: gc-fw-bob ${CYCLE_MS}ms infinite; }
.gc-fw-bubble[data-motion="pulse"] { animation: gc-fw-pulse ${CYCLE_MS}ms infinite; }
.gc-fw-bubble[data-motion="wiggle"] { animation: gc-fw-wiggle ${CYCLE_MS}ms linear infinite; }
@media (prefers-reduced-motion: reduce) {
  .gc-fw-bubble { animation: none !important; }
}
`;

const MOTION_WORDS: Record<FloatingWidgetMotion, string> = {
  none: "no motion",
  bob: "a bob",
  pulse: "a pulse",
  wiggle: "a wiggle",
};

type Props = {
  label: string;
  imageUrl: string;
  animatedImageUrl: string;
  motion: FloatingWidgetMotion;
};

export default function FloatingWidgetMotionPreview({
  label,
  imageUrl,
  animatedImageUrl,
  motion,
}: Props) {
  const still = imageUrl.trim();
  const loop = animatedImageUrl.trim();
  const name = label.trim() || "this widget";

  return (
    <div
      role="img"
      aria-label={`Motion preview of ${name} with ${MOTION_WORDS[motion]}`}
      data-testid="floating-widget-motion-preview"
      data-motion={motion}
      className="relative flex h-40 w-full items-end justify-end overflow-hidden rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]"
    >
      <style>{PREVIEW_CSS}</style>
      <span
        data-motion={motion}
        className="gc-fw-bubble relative block h-16 w-16 rounded-full bg-white shadow-lg dark:bg-gray-900"
      >
        {still ? (
          <picture>
            {loop ? (
              <source media="(prefers-reduced-motion: reduce)" srcSet={still} />
            ) : null}
            {/* eslint-disable-next-line @next/next/no-img-element -- a preview of the exact file the app will load; next/image would re-encode an animated GIF/WebP into a still. */}
            <img
              src={loop || still}
              alt=""
              className="h-16 w-16 rounded-full object-cover"
            />
          </picture>
        ) : (
          <span className="text-head-sm-desc flex h-16 w-16 items-center justify-center rounded-full text-center text-gray-600 dark:text-gray-400">
            No image
          </span>
        )}
        {/* The app's 20dp dismiss badge sits on the top-left corner. */}
        <span
          aria-hidden="true"
          className="text-head-sm-desc absolute -top-1 -left-1 flex h-5 w-5 items-center justify-center rounded-full bg-gray-800 text-white dark:bg-gray-600"
        >
          ×
        </span>
      </span>
    </div>
  );
}
