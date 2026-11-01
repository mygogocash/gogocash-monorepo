import { BadRequestException } from '@nestjs/common';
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
 * The value is read the way a member's device could open it: as written, and
 * with https:// in front when it has no scheme (`invl.me/x`, `//invl.me/x`);
 * ignoring any user:password@ part; after up to three rounds of %-decoding;
 * and inside each query parameter (a redirect wrapping the link). An in-app
 * path (`/brand`) or destination key (`quest`, `shop:<id>`) is never a partner
 * link. A short link or redirect service that hides the partner host is not
 * followed: that would mean fetching the link while the admin saves.
 */

/** The 400 message after the field name, for every refused field. */
export const PARTNER_TRACKING_URL_REFUSAL =
  "is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

/** Extra %-decoding rounds, so a link encoded more than once is still seen (the Shop now rule also uses three). */
const DECODE_ROUNDS = 3;

/** Decodes only well-formed ASCII escapes, so one stray `%` (`50%-off`) cannot stop the rest being read. */
function decodeAsciiEscapes(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return code < 0x80 ? String.fromCharCode(code) : escape;
  });
}

/** The text and each further decoding of it. */
function decodedForms(text: string): string[] {
  const forms = [text];
  let current = text;
  for (let round = 0; round < DECODE_ROUNDS; round += 1) {
    const next = decodeAsciiEscapes(current).trim();
    if (next === current) break;
    forms.push(next);
    current = next;
  }
  return forms;
}

/**
 * The web links a device could open from `text`: as written, and with
 * https:// in front. One leading slash is an in-app path, so it gets no
 * prefix; `//host` does, because a browser reads it as a web link.
 */
function webLinksOf(text: string): URL[] {
  if (!text) return [];
  const candidates = /^\/(?![\\/])/.test(text)
    ? [text]
    : [text, `https://${text}`];
  const links: URL[] = [];
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        links.push(url);
      }
    } catch {
      // Not a web link written this way.
    }
  }
  return links;
}

/** The partner predicates refuse a link with user:password@, so they are asked without it. */
function namesPartnerTrackingLink(url: URL): boolean {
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

function textNamesPartnerTrackingLink(text: string, nested: boolean): boolean {
  return decodedForms(text.trim()).some((form) =>
    webLinksOf(form).some(
      (url) =>
        namesPartnerTrackingLink(url) ||
        (nested &&
          [...url.searchParams.values()].some((value) =>
            textNamesPartnerTrackingLink(value, false),
          )),
    ),
  );
}

/** True when `value` is, or wraps, a partner tracking link. Never throws. */
export function isPartnerTrackingUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return textNamesPartnerTrackingLink(value, true);
}

/**
 * Service-level refusal for paths that do not go through ValidationPipe
 * (or that want a second check after DTO validation). Empty / relative /
 * in-app values pass through — same rule as `isPartnerTrackingUrl`.
 */
export function assertNotPartnerTrackingUrl(value: unknown): void {
  if (!isPartnerTrackingUrl(linkTextOf(value))) return;
  throw new BadRequestException(
    `This ${PARTNER_TRACKING_URL_REFUSAL}`,
  );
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
 * "<field> is a partner tracking link. ...". A blank or non-link value passes:
 * the field's other decorators own those.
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
          `${args.property} ${PARTNER_TRACKING_URL_REFUSAL}`,
      },
    });
  };
}
