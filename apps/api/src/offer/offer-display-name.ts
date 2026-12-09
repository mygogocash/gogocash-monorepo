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
const MARKET_CODE_SET: ReadonlySet<string> = new Set(MARKET_CODES);

function isPayoutModelToken(token: string): boolean {
  return (
    token.length === 3 &&
    token[0] === 'C' &&
    token[1] === 'P' &&
    PAYOUT_MODEL_LETTERS.includes(token[2])
  );
}

function isPayoutChain(segment: string): boolean {
  const parts = segment.split('+');
  return (
    parts.length > 0 && parts.every((part) => isPayoutModelToken(part.trim()))
  );
}

function stripDashPayoutSuffix(name: string): string | null {
  const dashIdx = name.lastIndexOf('-');
  if (dashIdx <= 0) return null;
  if (!isPayoutChain(name.slice(dashIdx + 1))) return null;
  const rest = name.slice(0, dashIdx).trim();
  return rest || null;
}

function findPayoutChainStart(name: string, end: number): number | null {
  if (end < 3 || !isPayoutModelToken(name.slice(end - 3, end))) return null;
  let start = end - 3;
  while (start > 0) {
    let cursor = start;
    if (cursor > 0 && name[cursor - 1] === ' ') cursor -= 1;
    if (cursor <= 0 || name[cursor - 1] !== '+') break;
    cursor -= 1;
    if (cursor > 0 && name[cursor - 1] === ' ') cursor -= 1;
    if (cursor < 3 || !isPayoutModelToken(name.slice(cursor - 3, cursor))) {
      return null;
    }
    start = cursor - 3;
  }
  return start;
}

function stripBarePayoutSuffix(name: string): string | null {
  if (name.endsWith(')')) {
    const openIdx = name.lastIndexOf('(');
    if (
      openIdx > 1 &&
      name[openIdx - 1] === ' ' &&
      isPayoutChain(name.slice(openIdx + 1, -1))
    ) {
      const rest = name.slice(0, openIdx - 1).trim();
      return rest || null;
    }
  }
  const chainStart = findPayoutChainStart(name, name.length);
  if (chainStart === null || chainStart === 0 || name[chainStart - 1] !== ' ') {
    return null;
  }
  const rest = name.slice(0, chainStart - 1).trim();
  return rest || null;
}

function stripParenSuffix(
  name: string,
): { rest: string; inside: string } | null {
  if (!name.endsWith(')')) return null;
  const openIdx = name.lastIndexOf('(');
  if (openIdx <= 0) return null;
  const inside = name.slice(openIdx + 1, -1);
  if (!inside) return null;
  const rest = name.slice(0, openIdx).trim();
  return rest ? { rest, inside } : null;
}

function stripMarketCodeSuffix(
  name: string,
): { rest: string; code: string; hasBonus: boolean } | null {
  const lastSpace = name.lastIndexOf(' ');
  if (lastSpace <= 0) return null;
  const code = name.slice(lastSpace + 1);
  if (!MARKET_CODE_SET.has(code)) return null;
  const before = name.slice(0, lastSpace);
  if (before.endsWith(' Bonus') && before.length > ' Bonus'.length) {
    const rest = before.slice(0, -' Bonus'.length).trim();
    return rest ? { rest, code, hasBonus: true } : null;
  }
  const rest = before.trim();
  return rest ? { rest, code, hasBonus: false } : null;
}

function stripMarketlessWordSuffix(name: string): string | null {
  const lastSpace = name.lastIndexOf(' ');
  if (lastSpace <= 0) return null;
  const lower = name.slice(lastSpace + 1).toLowerCase();
  if (lower !== 'global' && lower !== 'international') return null;
  const rest = name.slice(0, lastSpace).trim();
  return rest || null;
}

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

    const dashStripped = stripDashPayoutSuffix(name);
    if (dashStripped !== null) {
      name = dashStripped;
      changed = true;
      continue;
    }

    const bareStripped = stripBarePayoutSuffix(name);
    if (bareStripped !== null) {
      name = bareStripped;
      changed = true;
      continue;
    }

    const paren = stripParenSuffix(name);
    if (paren) {
      const tag = collapseWhitespace(paren.inside).toLowerCase();
      const upper = tag.toUpperCase();
      const code = (MARKET_CODES as readonly string[]).includes(upper)
        ? upper
        : COUNTRY_NAME_TO_CODE[tag];
      const known =
        Boolean(code) ||
        MARKETLESS_TAGS.has(tag) ||
        PROGRAMME_TAGS.has(tag) ||
        LIMITED_PROGRAMME_TAGS.has(tag);
      if (known) {
        name = paren.rest;
        changed = true;
        if (code) addMarket(code);
        if (LIMITED_PROGRAMME_TAGS.has(tag)) limitedProgramme = true;
        continue;
      }
    }

    const marketCode = stripMarketCodeSuffix(name);
    if (marketCode) {
      name = marketCode.rest;
      changed = true;
      addMarket(marketCode.code);
      if (marketCode.hasBonus) limitedProgramme = true;
      continue;
    }

    const wordStripped = stripMarketlessWordSuffix(name);
    if (wordStripped !== null) {
      name = wordStripped;
      changed = true;
      continue;
    }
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
