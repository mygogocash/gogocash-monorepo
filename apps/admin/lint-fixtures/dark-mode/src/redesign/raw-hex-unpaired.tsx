/**
 * Fixture for `scripts/check-dark-pairs.mjs`. Deliberately broken.
 *
 * The path matters: it contains `/src/redesign/`, so the gate also judges raw
 * colours (`bg-[#EAF0FB]`), which keep their light value in dark mode. Each
 * shape below must be reported. The first is the Member hub's tile map as it
 * shipped before #5729, reason comment and all: its info tile read 1.7:1 in
 * dark. Exercised by `src/lib/darkModeContract.test.ts`.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`. Do not "fix"
 * this file: the test asserts the scanner rejects it.
 */

// MemberHub.tsx at d552d45fd^. The design-token ratchet asks for that reason
// on every new raw hex, so this gate must not take it as one.
const TILE = {
  pending: "bg-ggc-warning-soft text-ggc-warning",
  // design-ok: #EAF0FB and #FDEDE6 are the board's info and rejected fills;
  // the info-soft and danger-soft tokens are a shade off.
  info: "bg-[#EAF0FB] text-ggc-info",
  danger: "bg-[#FDEDE6] text-ggc-danger",
} as const;

export function PlantedTile() {
  return <div className={TILE.info}>Awaiting details</div>;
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
export const OTHER_FAMILY = "bg-[#FDEDE5] dark:text-ggc-ink text-ggc-danger";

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

/**
 * A `color:` hint, a colon inside an arbitrary variant, and a shadow token,
 * which is a shadow and no colour twin.
 */
export const COLOR_HINT = "bg-[color:#EAF0FA] text-ggc-info";
export const ARBITRARY_VARIANT =
  "supports-[display:grid]:bg-[#FFFFFE] text-ggc-ink";
export const SHADOW_NOT_TWIN = "shadow-[#000] dark:shadow-ggc-panel";

/**
 * A URL or a slash-star inside a string opens no comment, so the swatches
 * after them are read. The old comment mask hid both, the second one down to
 * the next block comment's end.
 */
export function Upload() {
  return (
    <label>
      <a href="https://gogocash.co/help" className="bg-[#F3FAF2]">
        Help
      </a>
      <input type="file" accept="image/*" />
      <span className="bg-[#F3FAF1]" />
    </label>
  );
}

/** A quote inside a regex literal opens no string. */
export const csvCell = (s: string) => `"${s.replace(/"/g, '""')}"`;
// Still a comment, so "bg-[#F3FAF3]" here is prose and never reported.
export const AFTER_REGEX = "bg-[#F3FAF4]";

// A comment that gives no reason marker suppresses nothing: the board's swatch.
export const MID_TONE = "bg-[#00AA81]";

// design-ok: is the design-token ratchet's marker; this gate reads dark-ok only.
export const RAMP_WITH_DESIGN_REASON = "bg-sky-50 text-ggc-ink";

/**
 * A dark-ok reason speaks for the colour it names. The next raw colour
 * added under it (the Withdraw textarea's grey, five lines below a reason
 * about #F3C2AE) needs its own.
 */
// dark-ok: #F3C2AD is the board's rejected line; it reads on both grounds.
export const NAMED_LINE = "border-[#F3C2AD]";
export const SPILLED_TO = "placeholder:text-[#767676] text-ggc-ink";
