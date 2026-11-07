/**
 * Fixture for `scripts/check-dark-pairs.mjs`. Must stay clean.
 *
 * The counterpart of `raw-hex-unpaired.tsx`, in the same `/src/redesign/`
 * folder: every raw colour below has a `dark:` twin for the same property and
 * variants, or a `dark-ok:` reason that names it, and nothing else that looks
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

/** A twin whose arbitrary value holds a colon of its own. */
export const HINTED_TWIN =
  "bg-[#EAF0F9] dark:bg-[color:var(--color-ggc-info-soft)]";

/** Variants match apart from `dark`, written in either order. */
export const SAME_VARIANTS =
  "sm:bg-[#FFFBF9] sm:dark:bg-ggc-danger-soft hover:bg-[#F3FAF7] dark:hover:bg-ggc-accent-tint";

/** An arbitrary variant keeps its colon inside the brackets. */
export const ARBITRARY_VARIANT =
  "supports-[display:grid]:bg-[#FFFFFD] supports-[display:grid]:dark:bg-ggc-surface";

/** A side border is paired by the same side or by the whole border. */
export const SIDE_LINE =
  "border-t-[#EEF1EF] dark:border-ggc-line border-b-[#EEF1EF] dark:border-b-ggc-line";

export const RGB_FILL = "bg-[rgb(234,240,251)] dark:bg-ggc-info-soft";

/** Tokens and arbitrary values that are not colours are never reported. */
export const NOT_RAW =
  "bg-ggc-surface text-ggc-ink border-ggc-line w-[38px] grid-cols-[118px_12px_minmax(0,1fr)] shadow-[0_1px_2px_rgba(16,24,40,0.05)]";

/** A reason inside a template literal's hole is still a comment. */
export function Picked({ on }: { on: boolean }) {
  return (
    <span
      className={`px-3 ${
        on
          ? // dark-ok: #F3FAF6 is a picked fill that reads on both grounds.
            "bg-[#F3FAF6]"
          : "bg-ggc-surface"
      }`}
    />
  );
}

export function Reasons() {
  return (
    <div>
      {/* dark-ok: #00AA80 is the board's crypto swatch; it reads 5.6:1 on the dark surface. */}
      <span className="bg-[#00AA80]" />
      {/* dark-ok: a white plate (#ffffff) behind a partner logo stays white in both themes. */}
      <span className="bg-[#FFFFFF]" />
      <span
        // dark-ok: rgb(0, 170, 129) is a swatch written as rgb(); spaces and case do not matter.
        className="bg-[rgb(0,170,129)]"
      />
      <a href="#main">Skip to content (#5705)</a>
    </div>
  );
}

/** A reason may run over several comment lines, in a `//` run or a block. */
// dark-ok: the picked chip's fill reads on both grounds:
// #F3FAEB sits under ink text at 12:1 in dark.
export const MULTI_LINE_REASON = "bg-[#F3FAEB]";

/**
 * dark-ok: a block comment's reason runs to its end:
 * #F3FAEC reads on both grounds.
 */
export const BLOCK_REASON = "bg-[#F3FAEC]";

/** A short hex in a reason names the same colour as its long form. */
// dark-ok: #fff is a white plate behind a partner logo.
export const WHITE_PLATE = "bg-[#FFFFFF]/90";

export const TRAILING = "bg-[#F3FAED]"; // dark-ok: #F3FAED reads on both grounds.

/** A regex literal after `return` opens no string, so the comment after it is prose. */
export function hasQuote(s: string) {
  return /"/.test(s); /* a "bg-[#F3FAEE]" here is prose,
  and so is "bg-[#F3FAEF]" */
}
