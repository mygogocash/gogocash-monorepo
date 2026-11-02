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
 *   ASCII tab or newline;
 * - after up to three rounds of %-decoding;
 * - inside each query parameter, whatever the scheme (a redirect or an SMS
 *   body wrapping the link). There only a value written as a link counts: one
 *   with a scheme or two leading slashes. A bare host
 *   (`utm_source=impact.com`) is not a link, and no redirect follows it.
 * An in-app path (`/brand`) or destination key (`quest`, `shop:<id>`) is never
 * a partner link. A value longer than 4096 characters is refused unread. A
 * short link or redirect service that hides the partner host is not followed:
 * that would mean fetching the link while the admin saves.
 */

/** The 400 message after the field name, for every refused field. */
export const PARTNER_TRACKING_URL_REFUSAL =
  "is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

/**
 * The longest value the rule reads. Reading costs about 8.5 ms per KB, so a
 * longer value is refused unread. It is twice the 2048 limit of the link
 * fields and above the 2084 that `@IsUrl` allows, so it never refuses a value
 * a field accepts; on the sponsor destination, which has no DTO, it is the
 * only limit.
 */
const MAX_CHECKED_LENGTH = 4096;

/** The 400 message after the field name, for a value too long to read. */
const TOO_LONG_TO_CHECK = `is longer than ${MAX_CHECKED_LENGTH} characters, too long to check for a partner tracking link.`;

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
 * A query value written as a link: a scheme (`https:`, `googlechrome:`) or two
 * leading slashes (a browser reads `\` as `/`, as the Shop now rule notes).
 */
const WRITTEN_AS_LINK = /^(?:[\w+.-]+:|[\\/]{2})/;

/** Decodes only well-formed ASCII escapes, so one stray `%` (`50%-off`) cannot stop the rest being read. */
function decodeAsciiEscapes(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return code < 0x80 ? String.fromCharCode(code) : escape;
  });
}

/** The text as a URL parser reads it: no ASCII tab or newline anywhere, no spaces around it. */
function asParsed(text: string): string {
  return text.replace(/[\t\n\r]/g, '').trim();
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

/**
 * Whether `text`, or a link in one of its query values, is a partner tracking
 * link. A query value (`inQuery`) counts only when written as a link, and its
 * own query is not read again.
 */
function textNamesPartnerTrackingLink(text: string, inQuery: boolean): boolean {
  return decodedForms(text).some(
    (form) =>
      (!inQuery || WRITTEN_AS_LINK.test(form)) &&
      linksOf(form).some(
        (url) =>
          namesPartnerTrackingLink(url) ||
          (!inQuery &&
            [...url.searchParams.values()].some((value) =>
              textNamesPartnerTrackingLink(value, true),
            )),
      ),
  );
}

/**
 * True when `value` is, or wraps, a partner tracking link, or is longer than
 * 4096 characters (refused unread). Never throws.
 */
export function isPartnerTrackingUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (value.length > MAX_CHECKED_LENGTH) return true;
  return textNamesPartnerTrackingLink(value, false);
}

/** The 400 message after the field name, for a value this rule refuses. */
export function partnerTrackingUrlRefusal(value: unknown): string {
  return typeof value === 'string' && value.length > MAX_CHECKED_LENGTH
    ? TOO_LONG_TO_CHECK
    : PARTNER_TRACKING_URL_REFUSAL;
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
 * "<field> is a partner tracking link. ...", and a value too long to read with
 * "<field> is longer than 4096 characters, ...". A blank or non-link value
 * passes: the field's other decorators own those.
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
