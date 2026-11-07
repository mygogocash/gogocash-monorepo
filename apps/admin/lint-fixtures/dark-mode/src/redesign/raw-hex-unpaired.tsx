/**
 * Fixture for `scripts/check-dark-pairs.mjs`. Deliberately broken.
 *
 * The path matters: it contains `/src/redesign/`, so the gate also judges raw
 * colours (`bg-[#EAF0FB]`), which keep their light value in dark mode. Each
 * shape below must be reported. The first is the Member hub info tile as it
 * shipped before #5729 (1.7:1 in dark). Exercised by
 * `src/lib/darkModeContract.test.ts`.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`. Do not "fix"
 * this file: the test asserts the scanner rejects it.
 */
export function PlantedTile() {
  return <div className="text-ggc-info bg-[#EAF0FB]">Awaiting details</div>;
}

export function RawLines() {
  return (
    <div className="rounded-ggc-lg bg-ggc-info-soft border border-[#C9D8F5]">
      <p className="text-[#1F2421]">Dark ink, written raw</p>
      <p className="border-t border-t-[#EEF1E0] ring-2 ring-[#C9D8F1]">
        A side border and a ring
      </p>
    </div>
  );
}

/** A dark twin for another property does not excuse the background. */
export const OTHER_FAMILY = "bg-[#FDEDE6] dark:text-ggc-ink text-ggc-danger";

/** A dark width or a dark text size sets no colour, so it is no twin. */
export const WIDTH_NOT_TWIN = "border-[#C9D8F2] dark:border-2";
export const SIZE_NOT_TWIN = "text-[#1F2420] dark:text-ggc-body";

/** A dark twin with other variants does not excuse a phone-only fill. */
export const OTHER_VARIANT = "sm:bg-[#FFFBF9] dark:bg-ggc-danger-soft";

/** A raw colour has no theme at all, so a state needs its own twin. */
export const PLACEHOLDER_GREY = "placeholder:text-[#757575] text-ggc-ink";

/** Short hex, an opacity modifier, and an rgb() value are raw colours too. */
export const SHORT_AND_ALPHA = "bg-[#fff]/50 text-ggc-ink";
export const RGB_FILL = "bg-[rgb(234,240,251)] text-ggc-info";

export function TemplatePart({ wide }: { wide: boolean }) {
  return (
    <div className={`${wide ? "w-full" : "w-1/2"} bg-[#F3FAF0] px-3.5`}>
      Selected
    </div>
  );
}

// A comment that gives no reason marker suppresses nothing: the board's swatch.
export const MID_TONE = "bg-[#00AA81]";

// design-ok: speaks for raw colours only; a ramp surface still needs dark-ok.
export const RAMP_WITH_DESIGN_REASON = "bg-sky-50 text-ggc-ink";
