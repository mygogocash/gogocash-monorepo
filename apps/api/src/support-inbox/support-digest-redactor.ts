import { BANGKOK_UTC_OFFSET_MS } from '../utils/bangkok-day';

/**
 * #4919 task 1 (support-loop design doc §5.3): the one function that makes
 * customer text safe for the support digest. Every free-text field of a
 * digest row passes through `redactDigestText`; nothing else may put customer
 * words in a row.
 *
 * Pure: no I/O, no environment, no writes. Customer text is untrusted data.
 *
 * Masked: names and nicknames, emails, phones, national IDs, passport and
 * licence numbers, bank details and PromptPay, LINE user ids and the LINE or
 * @ handle a customer chose, Mongo ids, UUIDs and advertising ids, IP and MAC
 * addresses, device serials, order, transaction and click numbers, addresses,
 * every link and data URI, and every time of day (rounded to the hour, ICT).
 * Kept: platform, OS major version, app version, partner name, and the
 * customer's own words.
 *
 * Names have no shape a pattern can find, so two things stand in: `known`
 * values the caller already holds (the member's name, the LINE display name)
 * are removed wherever they appear, and narrow cues ("my name is", "ชื่อ",
 * a title before a name) mask the words that follow them. A name typed with no
 * cue and not in `known` is not found. That is a limit, not a guarantee.
 *
 * Input is cut at 8,000 characters before any pattern runs (and its last
 * partial word dropped), and the result is cut at 600 after the masking.
 *
 * Thai text shapes the rules. It has no spaces, so an id or a number can be
 * glued to a Thai word on either side; Thai letters therefore count as
 * boundaries for ids and numbers (ASCII-only edges), while a known Latin name
 * is matched against Latin edges only. Thai numerals, full-width forms,
 * zero-width characters and no-break spaces are folded first so none of them
 * hides a value. NFKC is not used: it rewrites the Thai sara am.
 *
 * Redact a value whole, then cut it: a value cut first (an email at a length
 * limit) matches no pattern and its part would stay.
 *
 * Stable on its own output: the masks run again until the text stops changing
 * (`MAX_ROUNDS`), and the markers match none of the patterns.
 */

/** The only placeholders the digest writes for personal data. */
export const DIGEST_MASKS = {
  name: '[name]',
  phone: '[phone]',
  email: '[email]',
  order: '[order]',
  bank: '[bank]',
  id: '[id]',
  address: '[address]',
  link: '[link]',
  image: '[image]',
} as const;

const MASK = DIGEST_MASKS;

/** Default longest message text in a digest row, in characters. */
export const DIGEST_MESSAGE_MAX_CHARS = 600;
const MAX_LENGTH_CEILING = 2000;
/** Longer input is cut here, before any pattern runs, so cost stays bounded. */
const MAX_INPUT_CHARS = 8000;
/** After an input cut, this much of the end is dropped (a half token is left). */
const INPUT_CUT_MARGIN = 256;
const MAX_KNOWN_VALUES = 100;
const MAX_KNOWN_LENGTH = 120;
const MIN_KNOWN_LENGTH = 3;
const MAX_NAME_TOKEN = 30;
const MAX_THAI_NAME_TOKEN = 12;
const ADDRESS_WINDOW = 100;
const HOUR_MS = 60 * 60 * 1000;

export type DigestTextOptions = {
  /**
   * Values the caller already holds for this record: the member's name, the
   * LINE display name, an email, a phone, a provider id. Removed wherever
   * they appear, in any case; a name also word by word (split at spaces).
   */
  readonly known?: ReadonlyArray<string | null | undefined>;
  /** Longest result in characters (default 600, never above 2000). */
  readonly maxLength?: number;
};

/* ------------------------------------------------------------------ */
/* Characters                                                          */
/* ------------------------------------------------------------------ */

/**
 * One pass over the code points. Control characters and exotic spaces become a
 * space; zero-width and bidi characters go; full-width ASCII, Thai, Arabic-Indic
 * and Persian digits become ASCII; Unicode dashes become `-`. Written as a loop
 * so no regex needs a control-character range.
 */
function foldText(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const code = ch.codePointAt(0) as number;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      out += ' ';
    } else if (
      code === 0x00a0 ||
      code === 0x1680 ||
      (code >= 0x2000 && code <= 0x200a) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x202f ||
      code === 0x205f ||
      code === 0x3000
    ) {
      out += ' ';
    } else if (
      code === 0x00ad ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x2064) ||
      code === 0xfeff
    ) {
      continue;
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code >= 0xe000 && code <= 0xf8ff) {
      // Private use: the placeholders below must not be forgeable by input.
      continue;
    } else if (code >= 0x0e50 && code <= 0x0e59) {
      out += String.fromCharCode(code - 0x0e50 + 48);
    } else if (code >= 0x0660 && code <= 0x0669) {
      out += String.fromCharCode(code - 0x0660 + 48);
    } else if (code >= 0x06f0 && code <= 0x06f9) {
      out += String.fromCharCode(code - 0x06f0 + 48);
    } else if (
      (code >= 0x2010 && code <= 0x2015) ||
      code === 0x2212 ||
      code === 0xfe58 ||
      code === 0xfe63
    ) {
      out += '-';
    } else {
      out += ch;
    }
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

const hasThai = (value: string): boolean => /[\u0E00-\u0E7F]/.test(value);
const pad2 = (value: number): string => String(value).padStart(2, '0');

/* ------------------------------------------------------------------ */
/* Time                                                                */
/* ------------------------------------------------------------------ */

function hourLabel(epochMs: number): string {
  const shifted = new Date(
    Math.floor((epochMs + BANGKOK_UTC_OFFSET_MS) / HOUR_MS) * HOUR_MS,
  );
  const year = String(shifted.getUTCFullYear()).padStart(4, '0');
  return `${year}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(
    shifted.getUTCDate(),
  )}T${pad2(shifted.getUTCHours())}:00:00+07:00`;
}

function zoneOffsetMs(zone: string | undefined): number {
  // No zone: the wall clock is ICT, the zone the support team works in.
  if (zone === undefined || zone === '') return BANGKOK_UTC_OFFSET_MS;
  if (zone === 'Z' || zone === 'z') return 0;
  const sign = zone.startsWith('-') ? -1 : 1;
  const digits = zone.replace(/\D/g, '');
  return (
    sign *
    (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || '0')) *
    60_000
  );
}

function epochFromParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  zone: string | undefined,
): number | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const utc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utc);
  // 31 November and the like roll over; a real calendar day does not.
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return utc - zoneOffsetMs(zone);
}

const ISO_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?: ?(Z|[+-]\d{2}:?\d{2}))?)?$/;

/**
 * The hour an instant falls in, in ICT, as `2026-11-02T14:00:00+07:00`
 * (rounded down: an event at 14:59 happened in the 14:00 hour). A string with
 * no zone is read as ICT. Anything that is not a valid instant is null.
 */
export function ictHour(at: unknown): string | null {
  const epochMs = toEpochMs(at);
  return epochMs === null ? null : hourLabel(epochMs);
}

/**
 * An instant as epoch milliseconds: a Date, a finite number, or an ISO-8601
 * string (no zone means ICT). Anything else, and any invalid date, is null.
 * One definition of "an instant" for the redactor and the digest rows.
 */
export function toEpochMs(at: unknown): number | null {
  if (Object.prototype.toString.call(at) === '[object Date]') {
    const time = (at as Date).getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof at === 'number') return Number.isFinite(at) ? at : null;
  if (typeof at !== 'string') return null;
  const parts = ISO_INSTANT.exec(at.trim());
  if (!parts) return null;
  return epochFromParts(
    Number(parts[1]),
    Number(parts[2]),
    Number(parts[3]),
    Number(parts[4] ?? 0),
    Number(parts[5] ?? 0),
    Number(parts[6] ?? 0),
    parts[7],
  );
}

// One regex, three shapes, so the label the first shape writes ("T14:00:00")
// is never read again as a clock time by the third.
const TIME_IN_TEXT =
  /(?<![0-9])(?<y>\d{4})-(?<mo>\d{2})-(?<d>\d{2})[T ](?<h>\d{1,2}):(?<mi>\d{2})(?::(?<s>\d{2})(?:\.\d+)?)?(?: ?(?<z>Z|[+-]\d{2}:?\d{2}))?(?![0-9])|(?<![0-9:.])(?<th>[01]?\d|2[0-3])\.[0-5]\d\s?น\.?|(?<![0-9:.])(?<ch>[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?![0-9:])/g;

type TimeGroups = {
  y?: string;
  mo?: string;
  d?: string;
  h?: string;
  mi?: string;
  s?: string;
  z?: string;
  th?: string;
  ch?: string;
};

// A rounded time is written as a placeholder and put back at the very end, so
// no later pass can read a piece of it ("T14:00:00") as something else, or eat
// the date next to it.
const HOLD_OPEN = String.fromCharCode(0xe000);
const HOLD_CLOSE = String.fromCharCode(0xe001);
const HELD_TIME = /\uE000(\d{1,5})\uE001/g;

function roundTimes(text: string, held: string[]): string {
  return text.replace(TIME_IN_TEXT, (...args: unknown[]) => {
    const g = args[args.length - 1] as TimeGroups;
    let rounded: string;
    if (g.th !== undefined) rounded = `${pad2(Number(g.th))}:00 น.`;
    else if (g.ch !== undefined) rounded = `${pad2(Number(g.ch))}:00`;
    else {
      const epoch = epochFromParts(
        Number(g.y),
        Number(g.mo),
        Number(g.d),
        Number(g.h),
        Number(g.mi),
        Number(g.s ?? 0),
        g.z,
      );
      // An impossible date is not parsed; its hour is kept, its seconds are not.
      rounded =
        epoch === null
          ? `${g.y}-${g.mo}-${g.d}T${pad2(Number(g.h))}:00:00+07:00`
          : hourLabel(epoch);
    }
    held.push(rounded);
    return `${HOLD_OPEN}${held.length - 1}${HOLD_CLOSE}`;
  });
}

function restoreTimes(text: string, held: readonly string[]): string {
  return text.replace(
    HELD_TIME,
    (_m, index: string) => held[Number(index)] ?? '',
  );
}

/* ------------------------------------------------------------------ */
/* Links and attachments                                               */
/* ------------------------------------------------------------------ */

const DATA_URI =
  /data:[a-z]+\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*;base64,[a-z0-9+/=_-]*/gi;
// No left edge on the scheme: a link glued to a digit ("1https://…") is a link.
const URL_WITH_SCHEME = /[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/[^\s<>"'`]+/g;
// A link starts where a token starts: not after a letter or digit, and not
// after one plus "." or "-" ("a-www.", "a.www."). A lone dash or dot before it
// ("see—www.shopee.co.th/…") is punctuation.
const WWW_URL = /(?<![A-Za-z0-9@])(?<![A-Za-z0-9][.-])www\.[^\s<>"'`]+/gi;
// A bare domain is a brand name ("shopee.co.th"); with a path or a query it
// points at one thing, and a query can carry a click id.
const BARE_URL =
  /(?<![A-Za-z0-9@])(?<![A-Za-z0-9][.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{2,5})?(?:\/[^\s<>"'`]*|\?[^\s<>"'`]+)/gi;
// What is left of a link whose front was read as something else: "?x=1&y=2".
const QUERY_STRING =
  /\?[A-Za-z_][\w.[\]-]{0,40}=[^\s&#<>"'`]*(?:&[A-Za-z_][\w.[\]-]{0,40}=[^\s&#<>"'`]*)*/g;
const MEDIA_EXTENSION =
  /\.(?:png|jpe?g|gif|webp|heic|heif|bmp|svg|tiff?|mp4|mov|avi|webm|mkv|pdf)(?:[?#]|$)/i;

function linkMarker(raw: string): string {
  const url = raw.replace(/[.,;:!?)\]}>]+$/, '');
  const marker = MEDIA_EXTENSION.test(url) ? MASK.image : MASK.link;
  return `${marker}${raw.slice(url.length)}`;
}

/** First, before anything can cut into the payload. */
function maskDataUris(text: string): string {
  return text.replace(DATA_URI, MASK.image);
}

function maskUrls(text: string): string {
  return text
    .replace(URL_WITH_SCHEME, linkMarker)
    .replace(WWW_URL, linkMarker)
    .replace(BARE_URL, linkMarker)
    .replace(QUERY_STRING, MASK.link);
}

/* ------------------------------------------------------------------ */
/* Emails                                                              */
/* ------------------------------------------------------------------ */

// ASCII local part and domain: Thai letters glued before the address stay.
const EMAIL =
  /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/* ------------------------------------------------------------------ */
/* Known values                                                        */
/* ------------------------------------------------------------------ */

const MARKER_WORDS = new Set(Object.values(MASK).map((m) => m.slice(1, -1)));

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LATIN_EDGE = String.raw`[A-Za-z0-9\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]`;

type KnownMatcher = { readonly regex: RegExp; readonly mask: string };

function alternation(terms: Iterable<string>): string {
  return [...terms]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
}

/**
 * Digits that read as a phone number: a Thai or Vietnamese number with its
 * leading zero (9 to 11 digits) or with the country code in place of it.
 */
function isPhoneDigits(digits: string): boolean {
  return (
    (digits.startsWith('0') && digits.length >= 9 && digits.length <= 11) ||
    (/^(?:66|84)/.test(digits) && digits.length >= 11 && digits.length <= 12)
  );
}

function numberMatcher(numbers: Set<string>, mask: string): KnownMatcher {
  const patterns = [...numbers].map((digits) =>
    digits.split('').join('[ .-]?'),
  );
  return {
    regex: new RegExp(`(?<![0-9])(?:${patterns.join('|')})(?![0-9])`, 'g'),
    mask,
  };
}

function buildKnownMatchers(
  values: ReadonlyArray<string | null | undefined> | undefined,
): KnownMatcher[] {
  if (!values || values.length === 0) return [];
  const emails = new Set<string>();
  const phones = new Set<string>();
  const numbers = new Set<string>();
  const thai = new Set<string>();
  const latin = new Set<string>();
  const other = new Set<string>();
  const addName = (term: string): void => {
    const key = term.toLowerCase();
    if (term.length < MIN_KNOWN_LENGTH || MARKER_WORDS.has(key)) return;
    if (hasThai(term)) thai.add(term);
    else if (/^[\p{Script=Latin}\p{M}\p{N}\s'’.-]+$/u.test(term)) {
      latin.add(key);
    } else other.add(key);
  };
  let counted = 0;
  for (const raw of values) {
    if (typeof raw !== 'string' || counted >= MAX_KNOWN_VALUES) continue;
    const value = foldText(raw.slice(0, MAX_KNOWN_LENGTH));
    if (value.length < MIN_KNOWN_LENGTH) continue;
    counted += 1;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      emails.add(value.toLowerCase());
      continue;
    }
    const digits = value.replace(/\D/g, '');
    const compact = value.replace(/[\s().+-]/g, '');
    if (
      digits.length >= 7 &&
      digits.length <= 20 &&
      digits.length >= compact.length * 0.7
    ) {
      (isPhoneDigits(digits) ? phones : numbers).add(digits);
      continue;
    }
    addName(value);
    // Words of a name, split at spaces only: an id such as "in-app-user-77"
    // must not turn "app" and "user" into words to remove from every message.
    for (const word of value.split(/[\s,]+/)) addName(word);
  }
  const matchers: KnownMatcher[] = [];
  if (emails.size > 0) {
    matchers.push({
      regex: new RegExp(`(?:${alternation(emails)})`, 'gi'),
      mask: MASK.email,
    });
  }
  if (phones.size > 0) matchers.push(numberMatcher(phones, MASK.phone));
  if (numbers.size > 0) matchers.push(numberMatcher(numbers, MASK.id));
  // Thai has no spaces between words: a known Thai name is removed wherever
  // its letters appear. Latin names need Latin edges, and Thai letters next to
  // one count as an edge ("คุณSomchaiคะ").
  if (thai.size > 0) {
    matchers.push({
      regex: new RegExp(`(?:${alternation(thai)})`, 'giu'),
      mask: MASK.name,
    });
  }
  if (latin.size > 0) {
    matchers.push({
      regex: new RegExp(
        `(?<!${LATIN_EDGE})(?:${alternation(latin)})(?!${LATIN_EDGE})`,
        'giu',
      ),
      mask: MASK.name,
    });
  }
  if (other.size > 0) {
    matchers.push({
      regex: new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}])(?:${alternation(other)})(?![\\p{L}\\p{M}\\p{N}])`,
        'giu',
      ),
      mask: MASK.name,
    });
  }
  return matchers;
}

/* ------------------------------------------------------------------ */
/* Identifiers by shape                                                */
/* ------------------------------------------------------------------ */

const UUID =
  /(?<![0-9A-Za-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/gi;
// No left edge: "lineIdU4af…" and Thai text before the id are common.
const LINE_USER_ID = /U[0-9a-f]{32}(?![0-9a-f])/gi;
// Colon form has no edge: "MAC:aa:bb:…" and "…ffMr." are both addresses. Dash
// form keeps one, or a date and time ("2026-11-02-14-32-15") would match.
const MAC_ADDRESS =
  /(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?<![0-9A-Za-z-])(?:[0-9a-f]{2}-){5}[0-9a-f]{2}(?![0-9A-Za-z-])/gi;
// ObjectIds (24) and anything longer: hashes, session and device ids.
const LONG_HEX = /[0-9a-f]{24,}/gi;
const HEX_COLON_RUN = /[0-9a-f:]{3,}/gi;
const IPV4 =
  /(?<![0-9.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![0-9]|\.\d)/g;

function isIpv6(candidate: string): boolean {
  if (!candidate.includes(':') || candidate.includes(':::')) return false;
  const halves = candidate.split('::');
  if (halves.length > 2) return false;
  const groups = (side: string | undefined): string[] =>
    side === undefined || side === '' ? [] : side.split(':');
  const all = [...groups(halves[0]), ...groups(halves[1])];
  if (all.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return false;
  // Eight groups, or a "::" that stands for the missing ones. A time of day
  // ("14:32:15") is neither.
  return halves.length === 1
    ? all.length === 8
    : all.length >= 2 && all.length <= 7;
}

function maskIpv6(text: string): string {
  return text.replace(HEX_COLON_RUN, (run) => {
    let core = run;
    let lead = '';
    let tail = '';
    if (core.startsWith(':') && !core.startsWith('::')) {
      lead = ':';
      core = core.slice(1);
    }
    if (core.endsWith(':') && !core.endsWith('::')) {
      tail = ':';
      core = core.slice(0, -1);
    }
    if (isIpv6(core)) return `${lead}${MASK.id}${tail}`;
    // Hex letters or a digit glued to an end ("dead2001:db8::1", "…:73340")
    // make a first or last group of five or more: keep up to four characters
    // of it, and leave the glued ones where they are.
    const firstColon = core.indexOf(':');
    const lastColon = core.lastIndexOf(':');
    const starts =
      firstColon > 4 ? [1, 2, 3, 4].map((keep) => firstColon - keep) : [0];
    const lastLength = core.length - lastColon - 1;
    const ends =
      lastLength > 4
        ? [1, 2, 3, 4].map((keep) => lastColon + 1 + keep)
        : [core.length];
    for (const start of starts) {
      for (const end of ends) {
        if (start >= end || (start === 0 && end === core.length)) continue;
        if (isIpv6(core.slice(start, end))) {
          return `${lead}${core.slice(0, start)}${MASK.id}${core.slice(end)}${tail}`;
        }
      }
    }
    return run;
  });
}

// IPv6 before MAC: six pairs inside a real IPv6 address are not a MAC address.
function maskIdentifiers(text: string): string {
  return maskIpv6(text.replace(UUID, MASK.id).replace(LINE_USER_ID, MASK.id))
    .replace(MAC_ADDRESS, MASK.id)
    .replace(LONG_HEX, MASK.id)
    .replace(IPV4, MASK.id);
}

/* ------------------------------------------------------------------ */
/* Values named by a label                                             */
/* ------------------------------------------------------------------ */

const DIGIT_RUN = String.raw`\d(?:[ .-]?\d){5,39}`;
const BANK_NAMES_ASCII = [
  String.raw`kasikorn(?:\s*bank)?`,
  'kbank',
  'k-bank',
  'scb',
  String.raw`siam\s+commercial(?:\s+bank)?`,
  String.raw`bangkok\s+bank`,
  'bbl',
  String.raw`krungthai(?:\s+bank)?`,
  'ktb',
  'krungsri',
  String.raw`bank\s+of\s+ayudhya`,
  'bay',
  String.raw`ttb(?:\s+bank)?`,
  'tmbthanachart',
  'tmb',
  'thanachart',
  String.raw`government\s+savings\s+bank`,
  'gsb',
  'uob',
  String.raw`cimb(?:\s+thai)?`,
  'tisco',
  String.raw`kiatnakin(?:\s+phatra)?`,
  'kkp',
  String.raw`lh\s*bank`,
  'baac',
  'ghb',
  'icbc',
  'vietcombank',
  'vcb',
  'techcombank',
  'bidv',
  'vietinbank',
  'agribank',
  'mbbank',
  'sacombank',
  'vpbank',
  'tpbank',
].join('|');
const BANK_NAMES_THAI = [
  'กสิกร(?:ไทย)?',
  'ไทยพาณิชย์',
  'กรุงเทพ',
  'กรุงไทย',
  'ทหารไทยธนชาต',
  'ธนชาต',
  'กรุงศรี(?:อยุธยา)?',
  'ออมสิน',
  'ซีไอเอ็มบี',
  'ยูโอบี',
  'ทิสโก้',
  'เกียรตินาคิน',
  'อาคารสงเคราะห์',
  'ไอซีบีซี',
].join('|');
const BANK_WORDS = String.raw`(?:\s*(?:bank|account|acct|a\/c|no\.?|number|บัญชี|เลขบัญชี|เลขที่|หมายเลข)){0,3}\s*[:#.-]?\s*`;
// The bank and its digits go together: either alone says little, both name an account.
const BANK_WITH_DIGITS = new RegExp(
  String.raw`(?:ธนาคาร\s*)?(?:(?<![A-Za-z])(?:${BANK_NAMES_ASCII})(?![A-Za-z])|${BANK_NAMES_THAI})${BANK_WORDS}${DIGIT_RUN}`,
  'gi',
);
const GENERIC_BANK_WITH_DIGITS = new RegExp(
  String.raw`ธนาคาร${BANK_WORDS}${DIGIT_RUN}`,
  'gi',
);
const PROMPTPAY = new RegExp(
  String.raw`(?:prompt\s*pay|พร้อมเพย์)(?:\s*(?:id|no\.?|number|เบอร์|หมายเลข|เลขที่))?\s*[:#.-]?\s*\+?${DIGIT_RUN}`,
  'gi',
);
// "account no. 123…": the label stays, the digits go.
const ACCOUNT_LABEL = new RegExp(
  String.raw`((?<![A-Za-z])(?:account|acct|acc|a\/c|เลขที่บัญชี|เลขบัญชี|หมายเลขบัญชี|บัญชี)(?:\s*(?:no\.?|number|num\.?|#|หมายเลข|เลขที่))?)(\s*[:#.-]?\s*)${DIGIT_RUN}`,
  'gi',
);

const ORDER_LABELS = [
  String.raw`order(?:\s*(?:no\.?|number|num\.?|id|#|ref))?`,
  String.raw`invoice(?:\s*(?:no\.?|number|num\.?|id|#))?`,
  String.raw`transaction(?:\s*(?:no\.?|number|id|ref))?`,
  String.raw`txn(?:\s*(?:no\.?|id))?`,
  String.raw`tracking(?:\s*(?:no\.?|number|id|code))?`,
  String.raw`receipt(?:\s*(?:no\.?|number|id))?`,
  String.raw`click[\s_-]*id`,
  String.raw`aff[_-]?sub\d*`,
  String.raw`sub[_-]?id`,
  String.raw`ref(?:erence)?\s*(?:no\.?|number|id|#)`,
  'หมายเลขคำสั่งซื้อ',
  'เลขที่คำสั่งซื้อ',
  'รหัสคำสั่งซื้อ',
  'รหัสสั่งซื้อ',
  'หมายเลขพัสดุ',
  'เลขที่ใบเสร็จ',
  'เลขใบเสร็จ',
  'หมายเลขอ้างอิง',
  'รหัสอ้างอิง',
  'เลขอ้างอิง',
  'หมายเลขธุรกรรม',
  'รหัสธุรกรรม',
  'เลขออเดอร์',
  'เลขพัสดุ',
  'คำสั่งซื้อ',
  'ออเดอร์',
].join('|');
// The token must hold a digit: "order status" and "order delivered" are words.
const ORDER_LABEL = new RegExp(
  String.raw`((?<![A-Za-z])(?:${ORDER_LABELS}))(\s*[:#=.-]*\s*)(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9][A-Za-z0-9_-]{4,39}`,
  'gi',
);
const DEVICE_LABEL = new RegExp(
  String.raw`((?<![A-Za-z])(?:imei|meid|udid|idfa|idfv|gaid|aaid|advertising\s*id|ad\s*id|device\s*id|serial(?:\s*(?:no\.?|number))?|s\/n|mac\s*address))(\s*[:#=.-]*\s*)(?=[A-Za-z0-9:._-]*\d)[A-Za-z0-9][A-Za-z0-9:._-]{3,63}`,
  'gi',
);
// A passport, a licence and a tax id are national-ID class: masked like one.
const GOV_ID_LABEL = new RegExp(
  String.raw`((?<![A-Za-z])(?:passport|พาสปอร์ต|หนังสือเดินทาง|ใบขับขี่|driver(?:['’]s)?\s*licen[sc]e|tax\s*id|เลขประจำตัวผู้เสียภาษี)(?:\s*(?:no\.?|number|num\.?|เลขที่|หมายเลข))?)(\s*[:#=.-]*\s*)(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{4,19}`,
  'gi',
);
// The handle a customer chose ("Line ID ของผมคือ somchai.99") names them as
// surely as a phone number. A word after the label ("line id please") is not one.
const LINE_HANDLE = new RegExp(
  String.raw`((?<![A-Za-z])(?:line\s*id|id\s*line|ไลน์\s*ไอดี|ไอดี\s*ไลน์)(?:\s*(?:ของผม|ของฉัน|ของหนู|ของเรา|คือ|is|[:=]))*\s*)@?([A-Za-z0-9._-]{4,30})`,
  'gi',
);
// "@somchai99": a handle on LINE, Instagram or Telegram. An email was masked
// before this runs, and an "@" in the middle of a word is not one. A handle
// starts with a letter: "@.081-234-5678" is a phone number, and eating its
// first digits here would leave the rest behind.
const AT_HANDLE = /(?<![A-Za-z0-9@._%+'-])@[A-Za-z_][A-Za-z0-9._]{2,29}/g;

function maskLabelled(text: string): string {
  return text
    .replace(PROMPTPAY, MASK.bank)
    .replace(BANK_WITH_DIGITS, MASK.bank)
    .replace(GENERIC_BANK_WITH_DIGITS, MASK.bank)
    .replace(ACCOUNT_LABEL, `$1$2${MASK.bank}`)
    .replace(ORDER_LABEL, `$1$2${MASK.order}`)
    .replace(DEVICE_LABEL, `$1$2${MASK.id}`)
    .replace(GOV_ID_LABEL, `$1$2${MASK.id}`)
    .replace(LINE_HANDLE, (match, label: string, handle: string) =>
      STOP_WORDS.has(handle.toLowerCase()) ? match : `${label}${MASK.id}`,
    )
    .replace(AT_HANDLE, MASK.id);
}

/* ------------------------------------------------------------------ */
/* Names                                                               */
/* ------------------------------------------------------------------ */

const STOP_WORDS = new Set([
  'and',
  'but',
  'or',
  'i',
  'im',
  "i'm",
  'my',
  'the',
  'a',
  'an',
  'is',
  'was',
  'are',
  'were',
  'am',
  'have',
  'has',
  'had',
  'can',
  'could',
  'need',
  'want',
  'please',
  'thanks',
  'thank',
  'hi',
  'hello',
  'from',
  'at',
  'in',
  'on',
  'for',
  'to',
  'with',
  'about',
  'call',
  'phone',
  'email',
  'line',
  'id',
  'order',
  'no',
  'not',
  'who',
  'that',
  'this',
  'it',
  'we',
  'you',
  'he',
  'she',
  'they',
  'so',
  'because',
  'when',
  'if',
  'then',
  'also',
  'just',
  'still',
  'never',
  'got',
  'get',
  'did',
  'do',
  'does',
  'will',
  'would',
  'should',
  'ordered',
  'bought',
  'paid',
  'sent',
  'received',
  'said',
  'told',
  'called',
  'wrote',
  'asked',
]);
// Longest first: "นะคะ" must be read before "คะ".
const THAI_PARTICLE_TAILS = [
  'นะครับ',
  'นะค่ะ',
  'ครับผม',
  'นะคะ',
  'ค่ะ',
  'คะ',
  'ค่า',
  'ครับ',
  'นะ',
  'จ้ะ',
  'จ้า',
  'จ๊ะ',
  'ด้วย',
  'เลย',
];
const THAI_PARTICLES = new Set(THAI_PARTICLE_TAILS);

function particleTail(token: string): string | null {
  for (const tail of THAI_PARTICLE_TAILS) {
    if (token.endsWith(tail)) return tail;
  }
  return null;
}

const NAME_TOKEN = /^\p{L}[\p{L}\p{M}\p{N}_'’-]*/u;

/**
 * How many characters of `rest` are a name: up to `maxTokens` words, one space
 * apart, stopping at a word that cannot be part of a name (a stop word, a Thai
 * particle) and before a Thai particle glued to the end of a word.
 */
function readNameTokens(
  rest: string,
  maxTokens: number,
  requireCapital: boolean,
): number {
  let consumed = 0;
  let cursor = 0;
  for (let count = 0; count < maxTokens; count += 1) {
    const match = NAME_TOKEN.exec(rest.slice(cursor));
    if (!match) break;
    let token = match[0];
    if (STOP_WORDS.has(token.toLowerCase()) || THAI_PARTICLES.has(token)) break;
    // "aSPXTH012345678901" is a code the later passes mask whole: a name cue
    // that cut into it would leave the rest of its digits.
    if (/\d{4}/.test(token)) break;
    if (requireCapital && !/^\p{Lu}/u.test(token)) break;
    let last = false;
    const tail = particleTail(token);
    if (tail && token.length > tail.length) {
      token = token.slice(0, token.length - tail.length);
      last = true;
    }
    const cap = hasThai(token) ? MAX_THAI_NAME_TOKEN : MAX_NAME_TOKEN;
    if (token.length > cap) {
      token = token.slice(0, cap);
      last = true;
    }
    consumed = cursor + token.length;
    if (last || rest[consumed] !== ' ') break;
    cursor = consumed + 1;
  }
  return consumed;
}

function maskNamesWith(
  text: string,
  pattern: RegExp,
  options: { includeMatch: boolean; requireCapital: boolean },
): string {
  let out = '';
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start < cursor) continue;
    const end = start + match[0].length;
    const maxTokens = hasThai(match[0]) ? 2 : 3;
    const taken = readNameTokens(
      text.slice(end),
      maxTokens,
      options.requireCapital,
    );
    if (taken === 0) continue;
    out += text.slice(cursor, options.includeMatch ? start : end) + MASK.name;
    cursor = end + taken;
  }
  return out + text.slice(cursor);
}

const NOT_A_PERSON_THAI = String.raw`(?!เสียง|เรื่อง|ร้าน|สินค้า|แอป|แบรนด์|เว็บ|โปร|สาขา|รุ่น|โดเมน|บริษัท|โครงการ|เกม|เพจ|แคมเปญ|ผลิตภัณฑ์|ไฟล์|หัวข้อ|เมนู|ออเดอร์|คำสั่ง)`;
const CUE_SEPARATOR = String.raw`(?:\s*(?:is|are|[:=]|-)\s*|\s+)?`;
const NAME_CUE = new RegExp(
  String.raw`(?:(?<![\p{L}\p{N}])(?:my\s+name(?:\s+is|['’]s)?(?![\p{L}\p{M}])|(?:full|first|last|nick|user|display|screen|sur)\s*name(?![\p{L}\p{M}])|account\s+(?:holder|name)(?![\p{L}\p{M}])|holder\s+name(?![\p{L}\p{M}])|recipient(?:\s+name)?(?![\p{L}\p{M}])|name(?:\s+is|\s*[:=]))|ชื่อเล่น|ชื่อจริง|ชื่อ-?นามสกุล|ชื่อและนามสกุล|ชื่อ\s?นามสกุล|นามสกุล|ชื่อบัญชี|ชื่อผู้รับ|ชื่อผู้ใช้|ชื่อ${NOT_A_PERSON_THAI})${CUE_SEPARATOR}`,
  'giu',
);
const EN_TITLE =
  /(?<![\p{L}\p{N}])(?:Mr|Mrs|Ms|Miss|Mx|Dr|Khun|MR|MRS|MS|MISS|DR|KHUN)\.?\s+/gu;
const TH_TITLE = new RegExp(
  String.raw`(?:นางสาว|น\.ส\.|นส\.|นาง|นาย)(?!ก|ทุน|หน้า|จ้าง|แบบ|ฟ้า|งาม|พยาบาล|รำ|เอก|ใน|ท้าย|อำเภอ|ตำรวจ|ทหาร|แพทย์|ไทย) ?`,
  'gu',
);

function maskNames(text: string): string {
  let out = maskNamesWith(text, NAME_CUE, {
    includeMatch: false,
    requireCapital: false,
  });
  out = maskNamesWith(out, EN_TITLE, {
    includeMatch: true,
    requireCapital: true,
  });
  return maskNamesWith(out, TH_TITLE, {
    includeMatch: true,
    requireCapital: false,
  });
}

/* ------------------------------------------------------------------ */
/* Addresses                                                           */
/* ------------------------------------------------------------------ */

const ADDRESS_TRIGGER = new RegExp(
  String.raw`บ้านเลขที่|หมู่ที่|หมู่บ้าน|ซอย|ถนน|ตำบล|แขวง|อำเภอ|จังหวัด|รหัสไปรษณีย์|(?<![A-Za-z])(?:soi|moo|road|rd|tambon|tumbon|amphoe|khwaeng|khet|changwat|postal\s*code|zip\s*code)(?![A-Za-z])|(?<![0-9/.-])(\d{1,4})\/(\d{1,4})(?![0-9/]|[.-]\d)`,
  'giu',
);

/**
 * "5/11" is a date; "99/9" and "123/45" are house numbers. A pair beside a
 * dash or a dot and more digits ("081-234-5678/089-876-5432") is two phone
 * numbers, never an address: the trigger above refuses it.
 */
function isDayAndMonth(first: string, second: string): boolean {
  return Number(first) <= 31 && Number(second) <= 12;
}

function addressEnd(text: string, triggerEnd: number): number {
  const postal = /(?<![0-9])\d{5}(?![0-9])/.exec(
    text.slice(triggerEnd, triggerEnd + ADDRESS_WINDOW),
  );
  if (postal) return triggerEnd + postal.index + postal[0].length;
  // No postal code: the rest of the trigger's word and up to two more words.
  let end =
    triggerEnd +
    (/^[^\s,;]*/.exec(text.slice(triggerEnd)) as RegExpExecArray)[0].length;
  for (let extra = 0; extra < 2; extra += 1) {
    const next = /^ ([^\s]+)/.exec(text.slice(end));
    if (!next) break;
    const word = next[1].replace(/[,;.]+$/, '');
    if (
      word === '' ||
      STOP_WORDS.has(word.toLowerCase()) ||
      THAI_PARTICLES.has(word)
    ) {
      break;
    }
    end += 1 + word.length;
  }
  return end;
}

function maskAddresses(text: string): string {
  let out = '';
  let cursor = 0;
  for (const match of text.matchAll(ADDRESS_TRIGGER)) {
    const start = match.index ?? 0;
    if (start < cursor) continue;
    if (match[1] !== undefined && isDayAndMonth(match[1], match[2])) continue;
    out += text.slice(cursor, start) + MASK.address;
    cursor = addressEnd(text, start + match[0].length);
  }
  return out + text.slice(cursor);
}

/* ------------------------------------------------------------------ */
/* Numbers by shape                                                    */
/* ------------------------------------------------------------------ */

const BRACKETED_PREFIX = /\((\d{2,4})\)(?=\s?\d)/g;
// "+66 (0)81 234 5678": the (0) is the trunk digit the country code replaces.
const TRUNK_ZERO = /(\+\d{1,3}) ?\(0\) ?(?=\d)/g;
// Up to 40 digits, so a list of numbers is one run and never cut inside one.
// The optional tail is the rest of a code the digits end in ("…7TABCDE"): it
// goes with them when they are masked.
const DIGIT_CLUSTER =
  /(?<![0-9])(\+?)(\d(?:[ .-]?\d){6,39})(?![0-9])([A-Za-z][A-Za-z0-9_-]*)?/g;
const LOCAL_PHONE_SHAPE = /^\d{3}[ .-]\d{4}$/;
const DATE_SHAPE = /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[-.]\d{1,2}[-.]\d{2,4})$/;
const DECIMAL_SHAPE = /^\d+\.\d{1,2}$/;
const BANK_GROUPING =
  /^(?:\d{3}[ .-]\d[ .-]\d{5}[ .-]\d|\d{3}[ .-]\d{6}[ .-]\d|\d{4}[ .-]\d{4}[ .-]\d{4}[ .-]\d{1,4})$/;

function classifyCluster(
  run: string,
  hasPlus: boolean,
  before: string,
  after: string,
): string | null {
  if (DATE_SHAPE.test(run) || DECIMAL_SHAPE.test(run)) return null;
  const digits = run.replace(/\D/g, '');
  const count = digits.length;
  if (BANK_GROUPING.test(run)) return MASK.bank;
  // "123-4567": a number with no area code. Seven digits with no such
  // grouping stay (an amount, a count).
  if (LOCAL_PHONE_SHAPE.test(run)) return MASK.phone;
  const phoneShaped =
    (hasPlus && count >= 8 && count <= 15) || isPhoneDigits(digits);
  // Unbroken digits glued to Latin letters ("SHP1234567890") belong to a code,
  // which the order-like pass masks; "tel0812345678" is still a phone. Digits
  // with a separator in them ("9.081.234.5678order") are no token that pass can
  // read, so they are judged here whatever stands beside them.
  const glued = /[A-Za-z]/.test(before) || /[A-Za-z]/.test(after);
  if (glued && !/\D/.test(run)) {
    return phoneShaped ? MASK.phone : null;
  }
  if (phoneShaped) return MASK.phone;
  if (count === 13) return MASK.id;
  if (count >= 10 && count <= 12) return MASK.bank;
  if (count >= 14) return MASK.order;
  if (count >= 8) return MASK.id;
  return null;
}

function maskDigitClusters(text: string): string {
  return text
    .replace(TRUNK_ZERO, '$1 ')
    .replace(BRACKETED_PREFIX, '$1')
    .replace(
      DIGIT_CLUSTER,
      (
        match,
        plus: string,
        run: string,
        tail: string | undefined,
        offset: number,
        whole: string,
      ) => {
        const digitsEnd = offset + match.length - (tail ?? '').length;
        return (
          classifyCluster(
            run,
            plus === '+',
            whole[offset - 1] ?? '',
            whole[digitsEnd] ?? '',
          ) ?? match
        );
      },
    );
}

/* ------------------------------------------------------------------ */
/* Order-like tokens                                                   */
/* ------------------------------------------------------------------ */

const ALNUM_RUN =
  /(#?)(?<![A-Za-z0-9])([A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*)(?![A-Za-z0-9])/g;
const DATE_LIKE_RUN = /^\d{4}-\d{1,2}-\d{1,2}(?:T\d{1,2})?$/;
const ORDER_PREFIX =
  /^(?:SHP|LAZ|LZD|TIK|TTS|ORD|INV|TXN|TRX|SPX|SPXTH)[-_]?\d{4,}$/i;

/**
 * A run of letters and digits that is a code: 10 or more characters with 4 or
 * more digits (a Shopee order number), 8 or more digits, or a known order
 * prefix. Words, versions ("1.0.12", "iOS18") and models ("SM-A546E") are
 * shorter or hold fewer digits.
 */
function isOrderLike(run: string): boolean {
  if (DATE_LIKE_RUN.test(run)) return false;
  if (ORDER_PREFIX.test(run)) return true;
  const characters = run.replace(/[-_]/g, '');
  const digits = characters.replace(/\D/g, '').length;
  return digits >= 8 || (characters.length >= 10 && digits >= 4);
}

function maskOrderLikeTokens(text: string): string {
  return text.replace(ALNUM_RUN, (match, _hash: string, run: string) =>
    isOrderLike(run) ? MASK.order : match,
  );
}

/* ------------------------------------------------------------------ */
/* Length                                                              */
/* ------------------------------------------------------------------ */

function clampLength(requested: number | undefined): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) {
    return DIGEST_MESSAGE_MAX_CHARS;
  }
  return Math.min(Math.max(Math.floor(requested), 1), MAX_LENGTH_CEILING);
}

function cutAfterRedaction(
  text: string,
  maxLength: number,
  inputWasCut: boolean,
): string {
  if (text.length <= maxLength && !inputWasCut) return text;
  let out = text;
  if (text.length > maxLength) {
    out = text.slice(0, maxLength);
    const lastSpace = out.lastIndexOf(' ');
    if (lastSpace > 0 && lastSpace >= maxLength - 60)
      out = out.slice(0, lastSpace);
  }
  // Never end inside a marker: "[ema…".
  return `${out.replace(/\[[a-z]*$/, '').trimEnd()}…`;
}

/** After an input cut the last word is half a token: drop the end. */
function dropCutTail(text: string): string {
  const lastSpace = text.lastIndexOf(' ');
  if (lastSpace >= text.length - INPUT_CUT_MARGIN && lastSpace > 0) {
    return text.slice(0, lastSpace);
  }
  return text.slice(0, Math.max(0, text.length - INPUT_CUT_MARGIN));
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * Masking rounds, at most. One pass can change what the edge of another sees
 * ("203.0.113.42www.ID": once the address is a marker, "www." starts a link),
 * so the passes run again until the text stops changing. Each round only
 * replaces personal data with a marker, so it settles in two or three.
 */
const MAX_ROUNDS = 4;

/** One ordered run of every mask. */
function maskRound(input: string, known: readonly KnownMatcher[]): string {
  // The most rigid shapes first (an email, an id), then links: a scheme regex
  // reads "Example.COMhttp://" as one scheme and would cut into the address.
  let text = maskDataUris(input);
  text = text.replace(EMAIL, MASK.email);
  text = maskIdentifiers(text);
  text = maskUrls(text);
  for (const matcher of known) text = text.replace(matcher.regex, matcher.mask);
  const held: string[] = [];
  text = roundTimes(text, held);
  text = maskLabelled(text);
  text = maskNames(text);
  text = maskAddresses(text);
  text = maskDigitClusters(text);
  text = maskOrderLikeTokens(text);
  // A known name and a title or a cue can both mark one name: say it once.
  text = text.replace(/\[name\](?: ?\[name\])+/g, MASK.name);
  text = restoreTimes(text, held);
  return text.replace(/ {2,}/g, ' ').trim();
}

/**
 * Customer text as it may appear in a digest row: personal data masked, time
 * rounded, links removed, whitespace collapsed, cut to `maxLength` after the
 * masking. Anything that is not text returns an empty string.
 */
export function redactDigestText(
  input: unknown,
  options: DigestTextOptions = {},
): string {
  if (typeof input !== 'string' || input === '') return '';
  const maxLength = clampLength(options.maxLength);
  const inputWasCut = input.length > MAX_INPUT_CHARS;
  let text = foldText(inputWasCut ? input.slice(0, MAX_INPUT_CHARS) : input);
  if (inputWasCut) text = dropCutTail(text);

  const known = buildKnownMatchers(options.known);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const next = maskRound(text, known);
    if (next === text) break;
    text = next;
  }

  return cutAfterRedaction(text, maxLength, inputWasCut);
}
