import { createHash } from 'node:crypto';

/**
 * #3130 slice D: the promotion methods a partner programme allows or
 * prohibits, and a conservative reading of the partner's own terms text.
 *
 * Owner decision (3 Oct 2026): an operator records each programme's rules in
 * admin from the partner's terms, dated and with a source link. There is no
 * terms scraping. The reading here only parses text the partner sync already
 * receives (the Involve offer description), so the admin can show what the
 * text appears to say, notice when it changes, and refuse to put a programme
 * live when the new text reads as prohibiting cashback.
 *
 * The reading is deliberately conservative: a method counts as prohibited or
 * allowed only when the text names it under a clear heading or next to a
 * clear verb, and a method named both ways counts as prohibited. Anything
 * else is `unknown`, never `allowed`.
 */

/** Closed vocabulary of promotion methods, with the label the admin shows. */
export const PROMOTION_METHODS = [
  { key: 'cashback', label: 'Cashback' },
  { key: 'incentivised_loyalty', label: 'Incentivised traffic / Loyalty' },
  { key: 'coupon_codes', label: 'Coupon and discount codes' },
  { key: 'social_media', label: 'Social media' },
  { key: 'chat_apps', label: 'Chat apps (for example LINE)' },
  { key: 'email', label: 'Email' },
  { key: 'search_ads', label: 'Search ads and brand bidding' },
  { key: 'display_ads', label: 'Display ads and pop-ups' },
  { key: 'content_sites', label: 'Content sites and blogs' },
  { key: 'sub_network', label: 'Sub-network' },
  { key: 'browser_extension', label: 'Browser extensions and software' },
  { key: 'push_notifications', label: 'Push notifications' },
] as const;

export type PromotionMethod = (typeof PROMOTION_METHODS)[number]['key'];

export const PROMOTION_METHOD_KEYS: readonly PromotionMethod[] =
  PROMOTION_METHODS.map((method) => method.key);

export function isPromotionMethod(value: unknown): value is PromotionMethod {
  return (
    typeof value === 'string' &&
    (PROMOTION_METHOD_KEYS as readonly string[]).includes(value)
  );
}

/** Methods whose prohibition means a cashback site may not promote it. */
export const CASHBACK_METHODS: readonly PromotionMethod[] = [
  'cashback',
  'incentivised_loyalty',
];

export type CashbackRule = 'allowed' | 'prohibited' | 'unknown';

export type PartnerTermsParse = {
  /** `parsed` when a heading or a clear verb was found; else `unparsed`. */
  parse_status: 'parsed' | 'unparsed';
  allowed_methods: PromotionMethod[];
  prohibited_methods: PromotionMethod[];
  cashback: CashbackRule;
};

/** Longest partner text kept on a record (the offer schema's own limit). */
export const PARTNER_TERMS_TEXT_MAX = 4000;
/** Longest text the reader looks at; partner copy is far shorter. */
const PARSE_INPUT_MAX = 20_000;
/** Longest stretch after a heading that still belongs to it. */
const SECTION_MAX = 800;

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&nbsp;': ' ',
  '&#39;': "'",
  '&apos;': "'",
  '&quot;': '"',
  '&lt;': '<',
  '&gt;': '>',
};

/**
 * The partner text as plain lines: tags removed (block tags become line
 * breaks), a few entities decoded, spaces collapsed, empty lines dropped.
 */
export function partnerTermsPlainText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const text = raw
    .slice(0, PARSE_INPUT_MAX)
    .replace(/<\s*(?:br|li)\b[^>]*>/gi, '\n')
    .replace(/<\s*\/\s*(?:p|li|div|h[1-6]|tr|ul|ol)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|nbsp|#39|apos|quot|lt|gt);/gi, (entity) => {
      return ENTITIES[entity.toLowerCase()] ?? entity;
    })
    .replace(/\r\n?/g, '\n');
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v ]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/**
 * SHA-256 of the plain, lower-cased text. Whitespace and markup changes do
 * not change it, so they never count as the partner changing its terms.
 */
export function partnerTermsHash(raw: unknown): string {
  return createHash('sha256')
    .update(partnerTermsPlainText(raw).toLowerCase(), 'utf8')
    .digest('hex');
}

/** The text a record keeps, bounded like `offer.partner_description`. */
export function partnerTermsTextForRecord(raw: unknown): string {
  return partnerTermsPlainText(raw).slice(0, PARTNER_TERMS_TEXT_MAX);
}

/** #4419: dash-like characters read as "-", and the invisible soft hyphen is removed. */
const DASH_LIKE = new RegExp(
  `[${[0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2212, 0xfe63, 0xff0d]
    .map((code) => String.fromCharCode(code))
    .join('')}]`,
  'g',
);
const SOFT_HYPHEN = new RegExp(String.fromCharCode(0x00ad), 'g');

/**
 * #4419: applied to the text the reader matches, never inside
 * partnerTermsPlainText, which partnerTermsHash hashes. Changing the hash input
 * would make every synced en-dash text look changed by the partner.
 */
export function normalisePartnerDashes(text: string): string {
  return text.replace(SOFT_HYPHEN, '').replace(DASH_LIKE, '-');
}

const METHOD_PATTERNS: ReadonlyArray<[PromotionMethod, RegExp]> = [
  ['cashback', /cash\s?-?\s?back/],
  ['incentivised_loyalty', /incentivi[sz]ed|(?<![a-z])loyalty(?![a-z])/],
  [
    'coupon_codes',
    /(?<![a-z])coupons?(?![a-z])|(?<![a-z])vouchers?(?![a-z])|discount\s+codes?|promo(?:tion(?:al)?)?\s+codes?/,
  ],
  ['social_media', /social\s+(?:media|network(?:ing)?)/],
  [
    'chat_apps',
    /chat\s+apps?|messaging\s+apps?|instant\s+messag|whatsapp|telegram|messenger|(?<![a-z])line\s+(?:oa|official|groups?|chats?|app)(?![a-z])/,
  ],
  [
    'email',
    /(?<![a-z])e-?mails?(?![a-z])|e-?mail\s+marketing|newsletters?|(?<![a-z])edm(?![a-z])/,
  ],
  [
    'search_ads',
    /(?<![a-z])sem(?![a-z])|search\s+engine\s+marketing|(?<![a-z])ppc(?![a-z])|paid\s+search|search\s+ads?(?![a-z])|brand(?:ed)?\s+(?:keyword\s+)?bidding|keyword\s+bidding|google\s+ads/,
  ],
  [
    'display_ads',
    /display\s+(?:ads?|advertising|banners?|network)|banner\s+ads?|native\s+ads?|pop-?\s?(?:ups?|unders?)(?![a-z])/,
  ],
  [
    'content_sites',
    /content\s+(?:sites?|websites?|publishers?)|(?<![a-z])blogs?(?![a-z])|review\s+sites?|comparison\s+sites?/,
  ],
  ['sub_network', /sub-?\s?networks?/],
  [
    'browser_extension',
    /(?<![a-z])extensions?(?![a-z])|toolbars?|(?<![a-z])software(?![a-z])|plug-?\s?ins?(?![a-z])/,
  ],
  ['push_notifications', /push\s+notifications?|web\s+push/],
];

const PROHIBIT_VERB =
  'not\\s+allowed|disallowed|not\\s+permitted|prohibited|forbidden|restricted|unacceptable|not\\s+accepted';
const ALLOW_VERB =
  '(?<!not\\s)(?<!dis)(?<!un)(?:allowed|permitted|accepted|acceptable)';
const QUALIFIER =
  '(?:promotion(?:al)?|marketing|traffic)?\\s*(?:methods?|channels?|sources?|types?)';

/**
 * A heading: the verb, optionally followed by a qualifier, then a colon; or
 * verb plus qualifier at the end of a line; or qualifier then verb. A bare
 * "allowed" at the end of a sentence is not a heading.
 */
const HEADING = new RegExp(
  [
    `(?<![a-z])(?<verb1>${PROHIBIT_VERB}|${ALLOW_VERB})(?:\\s+${QUALIFIER})?\\s*[:：]`,
    `(?<![a-z])(?<verb2>${PROHIBIT_VERB}|${ALLOW_VERB})\\s+${QUALIFIER}\\s*(?:\\n|$)`,
    `(?<![a-z])${QUALIFIER}\\s*[-–]?\\s*(?<verb3>${PROHIBIT_VERB}|${ALLOW_VERB})\\s*(?:[:：]|\\n|$)`,
  ].join('|'),
  'g',
);

const INLINE_PROHIBIT = new RegExp(
  `(?<method>cash\\s?-?\\s?back|incentivi[sz]ed|(?<![a-z])loyalty)[^.\\n]{0,40}?(?<![a-z])(?:${PROHIBIT_VERB})(?![a-z])`,
  'g',
);
const INLINE_NO =
  /(?<![a-z])no\s+(?<method>cash\s?-?\s?back|incentivi[sz]ed|loyalty)/g;
const INLINE_ALLOW = new RegExp(
  `cash\\s?-?\\s?back[^.\\n]{0,30}?(?<![a-z])${ALLOW_VERB}(?![a-z])`,
);

function isProhibitVerb(verb: string): boolean {
  return new RegExp(`^(?:${PROHIBIT_VERB})$`).test(verb.replace(/\s+/g, ' '));
}

function methodsIn(text: string): Set<PromotionMethod> {
  const found = new Set<PromotionMethod>();
  for (const [method, pattern] of METHOD_PATTERNS) {
    if (pattern.test(text)) found.add(method);
  }
  return found;
}

/**
 * The part of a heading's text that is its list: the rest of the heading's
 * own line, then each line until one that starts a new labelled block
 * ("Commission: 5%"), so unrelated copy after the list is not read into it.
 */
function sectionLines(section: string): string {
  const [first, ...rest] = section.split('\n');
  const kept = [first];
  for (const line of rest) {
    if (/^[^:：]{1,60}[:：]/.test(line)) break;
    kept.push(line);
  }
  return kept.join('\n');
}

function inlineMethod(raw: string): PromotionMethod {
  return /cash/.test(raw) ? 'cashback' : 'incentivised_loyalty';
}

/**
 * Reads the partner's terms text. Unknown or unparseable text is `unknown`
 * with no methods; nothing is ever read as allowed by default.
 */
export function parsePartnerTerms(raw: unknown): PartnerTermsParse {
  const text = normalisePartnerDashes(partnerTermsPlainText(raw).toLowerCase());
  const prohibited = new Set<PromotionMethod>();
  const allowed = new Set<PromotionMethod>();
  let signal = false;

  const headings = [...text.matchAll(HEADING)].map((match) => {
    const verb =
      match.groups?.verb1 ?? match.groups?.verb2 ?? match.groups?.verb3 ?? '';
    return {
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      prohibits: isProhibitVerb(verb),
    };
  });
  headings.forEach((heading, index) => {
    const next = headings[index + 1]?.start ?? text.length;
    const section = sectionLines(
      text.slice(heading.end, Math.min(next, heading.end + SECTION_MAX)),
    );
    signal = true;
    for (const method of methodsIn(section)) {
      (heading.prohibits ? prohibited : allowed).add(method);
    }
  });

  for (const match of text.matchAll(INLINE_PROHIBIT)) {
    signal = true;
    prohibited.add(inlineMethod(match.groups?.method ?? ''));
  }
  for (const match of text.matchAll(INLINE_NO)) {
    signal = true;
    prohibited.add(inlineMethod(match.groups?.method ?? ''));
  }
  if (INLINE_ALLOW.test(text)) {
    signal = true;
    allowed.add('cashback');
  }

  // A method named both ways counts as prohibited: the safe reading.
  for (const method of prohibited) allowed.delete(method);

  const ordered = (set: Set<PromotionMethod>) =>
    PROMOTION_METHOD_KEYS.filter((key) => set.has(key));

  let cashback: CashbackRule = 'unknown';
  if (CASHBACK_METHODS.some((method) => prohibited.has(method))) {
    cashback = 'prohibited';
  } else if (allowed.has('cashback')) {
    cashback = 'allowed';
  }

  return {
    parse_status: signal ? 'parsed' : 'unparsed',
    allowed_methods: ordered(allowed),
    prohibited_methods: ordered(prohibited),
    cashback,
  };
}

/** "Cashback, Sub-network" for a list of method keys. */
export function promotionMethodLabels(
  methods: readonly string[] | undefined,
): string {
  return (methods ?? [])
    .map(
      (key) =>
        PROMOTION_METHODS.find((method) => method.key === key)?.label ?? key,
    )
    .join(', ');
}
