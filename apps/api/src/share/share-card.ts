import {
  REFERRAL_CODE_FORMAT,
  normalizeReferralCode,
} from 'src/common/referral-code';
import { resolvePublicOfferLogo } from 'src/offer/offer-logo.util';
import { resolveOfferCashbackLabel } from 'src/offer/top-brand.contract';
import { normalizeQuestType, type QuestType } from 'src/point/quest-type';
import { normalizeReferralLinkValue } from 'src/user/referral-link-open';
import { cutMoney2 } from 'src/withdraw/cut-money';

/**
 * What a smart link (`/q/<quest>`, `/s/<shop>`, `/i/<code>`) shows in a chat
 * app's link preview.
 *
 * NO MEMBER DATA, by construction. The quest and shop fields below are named
 * subsets of the allowlists the anonymous `GET /point/...` and `GET /offer/:id`
 * reads already publish (`share-card.spec.ts` pins that), and an invite card
 * is the same for every code: it never looks up, and so can never show, who
 * sent it.
 */

/** Fields the quest card reads. A strict subset of PUBLIC_QUEST_FIELDS. */
export const SHARE_QUEST_FIELDS = [
  '_id',
  'quest_type',
  'description_en',
  'description_th',
  'end_date',
  'rewards',
] as const;

/**
 * Fields the shop card reads from the `GET /offer/:id` answer. A strict subset
 * of PUBLIC_OFFER_DETAIL_FIELDS: the banner pair is read only so
 * resolvePublicOfferLogo can refuse a banner copied into a logo slot. The rate
 * reads the member-rate fields only (#3129), never the partner's `commissions`.
 */
export const SHARE_OFFER_FIELDS = [
  '_id',
  'offer_name',
  'offer_name_display',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'commission_store',
  'product_type',
] as const;

/** Consecutive ranks paying the same prize, as the Quest page lists them. */
export type PrizeBand = {
  from: number;
  to: number;
  amount: number;
  currency: string;
};

type CardText = { title: string; description: string };

export type ShareCard =
  | (CardText & {
      kind: 'quest';
      id: string;
      questType: QuestType;
      /** Sponsor quests lead with their own line; GGQ uses the house line. */
      headlineTh: string;
      bands: PrizeBand[];
      /** ISO instant, or null when the quest has no end. */
      endsAt: string | null;
      ended: boolean;
    })
  | (CardText & {
      kind: 'shop';
      id: string;
      name: string;
      /** "7%" or "USD 17.64", or '' when the offer has no member rate (#3129). */
      cashback: string;
      logoUrl: string;
    })
  | (CardText & { kind: 'invite'; code: string })
  | (CardText & { kind: 'generic' });

const BANGKOK = 'Asia/Bangkok';
const GGQ_TITLE = 'GoGoQuest · Shop & Get Bonus';
const GGQ_LEAD = 'Shop 1 baht = 1 point';
const GGQ_HEADLINE_TH = 'ช้อป 1 บาท = 1 คะแนน';
const TITLE_GRAPHEMES = 70;
const DESCRIPTION_GRAPHEMES = 120;

/**
 * A base character with the combining marks that sit on it. Thai vowel and
 * tone marks are combining marks, so cutting between clusters never strands
 * one without its consonant.
 */
const CLUSTER = /\P{M}\p{M}*/gu;

/** `value` as user-perceived characters (a close-enough grapheme split). */
export function textClusters(value: string): string[] {
  return value.match(CLUSTER) ?? [];
}

/**
 * A Mongo id as a URL carries it: exactly 24 hex characters. Stricter than
 * mongoose's isValidObjectId, which also accepts any 12-character string.
 */
export function isObjectIdHex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Collapse whitespace and cut to `max` user-perceived characters. */
export function clipText(value: unknown, max: number): string {
  const text =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  const parts = textClusters(text);
  if (parts.length <= max) return text;
  return `${parts
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

/** Whole baht, grouped. #3106: cut, never rounded up (1,499.99 is 1,499). */
function groupNumber(value: number): string {
  return Math.trunc(cutMoney2(value)).toLocaleString('en-US');
}

function currencyWord(currency: string): string {
  return currency === 'THB' ? 'baht' : currency;
}

/** "31 Oct" in Bangkok, never "N days left": chat apps cache previews. */
function roundDateEn(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: BANGKOK,
  }).format(new Date(iso));
}

/**
 * `rewards` → the ladder the Quest page draws: one row per run of consecutive
 * ranks paying the same amount ("4–5 · 400"). Only the three public reward
 * fields are read; anything else on a row is ignored.
 */
export function prizeBands(rewards: unknown): PrizeBand[] {
  if (!Array.isArray(rewards)) return [];
  const byRank = new Map<number, { amount: number; currency: string }>();
  for (const row of rewards) {
    if (!row || typeof row !== 'object') continue;
    const { rank, reward, currency } = row as Record<string, unknown>;
    const r = Number(rank);
    const amount = Number(reward);
    if (!Number.isSafeInteger(r) || r < 1 || byRank.has(r)) continue;
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const code =
      typeof currency === 'string' && /^[A-Z]{3}$/.test(currency.trim())
        ? currency.trim()
        : 'THB';
    byRank.set(r, { amount, currency: code });
  }

  const bands: PrizeBand[] = [];
  for (const rank of [...byRank.keys()].sort((a, b) => a - b)) {
    const { amount, currency } = byRank.get(rank)!;
    const last = bands[bands.length - 1];
    if (
      last &&
      last.to + 1 === rank &&
      last.amount === amount &&
      last.currency === currency
    ) {
      last.to = rank;
    } else {
      bands.push({ from: rank, to: rank, amount, currency });
    }
  }
  return bands;
}

function validDate(value: unknown): Date | null {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function genericCard(): ShareCard {
  return {
    kind: 'generic',
    title: 'GoGoCash · Shop online, get cashback',
    description:
      'Cashback on every order from the shops you already love. Join GoGoCash free.',
  };
}

/** A non-draft quest row (SHARE_QUEST_FIELDS only), or null → generic. */
export function questCard(
  quest: Record<string, unknown> | null | undefined,
  now: Date,
): ShareCard {
  const id = quest?._id == null ? '' : String(quest._id);
  if (!quest || !isObjectIdHex(id)) return genericCard();

  const questType = normalizeQuestType(quest.quest_type);
  const ownLine =
    questType === 'sponsor' ? clipText(quest.description_en, 60) : '';
  const ownLineTh =
    questType === 'sponsor' ? clipText(quest.description_th, 32) : '';
  const bands = prizeBands(quest.rewards);
  const end = validDate(quest.end_date);
  const ended = end != null && end.getTime() < now.getTime();

  const segments = [ownLine || GGQ_LEAD];
  if (bands.length) {
    const topRank = bands[bands.length - 1].to;
    const top = bands.reduce((best, band) =>
      band.amount > best.amount ? band : best,
    );
    const prize = `${groupNumber(top.amount)} ${currencyWord(top.currency)}`;
    segments.push(
      topRank === 1
        ? `the winner gets ${prize}`
        : `top ${topRank} win up to ${prize}`,
    );
  }
  if (end) {
    segments.push(
      `${ended ? 'Round ended' : 'Round ends'} ${roundDateEn(end.toISOString())}`,
    );
  }

  return {
    kind: 'quest',
    id: id.toLowerCase(),
    questType,
    title: clipText(
      ownLine ? `GoGoQuest · ${ownLine}` : GGQ_TITLE,
      TITLE_GRAPHEMES,
    ),
    description: clipText(segments.join(' · '), DESCRIPTION_GRAPHEMES),
    headlineTh: ownLineTh || GGQ_HEADLINE_TH,
    bands,
    endsAt: end ? end.toISOString() : null,
    ended,
  };
}

/** The `GET /offer/:id` answer (SHARE_OFFER_FIELDS only), or null → generic. */
export function shopCard(
  offer: Record<string, unknown> | null | undefined,
): ShareCard {
  const id = offer?._id == null ? '' : String(offer._id);
  if (!offer || !isObjectIdHex(id)) return genericCard();
  const name = clipText(
    offer.offer_name_display || offer.offer_name,
    TITLE_GRAPHEMES - 30,
  );
  if (!name) return genericCard();

  const cashback = resolveOfferCashbackLabel(offer);
  return {
    kind: 'shop',
    id: id.toLowerCase(),
    name,
    cashback,
    logoUrl: resolvePublicOfferLogo({
      logo: str(offer.logo),
      logo_desktop: str(offer.logo_desktop),
      logo_mobile: str(offer.logo_mobile),
      logo_circle: str(offer.logo_circle),
      banner: str(offer.banner),
      banner_mobile: str(offer.banner_mobile),
    }),
    title: cashback
      ? `${name} · up to ${cashback} cashback | GoGoCash`
      : `${name} | GoGoCash`,
    description: cashback
      ? `Shop ${name} through GoGoCash and get up to ${cashback} cashback on your order.`
      : `Shop ${name} through GoGoCash and get cashback on your order.`,
  };
}

/**
 * Letters and digits, optionally in hyphen-separated groups, and short. The
 * referral normaliser drops every other character, which would turn
 * `<script>` into the perfectly shaped `SCR1PT`; a link carrying punctuation
 * was not made by the app, so it is refused before normalising.
 */
function plainToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length <= 32 &&
    /^[0-9A-Za-z]+(?:-[0-9A-Za-z]+)*$/.test(value.trim())
  );
}

/**
 * The code in `/i/<code>`, if it has the shape of one: 6 Crockford characters
 * after the usual normalisation. Shape only — never looked up.
 */
export function inviteCode(value: unknown): string {
  if (!plainToken(value)) return '';
  const code = normalizeReferralCode(value);
  const { alphabet, length } = REFERRAL_CODE_FORMAT;
  if (code.length !== length) return '';
  return [...code].every((char) => alphabet.includes(char)) ? code : '';
}

const INVITE_TEXT: CardText = {
  title: 'A friend invited you to GoGoCash',
  description:
    'Shop through GoGoCash and keep your full cashback on every order — never less.',
};

/** Invite card for a well-formed code, generic otherwise. */
export function inviteCard(value: unknown): ShareCard {
  const code = inviteCode(value);
  if (!code) return genericCard();
  return { kind: 'invite', code, ...INVITE_TEXT };
}

/** The invite card the image is drawn from: identical for every code. */
export function inviteImageCard(): ShareCard {
  return { kind: 'invite', code: '', ...INVITE_TEXT };
}

/**
 * The `ref` a smart link carries on to the app, in the one shape the referral
 * funnel stores. Anything else is dropped rather than forwarded.
 */
export function shareRef(value: unknown): string {
  const raw: unknown = Array.isArray(value) ? value[0] : value;
  return plainToken(raw) ? normalizeReferralLinkValue(raw) : '';
}
