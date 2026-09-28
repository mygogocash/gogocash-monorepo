import {
  floatingWidgetBorderRadius,
  resolveFloatingWidgetAppearance,
  type FloatingWidgetAppearance,
  type FloatingWidgetMotion,
} from "@gogocash/contracts";
import EngagementPhonePreview from "@/components/common/EngagementPhonePreview";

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
  appearance?: FloatingWidgetAppearance | null;
  label: string;
  imageUrl: string;
  animatedImageUrl: string;
  motion: FloatingWidgetMotion;
};

export default function FloatingWidgetMotionPreview({
  appearance: value,
  label,
  imageUrl,
  animatedImageUrl,
  motion,
}: Props) {
  const still = imageUrl.trim();
  const loop = animatedImageUrl.trim();
  const name = label.trim() || "this widget";
  const appearance = resolveFloatingWidgetAppearance(value);
  const borderRadius = floatingWidgetBorderRadius(appearance);
  const artwork = appearance.shape === "artwork";

  return (
    <EngagementPhonePreview>
      {(isDark) => (
        <div
          role="img"
          aria-label={`Motion preview of ${name} with ${MOTION_WORDS[motion]}`}
          data-testid="floating-widget-motion-preview"
          data-motion={motion}
          className="relative h-72 w-full"
        >
          <style>{PREVIEW_CSS}</style>
          <span
            data-motion={motion}
            data-testid="floating-widget-bubble-preview"
            className="gc-fw-bubble absolute block"
            style={{
              width: appearance.size,
              height: appearance.size,
              borderRadius,
              top: appearance.corner.startsWith("top") ? 16 : undefined,
              bottom: appearance.corner.startsWith("bottom") ? 16 : undefined,
              left: appearance.corner.endsWith("left") ? 16 : undefined,
              right: appearance.corner.endsWith("right") ? 16 : undefined,
              background: artwork
                ? "transparent"
                : isDark
                  ? "#18271F"
                  : "#FFFFFF",
              boxShadow: artwork ? "none" : "0 4px 12px #00000026",
            }}
          >
            {still ? (
              <picture>
                {loop ? (
                  <source
                    media="(prefers-reduced-motion: reduce)"
                    srcSet={still}
                  />
                ) : null}
                {/* eslint-disable-next-line @next/next/no-img-element -- a preview of the exact file the app will load; next/image would re-encode an animated GIF/WebP into a still. */}
                <img
                  src={loop || still}
                  alt=""
                  className="h-full w-full"
                  style={{
                    borderRadius,
                    objectFit: artwork ? "contain" : "cover",
                  }}
                />
              </picture>
            ) : (
              <span className="text-head-sm-desc flex h-full w-full items-center justify-center text-center">
                No image
              </span>
            )}
            {/* The app's 20dp dismiss badge sits on the top-left corner. */}
            <span
              aria-hidden="true"
              className="text-head-sm-desc absolute -top-1 -left-1 flex h-5 w-5 items-center justify-center rounded-full"
              style={{ background: "#28382E", color: "#FFFFFF" }}
            >
              ×
            </span>
          </span>
        </div>
      )}
    </EngagementPhonePreview>
  );
}
