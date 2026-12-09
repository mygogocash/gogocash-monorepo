/**
 * A figure that counts to its new value instead of jumping: the customer
 * app's count-up (apps/app/src/design/guide/countUpModel.ts, owner ask of
 * 18 Oct 2026), brought to the admin's summary frames by the owner's review of
 * 6 Dec 2026 (item A, `motion-extras` piece). Pure numbers here; `CountUp`
 * drives them frame by frame.
 *
 * A figure is counted in its own smallest unit (a satang for "1,290.00"), as
 * a whole number, so a step never shows float noise and the last frame is
 * exactly the text the page passed in.
 */

/** A +10 ticks over quickly; 0 → 1,250 takes its time. Never longer than this. */
export const COUNT_UP_MIN_MS = 600;
export const COUNT_UP_MAX_MS = 900;

/** How long a count runs: 0 when nothing changed, longer for bigger jumps. The app's own rule. */
export function countUpDurationMs(from: number, to: number): number {
  const delta = Math.abs(to - from);
  if (!Number.isFinite(delta) || delta === 0) return 0;
  const ms = COUNT_UP_MIN_MS + 100 * Math.log10(delta);
  return Math.round(Math.min(COUNT_UP_MAX_MS, Math.max(COUNT_UP_MIN_MS, ms)));
}

/** A figure read from the page's text: "1,290.00" is 129000 hundredths, with commas. */
export type Figure = {
  /** The value in its smallest unit: 129000 for "1,290.00". */
  minor: number;
  /** Digits after the point: 2 for "1,290.00". */
  decimals: number;
  /** The text groups thousands with commas. */
  commas: boolean;
};

const FIGURE = /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;

/**
 * The figure a summary frame shows, or null for anything that is not a plain
 * number ("—", "Not loaded", a number with words): those are drawn as they
 * are and never count.
 */
export function parseFigure(text: string): Figure | null {
  const match = FIGURE.exec(text.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  const digits = `${whole.replace(/,/g, "")}${fraction}`;
  const minor = Number(digits) * (sign ? -1 : 1);
  if (!Number.isSafeInteger(minor)) return null;
  return {
    minor: minor === 0 ? 0 : minor,
    decimals: fraction.length,
    commas: whole.includes(","),
  };
}

/** `minor` written the way `like` was: its decimals and its commas. */
export function formatFigure(minor: number, like: Figure): string {
  const negative = minor < 0;
  const digits = String(Math.abs(minor)).padStart(like.decimals + 1, "0");
  const cut = digits.length - like.decimals;
  let whole = digits.slice(0, cut);
  const fraction = digits.slice(cut);
  if (like.commas) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${whole}${like.decimals ? `.${fraction}` : ""}`;
}

/**
 * The kit's `ease-glide`, cubic-bezier(0.16, 1, 0.3, 1): fast away, a long
 * soft stop. The app counts on its own ease-out, the same curve.
 */
export function glide(progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  const x1 = 0.16;
  const y1 = 1;
  const x2 = 0.3;
  const y2 = 1;
  const at = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 30; i += 1) {
    const mid = (low + high) / 2;
    if (at(mid, x1, x2) < progress) low = mid;
    else high = mid;
  }
  return at((low + high) / 2, y1, y2);
}

/** The whole number of smallest units shown `elapsedMs` into a count: exactly `to` at the end. */
export function minorAt(
  from: number,
  to: number,
  elapsedMs: number,
  durationMs: number,
): number {
  if (durationMs <= 0 || elapsedMs >= durationMs) return to;
  return Math.round(from + (to - from) * glide(elapsedMs / durationMs));
}
