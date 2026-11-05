/**
 * #2839 — the customer-facing shop name, derived at read time.
 *
 * Partner feeds name a shop after its affiliate programme ("Adidas MY - CPS",
 * "Shopee TH (KOL) - CPS"). Customers should see the shop ("Adidas", "Shopee").
 * This module strips the programme text for display only: the stored
 * `offer_name` / `offer_name_display` are never rewritten, and nothing here
 * touches tracking, mint or conversion identity.
 *
 * Rules, each evidenced by the production list in #2839 (27 Sep 2026). They are
 * applied from the end of the name, repeatedly, and a rule never fires if it
 * would leave the name empty:
 *
 * 1. A payout-model suffix: " - CPS", " - CPA + CPS", " CPS", " (CPS)"
 *    (CPS, CPA, CPL, CPI, CPC, CPO, CPM).
 * 2. A trailing parenthesised tag whose whole content is a known tag:
 *    a market code or country name ("(MY)", "(Malaysia)"), "Global",
 *    "International", "NEW", "General", "KOL", "Deeplinkable",
 *    "Non-deeplinkable". Any other parenthesis ("Omio (GoEuro)") is kept.
 * 3. A trailing upper-case market code as its own word ("Adidas MY"), from
 *    MARKET_CODES only — never every ISO code ("FusionHome AI" keeps "AI").
 *    A "Bonus" word right before it goes with it ("Shopee Bonus ID").
 * 4. A trailing "Global" / "International" word ("Lightinthebox Global").
 *
 * Deliberately NOT stripped: a bare country name outside parentheses
 * ("Watsons Malaysia", "HP India", "Singapore Airlines"). That is too often
 * the brand's own name, and #2839 lists those as reading fine.
 */

/** Market codes seen as programme tags in #2839. Upper-case only. */
const MARKET_CODES = [
  'TH',
  'MY',
  'SG',
  'ID',
  'PH',
  'VN',
  'TW',
  'HK',
  'IN',
] as const;

const COUNTRY_NAME_TO_CODE: Readonly<Record<string, string>> = {
  thailand: 'TH',
  malaysia: 'MY',
  singapore: 'SG',
  indonesia: 'ID',
  philippines: 'PH',
  vietnam: 'VN',
  'viet nam': 'VN',
  taiwan: 'TW',
  'hong kong': 'HK',
  india: 'IN',
};

/** Tags that name no market: the programme is sold everywhere it is listed. */
const MARKETLESS_TAGS = new Set(['global', 'international']);
/** Tags that describe the programme, not the shop. */
const PROGRAMME_TAGS = new Set(['new', 'general', 'deeplinkable']);
/**
 * Sub-programmes narrower than the shop's main programme: an influencer
 * (KOL) programme, a time-boxed bonus programme, or one that cannot deep-link.
 * Used to rank duplicates; the name is stripped the same way either way.
 */
const LIMITED_PROGRAMME_TAGS = new Set(['kol', 'non-deeplinkable', 'bonus']);

/** The payout models' last letters: CPS, CPA, CPL, CPI, CPC, CPO, CPM. */
const PAYOUT_MODEL_LETTERS = 'SALICOM';
const PAYOUT_MODEL = `CP[${PAYOUT_MODEL_LETTERS}]`;
const DASH_PAYOUT_SUFFIX = new RegExp(
  `\\s*-\\s*${PAYOUT_MODEL}(?:\\s*\\+\\s*${PAYOUT_MODEL})*$`,
);
const BARE_PAYOUT_SUFFIX = new RegExp(
  `\\s+\\(?${PAYOUT_MODEL}(?:\\s*\\+\\s*${PAYOUT_MODEL})*\\)?$`,
);
const PAREN_SUFFIX = /\s*\(([^()]+)\)$/;
const MARKET_CODE_SUFFIX = new RegExp(
  `\\s+(?:(Bonus)\\s+)?(${MARKET_CODES.join('|')})$`,
);
const MARKETLESS_WORD_SUFFIX = /\s+(Global|International)$/i;

/**
 * #5549: every word the programme text this module strips can be made of,
 * lower case, each once: the payout models, the market codes, the country
 * names' words, and the tags' words ("non-deeplinkable" is "non" and
 * "deeplinkable"). The brand match reads a brand stored with any of them
 * after its name ("The Body Shop TH") as a same-name candidate; the rule
 * then decides. A superset of what is stripped, never less.
 */
export const PARTNER_PROGRAMME_TEXT_WORDS: readonly string[] = [
  ...new Set(
    [
      ...[...PAYOUT_MODEL_LETTERS].map((letter) => `cp${letter}`),
      ...MARKET_CODES,
      ...Object.keys(COUNTRY_NAME_TO_CODE),
      ...MARKETLESS_TAGS,
      ...PROGRAMME_TAGS,
      ...LIMITED_PROGRAMME_TAGS,
    ].flatMap((text) =>
      text
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter(Boolean),
    ),
  ),
];

export type ParsedPartnerProgrammeName = {
  /** The shop name with programme text removed. */
  name: string;
  /** ISO-2 market codes the programme text named, in the order found. */
  marketTags: string[];
  /** True when the programme text marks a narrower sub-programme. */
  limitedProgramme: boolean;
};

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function parsePartnerProgrammeName(
  raw: string | null | undefined,
): ParsedPartnerProgrammeName {
  let name = typeof raw === 'string' ? collapseWhitespace(raw) : '';
  const marketTags: string[] = [];
  let limitedProgramme = false;
  const addMarket = (code: string) => {
    if (!marketTags.includes(code)) marketTags.push(code);
  };

  for (let changed = true; changed && name;) {
    changed = false;
    const strip = (match: RegExpExecArray | null): boolean => {
      if (!match || match.index === 0) return false;
      const rest = name.slice(0, match.index).trim();
      if (!rest) return false;
      name = rest;
      changed = true;
      return true;
    };

    if (strip(DASH_PAYOUT_SUFFIX.exec(name))) continue;
    if (strip(BARE_PAYOUT_SUFFIX.exec(name))) continue;

    const paren = PAREN_SUFFIX.exec(name);
    if (paren) {
      const tag = collapseWhitespace(paren[1]).toLowerCase();
      const upper = tag.toUpperCase();
      const code = (MARKET_CODES as readonly string[]).includes(upper)
        ? upper
        : COUNTRY_NAME_TO_CODE[tag];
      const known =
        Boolean(code) ||
        MARKETLESS_TAGS.has(tag) ||
        PROGRAMME_TAGS.has(tag) ||
        LIMITED_PROGRAMME_TAGS.has(tag);
      if (known && strip(paren)) {
        if (code) addMarket(code);
        if (LIMITED_PROGRAMME_TAGS.has(tag)) limitedProgramme = true;
        continue;
      }
    }

    const marketCode = MARKET_CODE_SUFFIX.exec(name);
    if (strip(marketCode)) {
      addMarket(marketCode![2]);
      if (marketCode![1]) limitedProgramme = true;
      continue;
    }

    if (strip(MARKETLESS_WORD_SUFFIX.exec(name))) continue;
  }

  return { name, marketTags, limitedProgramme };
}

/**
 * The name a customer sees for a shop: the linked Brand's name, else the admin
 * display name, else the partner programme name — the last two with programme
 * text stripped. Empty only when every source is empty.
 */
export function resolveCustomerOfferName(source: {
  brandName?: string | null;
  offer_name_display?: string | null;
  offer_name?: string | null;
}): string {
  const brandName =
    typeof source.brandName === 'string'
      ? collapseWhitespace(source.brandName)
      : '';
  if (brandName) return brandName;
  const display = parsePartnerProgrammeName(source.offer_name_display).name;
  if (display) return display;
  return parsePartnerProgrammeName(source.offer_name).name;
}
