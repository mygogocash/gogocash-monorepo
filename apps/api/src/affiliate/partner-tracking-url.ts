import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

import { isImpactAccountClickUrl } from 'src/impact/impact-tracking-link';

import {
  isAccesstradeTrackingLink,
  isTrustedImpactTrackingLink,
  isTrustedInvolveTrackingLink,
  isTrustedOptimiseTrackingLink,
} from './tracking-link-authority';

/**
 * #4938 (founder decision D12, 25 Oct 2026): a partner tracking link reaches a
 * member only through GoGoCash's own minting, never through a link an admin
 * types. Every free-text admin link field refuses one with this rule.
 *
 * A partner tracking link is one the four partner networks mint or document as
 * their own redirect (Involve, AccessTrade, Optimise, Impact): a host in
 * PARTNER_TRACKING_HOSTS (@gogocash/contracts) or a subdomain of one, a host
 * ops added through the `*_TRACKING_HOSTS` settings, or our Impact account's
 * click path on any host. These are the predicates the mint trusts, so a host
 * the mint trusts can never be typed into a banner.
 *
 * The value is read the way a member's device could open it:
 * - as written, and with https:// in front when it has no scheme
 *   (`invl.me/x`, `//invl.me/x`);
 * - after another app's scheme, as the same address over https: the app hands
 *   any `<scheme>://` link to the phone (expo-router calls Linking.openURL),
 *   and a browser app opens `googlechrome://invl.me/x` or
 *   `x-safari-https://invl.me/x` at invl.me/x;
 * - without a user:password@ part, and, as a URL parser reads it, without any
 *   ASCII tab or newline and without a character up to U+0020 at either end
 *   (a leading U+0001 does not hide `//invl.me/x`, #5143);
 * - after up to three rounds of %-decoding;
 * - inside each query key and value, whatever the scheme (a redirect or an SMS
 *   body wrapping the link, or a redirect service that takes the link as its
 *   whole query: `https://href.li/?https://invl.me/x` holds it in a key, #5143).
 *   There only a text written as a link counts: one with a scheme or two
 *   leading slashes. A bare host (`utm_source=impact.com`) is not a link, and
 *   no redirect follows it;
 * - inside the fallback of an Android intent link
 *   (`intent://...#Intent;S.browser_fallback_url=<link>;end`), which a browser
 *   opens when it cannot open the app (#5143). It is read like a query value.
 * An in-app path (`/brand`) or destination key (`quest`, `shop:<id>`) is never
 * a partner link. A value longer than 4096 characters, or with more than 16
 * distinct links inside it (in query keys, query values and intent fallbacks),
 * is refused unread, so the work for a value is bounded by those two limits and
 * not by what is packed into it. A short link or redirect service that hides
 * the partner host is not followed: that would mean fetching the link while the
 * admin saves.
 */

/** The 400 message after the field name, for every refused field. */
export const PARTNER_TRACKING_URL_REFUSAL =
  "is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

/**
 * The longest value the rule reads. Reading a value costs at most about 5 ms of
 * CPU per KB (measured 11 Nov 2026 on an Apple-silicon laptop; the worst value
 * is a short one holding 16 tiny links, and a longer one is refused in about
 * 0.1 ms), so a longer value is refused unread. Before #5143 this said about
 * 8.5 ms per KB, but the worst value cost about 30: every query value was read
 * again for each candidate link of each decoding of the value. It is twice the
 * 2048 limit of the link fields and above the 2084 that `@IsUrl` allows, so it
 * never refuses a value a field accepts; on the sponsor destination, which has
 * no DTO, it is the only limit.
 */
const MAX_CHECKED_LENGTH = 4096;

/** The 400 message after the field name, for a value too long to read. */
const TOO_LONG_TO_CHECK = `is longer than ${MAX_CHECKED_LENGTH} characters, too long to check for a partner tracking link.`;

/**
 * The most distinct links the rule reads inside one value: those written in its
 * query keys, query values and intent fallbacks, counted once however many keys
 * or decodings of the value carry them. One more refuses the value unread, like
 * one over 4096 characters, so the work for a value does not grow with what is
 * packed into it (each link read asks the partner predicates five questions).
 * Ignoring the extra links instead would let a partner link hide behind sixteen
 * decoys. A real link holds one or two: a redirect's target, a share link, a
 * tracking tag.
 */
const MAX_LINKS_IN_VALUE = 16;

/** The 400 message after the field name, for a value with more links than the rule reads. */
const TOO_MANY_LINKS_TO_CHECK = `carries more than ${MAX_LINKS_IN_VALUE} links inside it, too many to check for a partner tracking link.`;

/** Extra %-decoding rounds, so a link encoded more than once is still seen (the Shop now rule also uses three). */
const DECODE_ROUNDS = 3;

/**
 * A scheme followed by `//`: expo-router's test for a link it hands to the
 * phone instead of routing it inside the app (`hasUrlProtocolPrefix`).
 */
const SCHEME_AND_SLASHES = /^[\w+.-]+:\/\//;

/** `http://` or `https://`: already read as written. */
const WEB_SCHEME_AND_SLASHES = /^https?:\/\/$/i;

/**
 * A query text written as a link: a scheme (`https:`, `googlechrome:`) or two
 * leading slashes (a browser reads `\` as `/`, as the Shop now rule notes).
 */
const WRITTEN_AS_LINK = /^(?:[\w+.-]+:|[\\/]{2})/;

/** An Android intent link's fallback: `#Intent;...;S.browser_fallback_url=<link>;end`. */
const INTENT_FALLBACK = /S\.browser_fallback_url=([^;]*)/gi;

/** Any space `trim()` drops (a Unicode space as well as ASCII ones). */
const UNICODE_SPACE = /\s/;

/** Decodes only well-formed ASCII escapes, so one stray `%` (`50%-off`) cannot stop the rest being read. */
function decodeAsciiEscapes(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return code < 0x80 ? String.fromCharCode(code) : escape;
  });
}

/** Whether the character at `index` is one a URL parser drops at the ends of a link (U+0000 to U+0020) or that `trim()` drops. */
function isEdgeCharacter(text: string, index: number): boolean {
  return text.charCodeAt(index) <= 0x20 || UNICODE_SPACE.test(text[index]);
}

/** The text without edge characters at either end, in any mix (a control character after a no-break space too). */
function withoutEdgeCharacters(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isEdgeCharacter(text, start)) start += 1;
  while (end > start && isEdgeCharacter(text, end - 1)) end -= 1;
  return text.slice(start, end);
}

/**
 * The text as a URL parser reads it: no ASCII tab or newline anywhere, and no
 * character up to U+0020 (or Unicode space) at either end.
 */
function asParsed(text: string): string {
  return withoutEdgeCharacters(text.replace(/[\t\n\r]/g, ''));
}

/** The text and each further decoding of it. */
function decodedForms(text: string): string[] {
  const forms = [asParsed(text)];
  let current = forms[0];
  for (let round = 0; round < DECODE_ROUNDS; round += 1) {
    const next = asParsed(decodeAsciiEscapes(current));
    if (next === current) break;
    forms.push(next);
    current = next;
  }
  return forms;
}

/**
 * Every link a device could open from `text`, in any scheme: as written; with
 * https:// in front; and, after another app's `<scheme>://`, the same address
 * over https. One leading slash is an in-app path, so it gets no prefix;
 * `//host` does, because a browser reads it as a web link.
 */
function linksOf(text: string): URL[] {
  if (!text) return [];
  const candidates = /^\/(?![\\/])/.test(text)
    ? [text]
    : [text, `https://${text}`];
  const scheme = SCHEME_AND_SLASHES.exec(text);
  if (scheme && !WEB_SCHEME_AND_SLASHES.test(scheme[0])) {
    candidates.push(`https://${text.slice(scheme[0].length)}`);
  }
  const links: URL[] = [];
  for (const candidate of candidates) {
    try {
      links.push(new URL(candidate));
    } catch {
      // Not a link written this way.
    }
  }
  return links;
}

/**
 * Only a web link can name a partner host. The partner predicates refuse a
 * link with user:password@, so they are asked without it.
 */
function namesPartnerTrackingLink(url: URL): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  const bare = new URL(url.href);
  bare.username = '';
  bare.password = '';
  const link = bare.href;
  return (
    isTrustedInvolveTrackingLink(link) ||
    isAccesstradeTrackingLink(link) ||
    isTrustedImpactTrackingLink(link) ||
    isImpactAccountClickUrl(link) ||
    isTrustedOptimiseTrackingLink(link)
  );
}

/** What the reading of one value has covered so far. */
type Reading = {
  /**
   * The distinct links the value holds in its query keys, query values and
   * intent fallbacks, in the order met, waiting to be read: each decoding of
   * such a text that is written as a link. A link is one however many keys or
   * decodings of the value carry it. At most MAX_LINKS_IN_VALUE.
   */
  readonly links: Set<string>;
  /** Set when the value held one link more than the rule reads. */
  tooManyLinks: boolean;
};

/**
 * Notes the links in a query key, query value or intent fallback, to read
 * later. Only a decoding written as a link can hold a partner link. The link
 * after the last one the value may hold refuses the value (`tooManyLinks`),
 * whatever it is.
 */
function noteQueryText(text: string, reading: Reading): void {
  for (const form of decodedForms(text)) {
    if (!WRITTEN_AS_LINK.test(form) || reading.links.has(form)) continue;
    if (reading.links.size === MAX_LINKS_IN_VALUE) {
      reading.tooManyLinks = true;
      return;
    }
    reading.links.add(form);
  }
}

/**
 * Whether one decoding of a value is refused: a link in it is a partner link,
 * or it holds more links than the rule reads. Its query keys and values, and
 * the fallback of an intent link, are only noted here. A link already read from
 * a query (`inQuery`) has its own query left unread: a redirect two deep is not
 * followed.
 */
function formIsRefused(
  form: string,
  inQuery: boolean,
  reading: Reading,
): boolean {
  for (const url of linksOf(form)) {
    if (namesPartnerTrackingLink(url)) return true;
    if (inQuery) continue;
    for (const [key, value] of url.searchParams) {
      noteQueryText(key, reading);
      noteQueryText(value, reading);
      if (reading.tooManyLinks) return true;
    }
  }
  for (const match of form.matchAll(INTENT_FALLBACK)) {
    noteQueryText(match[1], reading);
    if (reading.tooManyLinks) return true;
  }
  return false;
}

/**
 * Whether reading the links noted so far, and any they note in turn, refuses
 * the value. An intent link read here may name a fallback, and a set visits
 * what is added to it while it is walked.
 */
function linksAreRefused(reading: Reading): boolean {
  for (const link of reading.links) {
    if (formIsRefused(link, true, reading)) return true;
  }
  return false;
}

type Verdict = 'clear' | 'partner_link' | 'too_long' | 'too_many_links';

/**
 * Reads `value` (see above) and says why it is refused, or that it is not.
 * The value itself is read first, then the links it holds, so a value with too
 * many links is refused before any of them is read. Never throws.
 */
function readValue(value: unknown): Verdict {
  if (typeof value !== 'string') return 'clear';
  if (value.length > MAX_CHECKED_LENGTH) return 'too_long';
  const reading: Reading = { links: new Set(), tooManyLinks: false };
  const refused =
    decodedForms(value).some((form) => formIsRefused(form, false, reading)) ||
    linksAreRefused(reading);
  if (!refused) return 'clear';
  return reading.tooManyLinks ? 'too_many_links' : 'partner_link';
}

/**
 * True when `value` is, or wraps, a partner tracking link, or is refused
 * unread: longer than 4096 characters, or with more than 16 links inside it.
 * Never throws.
 */
export function isPartnerTrackingUrl(value: unknown): boolean {
  return readValue(value) !== 'clear';
}

/** The 400 message after the field name, for a value this rule refuses. */
export function partnerTrackingUrlRefusal(value: unknown): string {
  const verdict = readValue(value);
  if (verdict === 'too_long') return TOO_LONG_TO_CHECK;
  if (verdict === 'too_many_links') return TOO_MANY_LINKS_TO_CHECK;
  return PARTNER_TRACKING_URL_REFUSAL;
}

/** A field's link text: the value itself, or the `url` of a link object (the floating widget link). */
function linkTextOf(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return (value as { url?: unknown }).url;
  }
  return value;
}

/**
 * Refuses a partner tracking link (see above) with
 * "<field> is a partner tracking link. ...", a value too long to read with
 * "<field> is longer than 4096 characters, ...", and one with too many links
 * inside it with "<field> carries more than 16 links inside it, ...". A blank
 * or non-link value passes: the field's other decorators own those.
 */
export function IsNotPartnerTrackingUrl(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'isNotPartnerTrackingUrl',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate: (value: unknown) => !isPartnerTrackingUrl(linkTextOf(value)),
        defaultMessage: (args: ValidationArguments) =>
          `${args.property} ${partnerTrackingUrlRefusal(linkTextOf(args.value))}`,
      },
    });
  };
}
