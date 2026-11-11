import mongoose from 'mongoose';
import {
  normalisePartnerDashes,
  parsePartnerTerms,
  partnerTermsPlainText,
} from 'src/programme-rules/programme-rules.terms';

import type { ManagedAffiliateSyncUpdate } from './affiliate-commercial-sync';

/**
 * #3884: which NEW partner programmes a catalogue sync brings into admin, and
 * the "Partner allows cashback" answer each is born with.
 *
 * Owner rules (22 Oct 2026): a programme is Live only when the partner
 * approved GoGoCash and allows cashback. Where the partner's API gives the
 * cashback rule, the sync records it; where it does not, the sync does not
 * bring the programme in and an admin adds it by hand. The manual admin flow
 * is the base and must always work on its own.
 *
 * On a NEW programme only (a stored programme is refreshed as before and its
 * status, switch and answer never change here):
 * - Involve: the sync asks only for Approved offers. The offer description is
 *   read with `parsePartnerTerms`: `allowed` is born answered Yes only when
 *   cashback is listed under an allowed heading, with only method words on the
 *   line (see `cleanCashbackAllowed`); anything else that reads as allowed is
 *   not brought in. `prohibited` is born answered No (never served), and
 *   `unknown` is not brought in (an admin can import it with
 *   POST /involve/import-offer).
 * - AccessTrade: only a campaign on the affiliated (approved) list is brought
 *   in, still unanswered, because its API gives no cashback rule. It is not
 *   stopped altogether yet: attaching an AccessTrade programme in admin needs
 *   a synced candidate, and the manual flow must keep working.
 * - Optimise and Impact: unchanged.
 *
 * Every new programme is still born `pending_review` and switched off, so
 * nothing goes live by itself. Off unless PROGRAMME_INTAKE_RULES_ENABLED is
 * exactly `1`, read on every sync run; off is the sync exactly as before.
 */

export function isProgrammeIntakeRulesEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.PROGRAMME_INTAKE_RULES_ENABLED === '1';
}

export type ProgrammeIntake =
  { insert: true; cashbackAllowed: boolean | null } | { insert: false };

/** A cashback mention, once `readableLines` has normalised the text. */
const CASHBACK_MENTION = /cashback/;

/**
 * #4419: strikethrough markup in the raw description. A struck-through line is
 * withdrawn, whatever its words say. The tag name needs a boundary, so `<span>`,
 * `<strong>`, `<small>`, `<sup>`, `<sub>` and `<section>` do not match.
 */
const STRIKETHROUGH = /<\s*(?:s|del|strike)(?=[\s/>])|line-through/i;

/**
 * The second gate: a cashback line, or an allow heading, with a negation,
 * restriction or condition word is never a clean Yes.
 */
const CASHBACK_BLOCKING_WORD =
  /(?<![a-z])(?:not|no|never|isn't|aren't|don't|doesn't|cannot|can't|won't|wont|will\s+not|prohibited|prohibit|forbidden|banned|ban|except|excluding|exclude|excluded|disallowed|restricted|restriction|restrictions|condition|conditions|conditional|if|on\s+request|upon\s+request|case[\s-]+by[\s-]+case|previously|formerly|until|pending|reversal|reversed|reject|rejected|void|unless|avoid|only|without|prior|approval|subject)(?![a-z])/;

/** Apostrophe-like characters, read as a straight apostrophe before matching. */
const APOSTROPHE_LIKE = new RegExp(
  `[${String.fromCharCode(0x2018, 0x2019, 0x201b, 0x2032, 0x2035, 0x00b4, 0x0060, 0x02bc, 0x02bb, 0xff07)}]`,
  'g',
);

/** #4419: a full-width colon reads as ":", so a heading or an item list still splits. */
const FULL_WIDTH_COLON = new RegExp(String.fromCharCode(0xff1a), 'g');

/** A list marker at the start of a line: a bullet, or a number then "." or ")". */
const LIST_MARKER = new RegExp(
  `^\\s*(?:[-*${String.fromCharCode(0x2022, 0x00b7)}]|\\d+[.)])\\s*`,
);

/**
 * The method words an item may be made of, one word at a time. Phrases such as
 * "coupon sites" are two of these words; a phrase whose words are not method
 * words on their own is listed in METHOD_PAIRS.
 */
const METHOD_WORDS = new Set([
  'cashback',
  'coupon',
  'coupons',
  'voucher',
  'vouchers',
  'deal',
  'deals',
  'loyalty',
  'reward',
  'rewards',
  'social',
  'email',
  'content',
  'blog',
  'blogs',
  'influencer',
  'influencers',
  'display',
  'search',
  'comparison',
  'websites',
  'sites',
  'website',
  'apps',
  'app',
  'sub-networks',
  'subnetworks',
  'mobile',
  'discount',
  'discounts',
  'code',
  'codes',
  'traffic',
  'ads',
  'advertising',
  'newsletter',
  'newsletters',
  'push',
  'sms',
  'native',
  // #4419: neutral nouns from the repo's Involve text models. Nouns cannot let a
  // negation through, because a negation is never a method word.
  'sub-network',
  'subnetwork',
  'incentivised',
  'incentivized',
  'extension',
  'extensions',
  'software',
  'notification',
  'notifications',
  'engine',
  'engines',
  'marketing',
  'promo',
  'promos',
]);

/** The method phrases whose words are not method words on their own. */
const METHOD_PAIRS = new Set(['social media', 'price comparison']);

/** Item separators: commas, slashes, "&", "+", " and " and " or ". */
const ITEM_SEPARATOR = /\s*(?:,|\/|&|\+)\s*|\s+(?:and|or)\s+/;

/** Digits, brackets, "*", "?" and "!" never belong to the clean shape. */
const FORBIDDEN_CHARACTER = /[0-9()[\]{}*?!]/;

/** An allow heading starts with an allow word, so "Was allowed:" does not qualify. */
const ALLOW_HEADING_START = /^(?:allowed|permitted|accepted|approved)(?![a-z])/;

/**
 * A colon-less allow heading: the whole line is an allow word and then heading
 * words only, such as "Allowed promotion methods". No blocklist word can match,
 * because none is in the pattern. "marketing" is accepted, as in the parser's
 * own qualifier, so the parser and this check agree on the heading.
 */
const BARE_ALLOW_HEADING =
  /^(?:allowed|permitted|accepted|approved)(?:\s+(?:promotion|promotional|marketing|methods?|traffic|sources?|types?|channels?))+$/;

/**
 * #4419: a colon heading must also match this, so "Allowed with advertiser
 * consent, allowed methods:" ends the reach. `*` (not `+`) keeps a lone
 * "Allowed:" qualifying.
 */
const COLON_ALLOW_HEADING =
  /^(?:allowed|permitted|accepted|approved)(?:\s+(?:promotion|promotional|marketing|methods?|traffic|sources?|types?|channels?))*$/;

/**
 * #4419 review: a deny heading starts a new section ("Prohibited promotion
 * methods", "Not allowed", "Not allowed: Email"). It ends the allow list but
 * does not negate it, so the trailing-negation check skips it.
 */
const DENY_HEADING =
  /^(?:strictly\s+)?(?:not\s+allowed|not\s+permitted|not\s+accepted|prohibited|forbidden|restricted|banned|disallowed|unacceptable)(?:\s+(?:promotion|promotional|marketing|methods?|traffic|sources?|types?|channels?))*$/;

// #4419 review r2 F10: a one-line deny whose items do not refer back to the allow list starts a new section.
const REFERS_BACK =
  /(?<![a-z])(?:above|all|any|anything|every|everything|both|these|those|same|aforementioned|listed|mentioned)(?![a-z])/;

/**
 * The partner text as lines: lower case, one apostrophe, "cashback" for "cash
 * back" and "cash-back", no list marker. A whitespace-only line is a blank line
 * (null), which ends a heading's reach. A line that is only markup is not blank.
 * Tags are removed before entities are decoded (partnerTermsPlainText), so an
 * encoded tag such as &lt;span&gt; stays text for the blocklist and the method
 * word check. Decoding first would let its contents vanish with the tag.
 */
function readableLines(description: unknown): Array<string | null> {
  if (typeof description !== 'string') return [];
  const lines: Array<string | null> = [];
  for (const raw of description.slice(0, 20_000).split(/\r\n?|\n/)) {
    if (raw.trim() === '') {
      lines.push(null);
      continue;
    }
    for (const plain of partnerTermsPlainText(raw).split('\n')) {
      const line = normalisePartnerDashes(plain.toLowerCase())
        .replace(FULL_WIDTH_COLON, ':')
        .replace(APOSTROPHE_LIKE, "'")
        .replace(/cash[\s-]+back/g, 'cashback')
        .replace(LIST_MARKER, '')
        .trim();
      if (line !== '') lines.push(line);
    }
  }
  return lines;
}

/**
 * An allow heading starts with an allow word and has no blocklist word, digit,
 * bracket or colon.
 */
function isAllowHeading(text: string): boolean {
  return (
    ALLOW_HEADING_START.test(text) &&
    !FORBIDDEN_CHARACTER.test(text) &&
    !text.includes(':') &&
    !CASHBACK_BLOCKING_WORD.test(text)
  );
}

/** True when every item is made only of method words or method phrases. */
function isMethodList(text: string): boolean {
  const items = text
    .split(ITEM_SEPARATOR)
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return items.length > 0 && items.every(isMethodItem);
}

/** One item, read word by word in one pass, so no backtracking. */
function isMethodItem(item: string): boolean {
  const words = item.split(/\s+/);
  for (let i = 0; i < words.length; i += 1) {
    const pair = `${words[i]} ${words[i + 1] ?? ''}`;
    if (METHOD_PAIRS.has(pair)) {
      i += 1;
    } else if (!METHOD_WORDS.has(words[i])) {
      return false;
    }
  }
  return true;
}

/** A bare deny heading with a line after it, or `<deny heading>: <items>` whose items do not refer back to the list. */
function startsDenySection(
  line: string,
  next: string | null | undefined,
): boolean {
  const colon = line.indexOf(':');
  if (colon === -1) return DENY_HEADING.test(line) && typeof next === 'string';
  return (
    DENY_HEADING.test(line.slice(0, colon).trim()) &&
    !REFERS_BACK.test(line.slice(colon + 1))
  );
}

/**
 * True only when every line that names cashback has the one known shape: (a) a
 * list line under an allow heading, or (b) `<allow heading>: <items>` on one
 * line, with method words only in the items. A heading reaches down only
 * through method lists. A blank line, another heading, or any line that is not
 * a method list ends it, so "Not allowed", "Restricted" and "- Not allowed" all
 * end the reach before a cashback item. The blocklist runs on every cashback
 * line as a second gate. A text that never names cashback is not a Yes.
 *
 * #4419: strikethrough markup on the raw text refuses the whole text. A list
 * still open under an allow heading also refuses a negation that ends it ("All
 * of the above are prohibited"). A deny heading ("Not allowed", "Prohibited
 * promotion methods: Email") starts a new section: it ends the list without
 * refusing it, as the colon form ("Prohibited promotion methods:") already
 * does. That is partial by design: a negation after a blank line or a deny
 * heading, or one with no blocklist word, is not seen.
 */
function cleanCashbackAllowed(description: unknown): boolean {
  if (
    typeof description === 'string' &&
    STRIKETHROUGH.test(description.slice(0, 20_000))
  ) {
    return false;
  }
  let heading: string | null = null;
  let listOpen = false;
  let named = false;
  const lines = readableLines(description);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === null) {
      heading = null;
      listOpen = false;
      continue;
    }
    if (line.endsWith(':')) {
      const text = line.slice(0, -1).trim();
      if (CASHBACK_MENTION.test(text)) return false;
      const valid = isAllowHeading(text) && COLON_ALLOW_HEADING.test(text);
      heading = valid ? text : null;
      listOpen = valid;
      continue;
    }
    if (BARE_ALLOW_HEADING.test(line)) {
      heading = line;
      listOpen = true;
      continue;
    }
    if (!CASHBACK_MENTION.test(line)) {
      const colon = line.indexOf(':');
      if (colon !== -1) {
        const head = line.slice(0, colon).trim();
        if (
          isAllowHeading(head) &&
          COLON_ALLOW_HEADING.test(head) &&
          isMethodList(line.slice(colon + 1))
        ) {
          heading = null;
          listOpen = true;
          continue;
        }
      }
      if (!isMethodList(line)) {
        if (
          listOpen &&
          CASHBACK_BLOCKING_WORD.test(line) &&
          !startsDenySection(line, lines[index + 1])
        ) {
          return false;
        }
        heading = null;
        listOpen = false;
      }
      continue;
    }
    named = true;
    if (FORBIDDEN_CHARACTER.test(line) || CASHBACK_BLOCKING_WORD.test(line)) {
      return false;
    }
    const colon = line.indexOf(':');
    if (colon === -1) {
      if (heading === null || !isMethodList(line)) return false;
      continue;
    }
    const head = line.slice(0, colon).trim();
    if (
      CASHBACK_MENTION.test(head) ||
      !isAllowHeading(head) ||
      !COLON_ALLOW_HEADING.test(head)
    ) {
      return false;
    }
    if (!isMethodList(line.slice(colon + 1))) return false;
    heading = null;
    listOpen = true;
  }
  return named;
}

/** The intake of a NEW Involve programme, read from its offer description. */
export function involveProgrammeIntake(
  row: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): ProgrammeIntake {
  if (!isProgrammeIntakeRulesEnabled(env)) {
    return { insert: true, cashbackAllowed: null };
  }
  const rule = parsePartnerTerms(row.description).cashback;
  if (rule === 'allowed') {
    return cleanCashbackAllowed(row.description)
      ? { insert: true, cashbackAllowed: true }
      : { insert: false };
  }
  if (rule === 'prohibited') return { insert: true, cashbackAllowed: false };
  return { insert: false };
}

/** The intake of a NEW AccessTrade campaign, by the list it came from. */
export function accesstradeProgrammeIntake(
  affiliated: boolean,
  env: NodeJS.ProcessEnv = process.env,
): ProgrammeIntake {
  if (!isProgrammeIntakeRulesEnabled(env) || affiliated) {
    return { insert: true, cashbackAllowed: null };
  }
  return { insert: false };
}

/**
 * The sync update with the intake's answer. The answer rides `$setOnInsert`
 * only, so a stored programme's answer is never touched.
 */
export function withIntakeAnswer(
  update: ManagedAffiliateSyncUpdate,
  intake: ProgrammeIntake,
): ManagedAffiliateSyncUpdate {
  if (!intake.insert || intake.cashbackAllowed === null) return update;
  return mongoose.trusted({
    $set: update.$set,
    $setOnInsert: {
      ...update.$setOnInsert,
      cashback_allowed: intake.cashbackAllowed,
    },
  });
}

/** #3884 slice 2: the slice 1 clean Yes, read on the partner's current terms. */
export function involveTermsAllowCashback(description: unknown): boolean {
  return (
    parsePartnerTerms(description).cashback === 'allowed' &&
    cleanCashbackAllowed(description)
  );
}
