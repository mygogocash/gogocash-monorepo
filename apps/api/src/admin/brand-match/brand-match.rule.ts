/**
 * #5486 slice B: the pure half of the brand match (board 4B) and the Create
 * new duplicate check (boards 4E, 4F). The service reads; this decides.
 *
 * Name. The partner's programme text is removed first, by the rule the
 * customer list already uses to name a shop (`parsePartnerProgrammeName`,
 * #2839: "Shopee TH - CPS" reads "Shopee"). Then lower case, accents folded
 * on Latin letters (a letter with no decomposition, such as đ, stays
 * itself), and every character that is not a letter, mark or digit is a
 * word break. Marks stay on non-Latin letters, so a Thai name keeps its
 * vowels and is never emptied (the lookup slug, a-z0-9 only, would empty
 * it). Our brand's name is read the same way, and the database read folds
 * accents the same way (`brandNameReadPatterns`).
 *
 * - same: the two keys are equal.
 * - similar: the same letters and digits with other spacing or punctuation
 *   ("ShopeeFood" / "Shopee Food"), or one name's words are the first words
 *   of the other ("Shopee" / "Shopee Mall"), the shorter at least 3 letters
 *   or digits. Nothing else: no spelling distance, no shared first word only
 *   ("Bangkok Airways" / "Bangkok Bank" do not match). Every name this
 *   matches shares the other's first word or all its letters, which is what
 *   lets the read narrow by anchored patterns (`brandNameReadPatterns`).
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
 * candidate that is not switched off and that the admin may join (#5549:
 * `joinable`, false for a worldwide brand and a country team): already in
 * the country first, then the most programs there, then the lower id (the
 * older brand).
 */
import {
  ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES,
  PARTNER_TRACKING_HOSTS,
  type AdminV2BrandMatchCandidate,
  type AdminV2BrandMatchReason,
} from '@gogocash/contracts';
import { getDomainWithoutSuffix } from 'tldts';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  PARTNER_PROGRAMME_TEXT_WORDS,
  parsePartnerProgrammeName,
} from 'src/offer/offer-display-name';

export type NameRelation = 'same' | 'similar';

/** A word prefix counts only from this many letters or digits. */
const MIN_PREFIX_LENGTH = 3;

/** Anything that is not a letter, mark or digit: a word break in the rule. */
const NOT_WORD = '[^\\p{L}\\p{M}\\p{N}]';
/** A word ends here: no letter, mark or digit follows. */
const WORD_END = '(?![\\p{L}\\p{M}\\p{N}])';
/**
 * #5549: the partner's market and programme words a stored name may end
 * with ("The Body Shop TH", "Shopee (Thailand) - CPS"), each a whole word.
 * The rule removes them (`parsePartnerProgrammeName`), so such a brand is
 * the same name and the same-name read must find it. ASCII words, read
 * case-insensitively; a word's letters are disjoint from the break before
 * it, so the repeat stays linear.
 */
const PROGRAMME_TEXT_WORD = [...PARTNER_PROGRAMME_TEXT_WORDS]
  .sort((a, b) => b.length - a.length || a.localeCompare(b))
  .map(escapeRegexLiteral)
  .join('|');
const PROGRAMME_TEXT_TAIL = `(?:${NOT_WORD}+(?:${PROGRAMME_TEXT_WORD})${WORD_END})*`;
/** The read uses at most this many letters of a name, so a pattern stays small. */
const MAX_READ_LETTERS = 32;

/**
 * Each a-z letter as the class of its precomposed accented forms, upper and
 * lower case: every character of Latin-1 Supplement, Latin Extended-A and
 * -B and Latin Extended Additional (U+00C0-U+024F, U+1E00-U+1EFF) whose
 * canonical decomposition starts with that letter. These are exactly the
 * characters the rule folds to the letter (`words`), so the database read
 * folds accents as the rule does: "Cafe" reads "Café", "Lancome" reads
 * "LANCÔME", "The" reads "Thế". Built once.
 */
const LATIN_LETTER_FORMS: ReadonlyMap<string, string> = (() => {
  const forms = new Map<string, string[]>();
  for (const [from, to] of [
    [0x00c0, 0x024f],
    [0x1e00, 0x1eff],
  ]) {
    for (let code = from; code <= to; code++) {
      const char = String.fromCodePoint(code);
      const base = char.normalize('NFD')[0];
      if (base === char || !/^[A-Za-z]$/.test(base)) continue;
      const letter = base.toLowerCase();
      forms.set(letter, [...(forms.get(letter) ?? []), char]);
    }
  }
  const classes = new Map<string, string>();
  for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
    const accented = (forms.get(letter) ?? []).join('');
    classes.set(letter, `[${letter}${letter.toUpperCase()}${accented}]`);
  }
  return classes;
})();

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
 * One character of a key as the stored name may write it. An a-z letter
 * takes its accented forms and may be followed by combining marks (a name
 * stored decomposed); any other letter takes its upper and lower case; a
 * mark or digit is itself. Everything else is escaped, defensively: a key
 * holds only letters, marks and digits.
 */
function storedChar(char: string): string {
  const latin = LATIN_LETTER_FORMS.get(char);
  if (latin) return `${latin}\\p{M}*`;
  const cases = [...new Set([char, char.toLowerCase(), char.toUpperCase()])]
    .filter((form) => [...form].length === 1)
    .join('');
  if (/^[\p{L}\p{M}\p{N}]+$/u.test(cases)) {
    return cases.length > 1 ? `[${cases}]` : cases;
  }
  return escapeRegexLiteral(char);
}

/** Letters joined by `gap`, at most `MAX_READ_LETTERS`; `cut` when some were left out. */
function storedLetters(
  words: readonly string[],
  gap: (wordBreak: boolean) => string,
): { pattern: string; cut: boolean } {
  const parts: string[] = [];
  let count = 0;
  for (const [index, word] of words.entries()) {
    for (const [at, char] of [...word].entries()) {
      if (count === MAX_READ_LETTERS)
        return { pattern: parts.join(''), cut: true };
      if (count > 0) parts.push(gap(index > 0 && at === 0));
      parts.push(storedChar(char));
      count += 1;
    }
  }
  return { pattern: parts.join(''), cut: false };
}

/**
 * The two `brand_name` patterns the brand read uses (run case-insensitive).
 * Both skip leading punctuation and symbols ("@Home", "[Brand]") and fold
 * accents as the rule does. Every class next to another is disjoint from it
 * (letters, marks, everything else), so matching stays linear in the name.
 *
 * - `same`: the whole name, word by word, with only non-letters between
 *   words and after the last, or the partner's market and programme words
 *   after it ("The Body Shop TH", #5549): the brands `nameRelation` calls
 *   the same. Read on its own, so no number of close names can push one out.
 * - `close`: the key's first word as a whole word ("Shopee" reads "Shopee
 *   Mall", not "Shopeeland"), or all the key's letters with anything but a
 *   letter between them and then a word end ("Shopee Food" reads
 *   "ShopeeFood TH"). Every name the rule calls same or similar starts one
 *   of these two ways; the rule then decides.
 *
 * A key longer than `MAX_READ_LETTERS` letters is read by its first ones,
 * with no end: a wider read, still bounded and still complete.
 */
export function brandNameReadPatterns(
  key: string,
): { same: string; close: string } | null {
  const keyWords = key.split(' ').filter(Boolean);
  if (keyWords.length === 0) return null;
  const lead = `^${NOT_WORD}*`;
  const whole = storedLetters(keyWords, (wordBreak) =>
    wordBreak ? `${NOT_WORD}+` : '',
  );
  const same = `${lead}${whole.pattern}${
    whole.cut ? '' : `${PROGRAMME_TEXT_TAIL}${NOT_WORD}*$`
  }`;
  const arm = (letters: { pattern: string; cut: boolean }) =>
    `${letters.pattern}${letters.cut ? '' : WORD_END}`;
  const first = arm(storedLetters([keyWords[0]], () => `${NOT_WORD}*`));
  const compactArm = arm(storedLetters(keyWords, () => `${NOT_WORD}*`));
  const close =
    keyWords.length === 1
      ? `${lead}${first}`
      : `${lead}(?:${first}|${compactArm})`;
  return { same, close };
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
        input.reason === 'same_name_and_website' &&
        !input.switched_off &&
        input.joinable,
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
