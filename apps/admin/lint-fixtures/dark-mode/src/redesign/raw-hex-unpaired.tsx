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
      <p className="border-t border-t-[#EEF1E0]">A side border</p>
      <p className="ring-2 ring-[#C9D8F1]">A ring</p>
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

/**
 * A dark-ok reason names only what its own comment says (round 2 M1). The
 * ratchet's design-ok comment names its hex too, so a new swatch added under
 * an existing reason must not pass on its own design-ok line: MemberTimeline's
 * dot map with a new tone, above it and at the end of its line.
 */
const DOT = {
  // design-ok: #00AA83 and #9AA3A0 are the board's approved and tracked dots.
  // dark-ok: #00AA83 and #9AA3A0 read 5.6:1 on the dark surface.
  approved: "bg-[#00AA83]",
  tracked: "bg-[#9AA3A0]",
  // design-ok: #EAF0FD is the board's rejected dot.
  rejected: "bg-[#EAF0FD]",
  closed: "bg-[#EAF0FE]", // design-ok: #EAF0FE is the board's closed dot.
} as const;
export const DOTS = Object.values(DOT);

// A run of line comments ends at the next marker.
// dark-ok: #00AA85 reads 5.6:1 on the dark surface.
// design-ok: #EAF0FC is the board's held dot.
export const RUN = { ok: "bg-[#00AA85]", next: "bg-[#EAF0FC]" };

/**
 * So does a block comment's reason.
 * dark-ok: #00AA86 reads 5.6:1 on the dark surface.
 * design-ok: #EAF0F8 is the board's paid dot.
 */
export const BLOCK = { ok: "bg-[#00AA86]", next: "bg-[#EAF0F8]" };

/* dark-ok: #00AA88 reads 5.6:1; a block's reason ends at its close. */
// #EAF0F7 is the board's late dot, and this line is no part of that reason.
export const AFTER_BLOCK = { ok: "bg-[#00AA88]", next: "bg-[#EAF0F7]" };

/**
 * A reason names whole colours (round 2 L1): a reason for #FFF8E2 says
 * nothing of #fff, and one for #00AA8780 nothing of #00AA87.
 */
// dark-ok: #FFF8E2 is the notice fill, and #00AA8780 a half-strength swatch.
export const NOTICE = "bg-[#FFF8E2]";
export const NOTICE_INK = "text-[#fff]";
export const HALF = "bg-[#00AA87]";

/** Every colour family, each in a class string of its own (round 2 L2). */
export const FAMILY = {
  ringOffset: "ring-offset-[#E1E4E0]",
  decoration: "decoration-[#E1E4E1]",
  outline: "outline-[#E1E4E2]",
  divide: "divide-[#E1E4E3]",
  borderX: "border-x-[#E1E4E4]",
  borderY: "border-y-[#E1E4E5]",
  borderR: "border-r-[#E1E4E6]",
  borderB: "border-b-[#E1E4E7]",
  borderL: "border-l-[#E1E4E8]",
  borderS: "border-s-[#E1E4E9]",
  borderE: "border-e-[#E1E4EA]",
  accent: "accent-[#E1E4EB]",
  stroke: "stroke-[#E1E4EC]",
  caret: "caret-[#E1E4ED]",
  fill: "fill-[#E1E4EE]",
  from: "from-[#E1E4EF]",
  via: "via-[#E1E4F0]",
  to: "to-[#E1E4F1]",
};

/** Every value shape, and both important marks. */
export const SHAPE = {
  hsl: "bg-[hsl(150,100%,33%)]",
  hsla: "bg-[hsla(150,100%,33%,0.5)]",
  rgba: "bg-[rgba(0,170,128,0.5)]",
  hex4: "bg-[#fffa]",
  hex8: "bg-[#00AA8880]",
  importantAfter: "bg-[#F3FAE5]!",
  importantBefore: "!bg-[#F3FAE6]",
  bracketAlpha: "bg-[#F3FAE7]/[0.5]",
};

/** A slash-star inside a template literal opens no comment either. */
export const UPLOAD_HINT = `Drop image/* files here`;
export const AFTER_TEMPLATE = "bg-[#F3FAE8]";

/** A reason counts on its class's line or the five above: not six, not below. */
// dark-ok: #F3FAE9 sits six lines above its class, one too many.
export const FAR_A = 1;
export const FAR_B = 2;
export const FAR_C = 3;
export const FAR_D = 4;
export const FAR_E = 5;
export const TOO_FAR = "bg-[#F3FAE9]";
export const BELOW = "bg-[#F3FAEA]";
// dark-ok: #F3FAEA is under its class, so it is no reason for it.
