/**
 * Fixture for `scripts/check-dark-pairs.mjs`. Must stay clean.
 *
 * The counterpart of `raw-hex-unpaired.tsx`, in the same `/src/redesign/`
 * folder: every raw colour below has a `dark:` twin for the same property and
 * variants, or a `design-ok:` or `dark-ok:` reason, and nothing else that looks
 * like a colour is a raw colour class. Exercised by
 * `src/lib/darkModeContract.test.ts`.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
export function FixedTile() {
  return (
    <div className="dark:bg-ggc-info-soft text-ggc-info bg-[#EAF0FB]">
      Awaiting details
    </div>
  );
}

/** A colour-mix twin, the shape the Share table borders use. */
export const MIXED_LINE =
  "border-[#C9D8F5] dark:border-[color-mix(in_srgb,var(--color-ggc-info)_60%,var(--color-ggc-info-soft))] bg-ggc-info-soft";

/** Variants match apart from `dark`, written in either order. */
export const SAME_VARIANTS =
  "sm:bg-[#FFFBF9] sm:dark:bg-ggc-danger-soft hover:bg-[#F3FAF7] dark:hover:bg-ggc-accent-tint";

/** A side border is paired by the same side or by the whole border. */
export const SIDE_LINE =
  "border-t-[#EEF1EF] dark:border-ggc-line border-b-[#EEF1EF] dark:border-b-ggc-line";

export const RGB_FILL = "bg-[rgb(234,240,251)] dark:bg-ggc-info-soft";

/** Tokens and arbitrary values that are not colours are never reported. */
export const NOT_RAW =
  "bg-ggc-surface text-ggc-ink border-ggc-line w-[38px] grid-cols-[118px_12px_minmax(0,1fr)] shadow-[0_1px_2px_rgba(16,24,40,0.05)]";

export function Reasons() {
  return (
    <div>
      {/* design-ok: #00AA80 is the board's crypto swatch; it reads on both grounds. */}
      <span className="bg-[#00AA80]" />
      {/* dark-ok: a white plate behind a partner logo stays white in both themes. */}
      <span className="bg-[#FFFFFF]" />
      <a href="#main">Skip to content (#5705)</a>
    </div>
  );
}
