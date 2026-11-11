/**
 * Personal data a page shows without marking it (#5710 E4): the shapes the
 * masked screenshot covers even where no element carries `data-personal`.
 * Plain functions of text, so they are tested here and the snapshot
 * (`maskedCaptureSnapshot.ts`) only asks where a shape sits.
 *
 * No lookbehind (Safari before 16.4). A pattern with a capture group may
 * include one leading character in its whole match; group 1 is the value.
 *
 * Two kinds of place are read:
 * - drawn text (a run of letters, a field's placeholder, a chosen option, a
 *   button's label): every shape below;
 * - an icon's markup: only the shapes that cannot be read out of an icon's
 *   path data. A path is full of digit groups ("10 10 10-4.48") and dotted
 *   numbers (".5.5.5.5"), which the looser shapes would take for a bank
 *   account or an IP address.
 *
 * Names have no shape. They are covered only where a page marks them.
 */

type Shape = {
  pattern: RegExp;
  /** Also looked for in an icon's markup. */
  inMarkup: boolean;
  /** Turns down a match that only looks like the shape. */
  accept?: (value: string) => boolean;
};

/** An email, also one cut short on screen ("somchai@gogo…"). */
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*/gu;
const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const OBJECT_ID = /\b[0-9a-f]{24}\b/gi;
const ID_COPY_CODE = /\b[A-Z]{2,6}-\d{6,12}\b/g;
/** A Thai mobile: "081-234-5678", "0812345678". */
const THAI_MOBILE = /(?:^|[^\d])(0[689](?:[\s.-]?\d){8})(?!\d)/g;
/** A number with its country code: "+66 81 234 5678", and "(+66) 81 000 0000" as `formatPhoneDisplay` writes it. */
const INTERNATIONAL_PHONE =
  /(?:^|[^\d])(\(?\+\d{1,3}\)?(?:[\s().-]{0,2}\d){6,14})(?!\d)/g;
/** An id of 12 to 20 digits with nothing between them. */
const LONG_ID = /(?:^|[^\d])(\d{12,20})(?!\d)/g;
/** A Thai national id with its separators: "1-2345-67890-12-3". */
const THAI_NATIONAL_ID =
  /(?:^|[^\d])(\d[\s-]\d{4}[\s-]\d{5}[\s-]\d{2}[\s-]\d)(?!\d)/g;
/**
 * 9 to 11 digits, in groups or not: a bank account ("123-4-56789-0"), a
 * landline ("02-123-4567"), a phone written without its plus ("66812345678").
 */
const DIGIT_GROUPS = /(?:^|[^\d])(\d(?:[\s-]?\d){8,10})(?!\d)/g;
/** An IP address, also one that ends a sentence ("from 203.0.113.7."). */
const IPV4 = /(?:^|[^\d.])((?:\d{1,3}\.){3}\d{1,3})(?!\.?\d)/g;
/** A wallet address as Solana writes it (base58). */
const WALLET_ADDRESS = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;

/** "2026-11-11 16" is a date and an hour, not a bank account. */
const STARTS_WITH_A_DATE = /^\d{4}-\d{2}-\d{2}\b/;

const SHAPES: readonly Shape[] = [
  { pattern: EMAIL, inMarkup: true },
  { pattern: UUID, inMarkup: true },
  { pattern: OBJECT_ID, inMarkup: true },
  { pattern: ID_COPY_CODE, inMarkup: true },
  { pattern: THAI_MOBILE, inMarkup: true },
  { pattern: INTERNATIONAL_PHONE, inMarkup: true },
  { pattern: LONG_ID, inMarkup: true },
  { pattern: THAI_NATIONAL_ID, inMarkup: false },
  {
    pattern: DIGIT_GROUPS,
    inMarkup: false,
    accept: (value) => !STARTS_WITH_A_DATE.test(value),
  },
  { pattern: IPV4, inMarkup: false },
  { pattern: WALLET_ADDRESS, inMarkup: false },
];

/** Where the text was read: drawn on the page, or an icon's markup. */
export type ShapePlace = "text" | "markup";

/**
 * Where `text` holds a personal shape, as `[start, end)` offsets into it.
 * Ranges may overlap; a caller covers their union.
 */
export function personalRanges(
  text: string,
  place: ShapePlace = "text",
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const { pattern, inMarkup, accept } of SHAPES) {
    if (place === "markup" && !inMarkup) continue;
    // `matchAll` starts where the pattern's lastIndex says: start at 0.
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const value = match[1] ?? match[0];
      if (accept && !accept(value)) continue;
      const from = (match.index ?? 0) + match[0].length - value.length;
      ranges.push([from, from + value.length]);
    }
  }
  return ranges;
}

/** Whether `text` holds any personal shape. */
export function containsPersonalShape(
  text: string,
  place: ShapePlace = "text",
): boolean {
  return personalRanges(text, place).length > 0;
}

/**
 * IdCopy's id span (`IdCopy.tsx`). Every one is covered whatever the id looks
 * like: a short id ("shop-7") matches no shape. `maskedCaptureSnapshot.test.ts`
 * renders the real IdCopy, so a change to its classes fails there.
 */
export function isIdCopy(el: Element): boolean {
  return (
    el.classList.contains("font-ggc-mono") &&
    (el.classList.contains("text-ggc-id") ||
      el.classList.contains("text-ggc-id-body"))
  );
}
