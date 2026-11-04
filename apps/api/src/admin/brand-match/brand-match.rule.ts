/**
 * #5486 slice B: the pure half of the brand match (board 4B) and the Create
 * new duplicate check (boards 4E, 4F). The service reads; this decides.
 *
 * Name. The partner's programme text is removed first, by the rule the
 * customer list already uses to name a shop (`parsePartnerProgrammeName`,
 * #2839: "Shopee TH - CPS" reads "Shopee"). Then lower case, accents folded
 * on Latin letters, and every character that is not a letter, mark or digit
 * is a word break. Marks stay on non-Latin letters, so a Thai name keeps its
 * vowels and is never emptied (the lookup slug, a-z0-9 only, would empty
 * it). Our brand's name is read the same way.
 *
 * - same: the two keys are equal.
 * - similar: the same letters and digits with other spacing or punctuation
 *   ("ShopeeFood" / "Shopee Food"), or one name's words are the first words
 *   of the other ("Shopee" / "Shopee Mall"), the shorter at least 3 letters
 *   or digits. Nothing else: no spelling distance, no shared first word only
 *   ("Bangkok Airways" / "Bangkok Bank" do not match). Every name this
 *   matches begins with the letters of the other name's first word, which
 *   is what lets the read narrow by an anchored pattern
 *   (`brandNameLookupPattern`).
 *
 * Website. A program's reviewed shop domains (`merchant_domains`, the
 * merchant identity GoGoLink trusts), else the partner's `preview_url`; a
 * partner's tracking host never counts (a manual program stores its
 * tracking link as `preview_url`). Two websites are the same when their site
 * name is: the registrable domain without its public ending, private endings
 * included (shopee.co.th, shopee.sg and seller.shopee.com.my are "shopee";
 * two stores on myshopify.com are not the same site).
 *
 * Reason: same name and a shared site name is `same_name_and_website`; any
 * other relation is `similar_name`.
 *
 * Recommended: per country, at most one, and only a `same_name_and_website`
 * candidate that is not switched off: already in the country first, then
 * the most programs there, then the lower id (the older brand).
 */
import {
  ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES,
  PARTNER_TRACKING_HOSTS,
  type AdminV2BrandMatchCandidate,
  type AdminV2BrandMatchReason,
} from '@gogocash/contracts';
import { getDomainWithoutSuffix } from 'tldts';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { parsePartnerProgrammeName } from 'src/offer/offer-display-name';

export type NameRelation = 'same' | 'similar';

/** A word prefix counts only from this many letters or digits. */
const MIN_PREFIX_LENGTH = 3;

/**
 * What may sit between two letters of a name in our brand's stored name
 * for the database read: spacing and common punctuation. The rule itself
 * breaks words on any other character; this only narrows the read.
 */
const STORED_NAME_GAP = "[\\s._&'’+/:,!()\\-]*";

const PARTNER_HOSTS: readonly string[] = Object.values(
  PARTNER_TRACKING_HOSTS,
).flat();

function words(raw: string): string[] {
  return raw
    .normalize('NFD')
    .replace(/([A-Za-z])\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

/** The name as the rule compares it: words joined by one space; "" for none. */
export function brandNameKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return words(parsePartnerProgrammeName(raw).name).join(' ');
}

function compact(key: string): string {
  return key.replace(/ /g, '');
}

function startsWithWords(longer: string[], shorter: string[]): boolean {
  return shorter.every((word, index) => longer[index] === word);
}

/** How two name keys relate; null when they do not. */
export function nameRelation(a: string, b: string): NameRelation | null {
  if (!a || !b) return null;
  if (a === b) return 'same';
  if (compact(a) === compact(b)) return 'similar';
  const aw = a.split(' ');
  const bw = b.split(' ');
  const [shorter, longer] = aw.length <= bw.length ? [aw, bw] : [bw, aw];
  if (
    shorter.length < longer.length &&
    compact(shorter.join(' ')).length >= MIN_PREFIX_LENGTH &&
    startsWithWords(longer, shorter)
  ) {
    return 'similar';
  }
  return null;
}

/**
 * The `brand_name` pattern the read uses (case-insensitive, anchored): the
 * letters of the key's first word, with spacing or punctuation allowed
 * between them, so "ShopeeFood" also reads "Shopee Food". Every name
 * `nameRelation` can match starts this way; the rule then decides.
 */
export function brandNameLookupPattern(key: string): string | null {
  const first = key.split(' ')[0];
  if (!first) return null;
  return `^${[...first].map(escapeRegexLiteral).join(STORED_NAME_GAP)}`;
}

function isPartnerTrackingHost(host: string): boolean {
  return PARTNER_HOSTS.some(
    (root) => host === root || host.endsWith(`.${root}`),
  );
}

/** The site name of a host; null when it has none (an IP, localhost). */
export function siteName(host: string): string | null {
  return getDomainWithoutSuffix(host, { allowPrivateDomains: true }) || null;
}

/**
 * A website name or link as a host: lower case, no `www.`, no trailing dot.
 * Null when it is not a website name (no public ending, an IP, junk).
 */
export function websiteHost(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  let host: string;
  try {
    host = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
      .hostname;
  } catch {
    return null;
  }
  const normalised = host
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '');
  return siteName(normalised) ? normalised : null;
}

function uniqueShopHosts(values: readonly unknown[]): string[] {
  const hosts: string[] = [];
  for (const value of values) {
    const host = websiteHost(value);
    if (host && !isPartnerTrackingHost(host) && !hosts.includes(host)) {
      hosts.push(host);
    }
  }
  return hosts;
}

/** A program's websites: reviewed shop domains, else the partner's website. */
export function programWebsites(row: {
  merchant_domains?: unknown;
  preview_url?: unknown;
}): string[] {
  const reviewed = Array.isArray(row.merchant_domains)
    ? uniqueShopHosts(row.merchant_domains)
    : [];
  if (reviewed.length > 0) return reviewed;
  return uniqueShopHosts([row.preview_url]);
}

/** Typed website names, each once; null when one is not a shop website. */
export function typedWebsiteHosts(values: readonly string[]): string[] | null {
  const hosts: string[] = [];
  for (const value of values) {
    const host = websiteHost(value);
    if (!host || isPartnerTrackingHost(host)) return null;
    if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

function shareASite(
  left: readonly string[],
  right: readonly string[],
): boolean {
  const sites = new Set(left.map(siteName).filter(Boolean));
  return right.some((host) => {
    const site = siteName(host);
    return site !== null && sites.has(site);
  });
}

export function matchReason(
  relation: NameRelation | null,
  campaignHosts: readonly string[],
  brandHosts: readonly string[],
): AdminV2BrandMatchReason | null {
  if (!relation) return null;
  if (relation === 'same' && shareASite(campaignHosts, brandHosts)) {
    return 'same_name_and_website';
  }
  return 'similar_name';
}

export type CountryCandidateInput = Omit<
  AdminV2BrandMatchCandidate,
  'country' | 'recommended'
>;

function byId(a: CountryCandidateInput, b: CountryCandidateInput): number {
  if (a.brand_id === b.brand_id) return 0;
  return a.brand_id < b.brand_id ? -1 : 1;
}

/** Already in the country, then the most programs there. */
function byPresence(
  a: CountryCandidateInput,
  b: CountryCandidateInput,
): number {
  const inA = a.programs_in_country > 0 ? 1 : 0;
  const inB = b.programs_in_country > 0 ? 1 : 0;
  if (inA !== inB) return inB - inA;
  return b.programs_in_country - a.programs_in_country;
}

function reasonRank(reason: AdminV2BrandMatchReason): number {
  return reason === 'same_name_and_website' ? 0 : 1;
}

/**
 * One country's candidates: at most one Recommended, then the deterministic
 * order the contract states, capped at `ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES`.
 */
export function rankCountryCandidates(
  country: string,
  inputs: readonly CountryCandidateInput[],
): AdminV2BrandMatchCandidate[] {
  const best = inputs
    .filter(
      (input) =>
        input.reason === 'same_name_and_website' && !input.switched_off,
    )
    .sort((a, b) => byPresence(a, b) || byId(a, b))[0];
  return inputs
    .map((input): AdminV2BrandMatchCandidate => ({
      ...input,
      country,
      recommended: best !== undefined && input.brand_id === best.brand_id,
    }))
    .sort(
      (a, b) =>
        Number(b.recommended) - Number(a.recommended) ||
        reasonRank(a.reason) - reasonRank(b.reason) ||
        byPresence(a, b) ||
        a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
        byId(a, b),
    )
    .slice(0, ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES);
}
