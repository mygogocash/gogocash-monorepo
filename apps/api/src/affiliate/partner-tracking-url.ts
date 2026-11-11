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
 *   A link found there is read the same way, including its own query, to any
 *   depth: href.li and anonymz.com refresh the browser to the link in the
 *   query, so `https://href.li/?https://anonymz.com/?https://invl.me/x` is the
 *   partner link. The query parser splits on `=` and `&`, so the raw query
 *   (`url.search` without the `?`) is read as one more text: href.li opens
 *   `?https://a=b@invl.me/abc` as that whole string, and neither half is the
 *   link. There only a text written as a link is read: one with a scheme or
 *   two leading slashes. A bare host (`utm_source=impact.com`) is not a link.
 *   Each form is queued once, so a cycle of two links ends, and the 16-link
 *   cap still refuses the value before the next link is read;
 * - inside the fallback of an Android intent link
 *   (`intent://...#Intent;S.browser_fallback_url=<link>;end`), which a browser
 *   opens when it cannot open the app (#5143). The fragment after the last `#`
 *   is split on the raw `;`, then the key is decoded and the value is decoded
 *   once, as Android does: decoding the fragment first would cut the value at
 *   an encoded semicolon. Chrome opens the fallback as the page itself, so it
 *   is read like the value: its own query too.
 * An in-app path (`/brand`) or destination key (`quest`, `shop:<id>`) is never
 * a partner link. A value longer than 4096 characters, or with more than 16
 * links inside it, is refused unread. Those two limits do not bound the work:
 * a `scheme:` text such as `aa:` is read and is not a link, yet `https://` in
 * front of it is a host, and a value can hold hundreds of those. A value that
 * would check more than 32 distinct hosts is refused before the next host is
 * asked about, whether or not those texts count toward the 16. Only a link
 * counts toward the 16: `https:`, two leading slashes, or `<scheme>://`, in a
 * query key, a query value, the raw query or an intent fallback, once per raw
 * text however many decodings are links. A text such as `brand:nike` or
 * `10:00` is read but not counted, so faceted and timetable URLs are not
 * refused for their number of parameters (`brand:b0` is not a host). A short
 * link or redirect service that hides the partner host is not followed: that
 * would mean fetching the link while the admin saves.
 */

/** The 400 message after the field name, for every refused field. */
export const PARTNER_TRACKING_URL_REFUSAL =
  "is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

/**
 * The longest value the rule reads. On this Apple-silicon laptop on 11 Nov
 * 2026, the minimum of three `process.cpuUsage` runs (user plus system) over a
 * 256 KB body of direct checks was 338 ms for the costliest shape the rule
 * accepts (1,083 rails of 16 tiny links), 296 ms when every link had its own
 * host, and 206 ms for sixteen links kept across four decodings. The 676-host
 * shape (`aa:` through `zz:`, about 2.7 KB each, 94 rails) was accepted at
 * 666 ms before the host cap and is refused at 71 ms after it. A value the
 * rule accepts stays under 1 s. The old "about 4 ms per KB" figure was a
 * typical value, not this bound. A longer value than 4096 is refused unread.
 * It is twice the 2048 limit of the link fields and above the 2084 that
 * `@IsUrl` allows, so it never refuses a value a field accepts; on the sponsor
 * destination, which has no DTO, it is the only length limit.
 */
const MAX_CHECKED_LENGTH = 4096;

/** The 400 message after the field name, for a value too long to read. */
const TOO_LONG_TO_CHECK = `is longer than ${MAX_CHECKED_LENGTH} characters, too long to check for a partner tracking link.`;

/**
 * The most distinct links the rule counts inside one value: those in its query
 * keys, query values and intent fallbacks (see COUNTS_AS_LINK), once per raw
 * text and once however many keys or decodings of the value carry the link. One
 * more refuses the value unread, like one over 4096 characters, so the work for
 * a value does not grow with what is packed into it (each host read asks the
 * partner predicates four questions). Ignoring the extra links instead would
 * let a partner link hide behind sixteen decoys. A real link holds one or two:
 * a redirect's target, a share link, a tracking tag.
 */
const MAX_LINKS_IN_VALUE = 16;

/** The 400 message after the field name, for a value with more links than the rule reads. */
const TOO_MANY_LINKS_TO_CHECK = `carries more than ${MAX_LINKS_IN_VALUE} links inside it, too many to check for a partner tracking link.`;

/**
 * The most distinct hosts one value may cause the partner predicates to be
 * asked about. A host is memoized, so this is `reading.hosts.size`. Uncounted
 * `scheme:` texts become hosts (`https://aa:` has host `aa`) without counting
 * toward the 16 links, so the link cap does not stop them. One more host
 * refuses the value before that host is asked about.
 */
const MAX_DISTINCT_HOSTS = 32;

/** The 400 message after the field name, for a value with more hosts than the rule checks. */
const TOO_MANY_HOSTS_TO_CHECK = `names more than ${MAX_DISTINCT_HOSTS} hosts, too many to check for a partner tracking link.`;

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
 * Every such text is read; COUNTS_AS_LINK says which of them are counted.
 */
const WRITTEN_AS_LINK = /^(?:[\w+.-]+:|[\\/]{2})/;

/**
 * A text that is a link by itself, as the limit counts links: two leading
 * slashes, `http:` or `https:` (a browser reads `https:/host` and `https:host`
 * as web links too), or any scheme followed by two slashes (an app link, read
 * as the same address over https). `brand:nike` and `10:00` are written like
 * links (WRITTEN_AS_LINK) and are read, but they are not links: counting them
 * refused faceted and timetable URLs the rule had accepted.
 */
const COUNTS_AS_LINK = /^(?:[\\/]{2}|https?:|[\w+.-]+:[\\/]{2})/i;

/**
 * A literal fallback key. Android also accepts the key with the underscore
 * still encoded, which this pattern misses; `noteIntentFallbacks` reads that
 * shape. Both run: dropping the literal scan accepts a fallback written in a
 * query (`?note=S.browser_fallback_url=https://invl.me/x`). The capture is
 * decoded once before it is noted, the same single decode Android applies to
 * the value, so the two scans count as one link. Noting the capture raw and
 * the value already decoded counts the same fallback twice and a 5-hop chain
 * then trips the 16-link cap.
 */
const INTENT_FALLBACK = /S\.browser_fallback_url=([^;]*)/gi;

/** Android's intent extra for the page a browser opens when it cannot open the app. */
const INTENT_FALLBACK_KEY = 's.browser_fallback_url';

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
function namesPartnerTrackingLink(url: URL, reading: Reading): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  const bare = new URL(url.href);
  bare.username = '';
  bare.password = '';
  const link = bare.href;
  return (
    namesPartnerHost(link, bare.hostname, reading) ||
    isImpactAccountClickUrl(link)
  );
}

/**
 * Whether the link's host is a partner host. The four predicates answer by
 * host alone (a listed host, or a subdomain of one), so a host is asked about
 * once for the whole value, however many links, decodings or candidate
 * readings carry it. Our Impact click path depends on the path as well, so
 * `namesPartnerTrackingLink` asks it for every link.
 */
function namesPartnerHost(
  link: string,
  hostname: string,
  reading: Reading,
): boolean {
  const known = reading.hosts.get(hostname);
  if (known !== undefined) return known;
  // Fail closed before the predicates run. An off-by-one that still asks, or
  // a miss that returns "not a partner", would leave the uncounted-host shape
  // accepted.
  if (reading.hosts.size >= MAX_DISTINCT_HOSTS) {
    reading.tooManyHosts = true;
    return true;
  }
  const partner =
    isTrustedInvolveTrackingLink(link) ||
    isAccesstradeTrackingLink(link) ||
    isTrustedImpactTrackingLink(link) ||
    isTrustedOptimiseTrackingLink(link);
  reading.hosts.set(hostname, partner);
  return partner;
}

/** A decoding written as a link, waiting to be read. */
type Pending = {
  readonly form: string;
  /**
   * Whether its own query is read too. The value itself is, an intent's
   * fallback is (a browser opens it as the page), and so is a link found in a
   * query: that link's own query is read, to any depth, still bounded by the
   * distinct-link cap.
   */
  readonly readsQuery: boolean;
};

/** What the reading of one value has covered so far. */
type Reading = {
  /** What is waiting to be read, in the order met. It grows while it is read: an intent link may name a fallback. */
  readonly pending: Pending[];
  /** What was queued, so each form is read once (as a page, or as a link). */
  readonly queued: Set<string>;
  /**
   * The links counted against MAX_LINKS_IN_VALUE: one per raw query text, the
   * last decoding of it that is a link. A link is one however many keys or
   * decodings of the value carry it.
   */
  readonly counted: Set<string>;
  /** Whether each host met so far is a partner host: see namesPartnerHost. */
  readonly hosts: Map<string, boolean>;
  /** Set when the value held one link more than the rule reads. */
  tooManyLinks: boolean;
  /** Set when one more host would be asked about than the rule checks. */
  tooManyHosts: boolean;
};

function queue(form: string, readsQuery: boolean, reading: Reading): void {
  const key = `${readsQuery ? 'page' : 'link'} ${form}`;
  if (reading.queued.has(key)) return;
  reading.queued.add(key);
  reading.pending.push({ form, readsQuery });
}

/**
 * Notes a query key, query value or intent fallback, to read later: every
 * decoding written as a link, since any of them could hold a partner link. It
 * counts toward the limit only when a decoding is a link (COUNTS_AS_LINK), and
 * once, as the last such decoding. The link after the last one the value may
 * hold refuses the value (`tooManyLinks`), whatever it is.
 */
function noteQueryText(
  text: string,
  readsQuery: boolean,
  reading: Reading,
): void {
  let link: string | undefined;
  for (const form of decodedForms(text)) {
    if (!WRITTEN_AS_LINK.test(form)) continue;
    queue(form, readsQuery, reading);
    if (COUNTS_AS_LINK.test(form)) link = form;
  }
  if (link === undefined || reading.counted.has(link)) return;
  if (reading.counted.size === MAX_LINKS_IN_VALUE) {
    reading.tooManyLinks = true;
    return;
  }
  reading.counted.add(link);
}

/**
 * Notes each browser fallback in an Android intent fragment. Android takes the
 * fragment after the last `#`, requires it to start with `Intent;`, splits on
 * the raw `;`, decodes the key, then decodes the value once. The fallback is
 * read as a page (Chrome opens it as the page itself).
 */
function noteIntentFallbacks(form: string, reading: Reading): boolean {
  const hash = form.lastIndexOf('#');
  if (hash < 0) return false;
  const fragment = form.slice(hash + 1);
  if (!fragment.startsWith('Intent;')) return false;
  for (const part of fragment.slice('Intent;'.length).split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = decodeAsciiEscapes(part.slice(0, eq));
    if (key.toLowerCase() !== INTENT_FALLBACK_KEY) continue;
    noteQueryText(decodeAsciiEscapes(part.slice(eq + 1)), true, reading);
    if (reading.tooManyLinks) return true;
  }
  return false;
}

/**
 * Whether one decoding of a value is refused: a link in it is a partner link,
 * or it holds more links or hosts than the rule reads. When `readsQuery`, its
 * query keys, query values and the raw query are noted; its intent fallbacks
 * always are, and are read as pages.
 */
function formIsRefused(
  form: string,
  readsQuery: boolean,
  reading: Reading,
): boolean {
  for (const url of linksOf(form)) {
    if (namesPartnerTrackingLink(url, reading)) return true;
    if (!readsQuery) continue;
    for (const [key, value] of url.searchParams) {
      noteQueryText(key, true, reading);
      noteQueryText(value, true, reading);
      if (reading.tooManyLinks) return true;
    }
    // The whole query, still encoded. searchParams has already split it.
    if (url.search.length > 1) {
      noteQueryText(url.search.slice(1), true, reading);
      if (reading.tooManyLinks) return true;
    }
  }
  for (const match of form.matchAll(INTENT_FALLBACK)) {
    noteQueryText(decodeAsciiEscapes(match[1] ?? ''), true, reading);
    if (reading.tooManyLinks) return true;
  }
  return noteIntentFallbacks(form, reading);
}

/**
 * Whether reading what was noted so far, and anything it notes in turn,
 * refuses the value. The list is walked by index because it grows.
 */
function pendingAreRefused(reading: Reading): boolean {
  for (let index = 0; index < reading.pending.length; index += 1) {
    const { form, readsQuery } = reading.pending[index];
    if (formIsRefused(form, readsQuery, reading)) return true;
  }
  return false;
}

type Verdict =
  'clear' | 'partner_link' | 'too_long' | 'too_many_links' | 'too_many_hosts';

/**
 * Reads `value` (see above) and says why it is refused, or that it is not.
 * The value itself is read first, then the links it holds, so a value with too
 * many links is refused before any of them is read. Never throws.
 */
function readValue(value: unknown): Verdict {
  if (typeof value !== 'string') return 'clear';
  if (value.length > MAX_CHECKED_LENGTH) return 'too_long';
  const reading: Reading = {
    pending: [],
    queued: new Set(),
    counted: new Set(),
    hosts: new Map(),
    tooManyLinks: false,
    tooManyHosts: false,
  };
  const refused =
    decodedForms(value).some((form) => formIsRefused(form, true, reading)) ||
    pendingAreRefused(reading);
  if (!refused) return 'clear';
  if (reading.tooManyLinks) return 'too_many_links';
  if (reading.tooManyHosts) return 'too_many_hosts';
  return 'partner_link';
}

/** The 400 message after the field name for a verdict this rule refuses. */
function refusalText(verdict: Verdict): string {
  switch (verdict) {
    case 'too_long':
      return TOO_LONG_TO_CHECK;
    case 'too_many_links':
      return TOO_MANY_LINKS_TO_CHECK;
    case 'too_many_hosts':
      return TOO_MANY_HOSTS_TO_CHECK;
    case 'clear':
    case 'partner_link':
      return PARTNER_TRACKING_URL_REFUSAL;
    default: {
      const unhandled: never = verdict;
      return unhandled;
    }
  }
}

/**
 * True when `value` is, or wraps, a partner tracking link, or is refused
 * unread: longer than 4096 characters, with more than 16 links inside it, or
 * with more than 32 hosts to check. Never throws.
 */
export function isPartnerTrackingUrl(value: unknown): boolean {
  return readValue(value) !== 'clear';
}

/** The 400 message after the field name, for a value this rule refuses. */
export function partnerTrackingUrlRefusal(value: unknown): string {
  return refusalText(readValue(value));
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
 * "<field> is longer than 4096 characters, ...", one with too many links
 * inside it with "<field> carries more than 16 links inside it, ...", and one
 * with too many hosts with "<field> names more than 32 hosts, ...". A blank
 * or non-link value passes: the field's other decorators own those.
 *
 * class-validator calls `validate` and then, when it fails, `defaultMessage`
 * on the same value. One remembered verdict, keyed by the exact link text,
 * makes that pair one reading. The next different text replaces it.
 * `isPartnerTrackingUrl` does not use this memory.
 */
export function IsNotPartnerTrackingUrl(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    let cached: { readonly key: string; readonly verdict: Verdict } | undefined;
    const verdictFor = (value: unknown): Verdict => {
      const text = linkTextOf(value);
      if (typeof text === 'string' && cached?.key === text)
        return cached.verdict;
      const verdict = readValue(text);
      if (typeof text === 'string') cached = { key: text, verdict };
      return verdict;
    };
    registerDecorator({
      name: 'isNotPartnerTrackingUrl',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate: (value: unknown) => verdictFor(value) === 'clear',
        defaultMessage: (args: ValidationArguments) =>
          `${args.property} ${refusalText(verdictFor(args.value))}`,
      },
    });
  };
}
