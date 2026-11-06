/**
 * Brand-country page rules (admin only).
 *
 * A brand page lists every programme (offer) of one brand in one country. Each
 * programme is shown by its partner programme name, partner, highest rate (its
 * Max %, `commission_store`) and total approval days. One live programme is the
 * main link: the one the app opens for the brand. These helpers are pure so the
 * list, the page and the writes agree on the same rules.
 */
import { brandMintCircuitIsOpen } from 'src/involve/brand-mint-circuit';
import {
  isCashbackAllowedAnswered,
  isCashbackAllowedOffer,
} from 'src/offer/cashback-allowed';
import {
  resolveTrackingPeriod,
  type TrackingPeriodFields,
} from 'src/offer/tracking-period.util';
import {
  projectBrandPresentation,
  projectIntegrationWithBrandPresentation,
} from 'src/brand/brand-presentation';
import type { Brand } from 'src/brand/schemas/brand.schema';
import type { Offer } from 'src/offer/schemas/offer.schema';
import { toIso2Server } from 'src/utils/country';

import { tokensFromOffer } from '../scope/admin-geo-scope';

export type ProgrammeState =
  | 'live'
  | 'inactive'
  | 'hidden_by_partner'
  | 'pending_review'
  | 'rejected'
  | 'cashback_not_allowed';

export type ProgrammeView = {
  offer_id: string;
  name: string;
  partner: string;
  source: string;
  state: ProgrammeState;
  highest_rate: number | null;
  /** Offer max cap after the fee; null when unset or not positive. */
  max_cap: number | null;
  /** Offer currency for the max cap line (defaults to THB when blank). */
  currency: string;
  total_approval_days: number;
  approval_is_default: boolean;
  /** Tracking window ("N to confirm"). */
  tracking_days: number;
  /** Confirm / pay window ("M to pay"). */
  confirm_days: number;
  flow_type: 'three_step' | 'two_step';
  /**
   * #3980 — day the Waiting / Paused state started. Waiting uses the day the
   * programme first appeared; Paused uses `partner_hidden_at`. Null for every
   * other state, or when the date is unknown.
   */
  state_at: string | null;
  is_main: boolean;
  /** Used everywhere, so it shows under every country tab. */
  is_worldwide: boolean;
  /** Countries this link works in (ISO-2); empty for a worldwide link. */
  countries: string[];
  /** Countries where this link is the main link (filled on the brand page). */
  main_in: string[];
  /**
   * #4537: countries where it is the Primary of the order (filled on the
   * brand page). Differs from `main_in` while another program took over.
   */
  primary_in?: string[];
  /**
   * #4537: "Partner allows cashback" answered (Yes or No). A program takes
   * over from the Primary only when answered Yes (live), as Make main link.
   */
  cashback_answered?: boolean;
  /**
   * #4537: its Involve taps failed in a row at the mint circuit's threshold
   * and the circuit is still open (its 6-hour cooldown has not passed), so
   * the next program in the order is used instead.
   */
  taps_failing?: boolean;
};

export type ProgrammeOffer = TrackingPeriodFields & {
  _id?: unknown;
  countries?: string | null;
  countries_iso?: string[] | null;
  is_global?: boolean;
  offer_name?: unknown;
  offer_name_display?: unknown;
  source?: unknown;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
  cashback_allowed?: unknown;
  commission_store?: unknown;
  max_cap?: unknown;
  currency?: unknown;
  partner_hidden_at?: unknown;
  consecutive_mint_failures?: unknown;
  mint_circuit_last_failure_at?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
  /** #3984 — Brand info Upsize rollup. */
  upsize_start_date?: unknown;
  upsize_end_date?: unknown;
  upsize_start_time?: unknown;
  upsize_end_time?: unknown;
  upsize_special_commission?: unknown;
  upsize_max_cap?: unknown;
  upsize_all_product_types?: unknown;
  upsize_product_types?: unknown;
};

/** Same 30% fallback the admin program form and Fee Structure use. */
const DEFAULT_BRAND_PAGE_FEE_PERCENT = 30;

/**
 * Fee Structure % → net factor. Non-finite / out-of-range fees fall back to 30,
 * matching `useSystemFeePercent` / `reversePlatformFee` on the admin.
 */
export function resolveBrandPageFeePercent(systemFee: unknown): number {
  if (
    typeof systemFee === 'number' &&
    Number.isFinite(systemFee) &&
    systemFee >= 0 &&
    systemFee < 100
  ) {
    return systemFee;
  }
  return DEFAULT_BRAND_PAGE_FEE_PERCENT;
}

/**
 * Member net % → partner raw %, the inverse of the program page's Auto fee
 * math (`reversePlatformFee`): ceil to the next hundredth so re-applying the
 * fee never under-shoots the stored member rate.
 */
export function partnerRateFromMember(
  memberRate: number,
  feePercent: number,
): number {
  const fee = resolveBrandPageFeePercent(feePercent);
  const raw = memberRate / (1 - fee / 100);
  if (!Number.isFinite(raw)) return 0;
  const minor = Math.ceil(Number((raw * 100).toFixed(6)));
  return minor === 0 ? 0 : minor / 100;
}

/** Positive finite max cap, else null ("No max cap"). */
function programmeMaxCap(offer: { max_cap?: unknown }): number | null {
  const value = offer.max_cap;
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function programmeCurrency(offer: { currency?: unknown }): string {
  const raw = typeof offer.currency === 'string' ? offer.currency.trim() : '';
  return raw || 'THB';
}

function programmeCapLineCurrency(offer: {
  currency?: unknown;
  cap_currency?: unknown;
}): string {
  return offer.cap_currency === 'THB' || offer.cap_currency === 'USD'
    ? offer.cap_currency
    : programmeCurrency(offer);
}

function isoDay(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

/** Waiting → first appearance; Paused → partner hide instant; else none. */
function programmeStateAt(
  offer: ProgrammeOffer,
  state: ProgrammeState,
): string | null {
  if (state === 'pending_review') {
    return isoDay(offer.createdAt ?? offer.created_at);
  }
  if (state === 'hidden_by_partner') {
    return isoDay(offer.partner_hidden_at);
  }
  return null;
}

/** File facts for the logo / cover row; null fields stay blank on screen. */
export type BrandMediaFileView = {
  name: string | null;
  uploaded_at: string | null;
  width: number | null;
  height: number | null;
  size_bytes: number | null;
};

export type BrandMediaAssetFields = {
  url?: unknown;
  original_name?: unknown;
  uploaded_at?: unknown;
  width?: unknown;
  height?: unknown;
  size_bytes?: unknown;
};

function positiveIntOrNull(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    Number.isInteger(value)
    ? value
    : null;
}

/** Basename from a stored original_name or URL path; nothing invented. */
function mediaFileName(
  asset: BrandMediaAssetFields | null | undefined,
): string | null {
  if (!asset) return null;
  const original =
    typeof asset.original_name === 'string' ? asset.original_name.trim() : '';
  if (original) {
    const base = original.split(/[/\\]/).pop()?.trim();
    if (base) return base;
  }
  const url = typeof asset.url === 'string' ? asset.url.trim() : '';
  if (!url) return null;
  try {
    const path = url.includes('://') ? new URL(url).pathname : url;
    const base = path.split('/').pop()?.split('?')[0]?.trim();
    return base || null;
  } catch {
    return null;
  }
}

export function mediaFileView(
  asset: BrandMediaAssetFields | null | undefined,
): BrandMediaFileView | null {
  if (!asset || typeof asset !== 'object') return null;
  const name = mediaFileName(asset);
  const uploaded_at = isoDay(asset.uploaded_at);
  const width = positiveIntOrNull(asset.width);
  const height = positiveIntOrNull(asset.height);
  const size_bytes = positiveIntOrNull(asset.size_bytes);
  if (
    !name &&
    !uploaded_at &&
    width == null &&
    height == null &&
    size_bytes == null
  ) {
    return null;
  }
  return { name, uploaded_at, width, height, size_bytes };
}

const PARTNER_LABELS: Record<string, string> = {
  involve: 'Involve Asia',
  accesstrade: 'AccessTrade',
  optimise: 'Optimise',
  impact: 'Impact',
  manual: 'Manual link',
};

/**
 * The in-memory twin of `ACTIVE_OFFER_FILTER`: only a programme that passes
 * every clause there is live. The partner's cashback terms come first (#2874,
 * #2879), so an admin is never told to switch on a programme that could still
 * not be used; then the admin switch, the review status, and the partner's own
 * availability.
 */
export function programmeState(offer: {
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
  cashback_allowed?: unknown;
}): ProgrammeState {
  if (!isCashbackAllowedOffer(offer)) return 'cashback_not_allowed';
  if (offer.disabled === true) return 'inactive';
  if (offer.status === 'rejected') return 'rejected';
  if (offer.status === 'pending_review') return 'pending_review';
  if (offer.partner_availability === 'unavailable') return 'hidden_by_partner';
  return 'live';
}

export function partnerLabel(source: unknown): string {
  if (typeof source !== 'string' || !source.trim())
    return PARTNER_LABELS.manual;
  return PARTNER_LABELS[source.trim().toLowerCase()] ?? source.trim();
}

export function highestRate(offer: {
  commission_store?: unknown;
}): number | null {
  const value = offer.commission_store;
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/** Tracking + confirm days; a two-step flow shows one combined window. */
export function totalApproval(offer: TrackingPeriodFields): {
  days: number;
  isDefault: boolean;
} {
  const period = resolveTrackingPeriod(offer);
  const days =
    period.flow_type === 'two_step'
      ? period.confirm_days
      : period.tracking_days + period.confirm_days;
  return {
    days,
    isDefault:
      period.tracking_source === 'default' &&
      period.confirm_source === 'default',
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const WORLDWIDE_TOKENS = new Set(['GLOBAL', 'INTERNATIONAL']);

/** A link used everywhere rather than in a list of countries. */
export function isWorldwideLink(offer: ProgrammeOffer): boolean {
  return (
    offer.is_global === true ||
    tokensFromOffer(offer).some((t) => WORLDWIDE_TOKENS.has(t.toUpperCase()))
  );
}

/** The countries a link works in, as ISO-2 codes; empty when worldwide. */
export function linkCountries(offer: ProgrammeOffer): string[] {
  if (isWorldwideLink(offer)) return [];
  return [
    ...new Set(
      tokensFromOffer(offer)
        .map((t) => toIso2Server(t))
        .filter((c) => /^[A-Z]{2}$/.test(c)),
    ),
  ].sort();
}

export function programmeView(
  offer: ProgrammeOffer,
  now: Date = new Date(),
): ProgrammeView {
  const approval = totalApproval(offer);
  const period = resolveTrackingPeriod(offer);
  const id = String(offer._id ?? '');
  const state = programmeState(offer);
  return {
    offer_id: id,
    name: text(offer.offer_name) || text(offer.offer_name_display) || id,
    partner: partnerLabel(offer.source),
    source: text(offer.source) || 'manual',
    state,
    highest_rate: highestRate(offer),
    max_cap: programmeMaxCap(offer),
    // #5438 (N7): the caps' own currency once the API recorded it.
    currency: programmeCapLineCurrency(offer),
    total_approval_days: approval.days,
    approval_is_default: approval.isDefault,
    tracking_days: period.tracking_days,
    confirm_days: period.confirm_days,
    flow_type: period.flow_type,
    state_at: programmeStateAt(offer, state),
    is_main: false,
    is_worldwide: isWorldwideLink(offer),
    countries: linkCountries(offer),
    main_in: [],
    cashback_answered: isCashbackAllowedAnswered(offer.cashback_allowed),
    // Taps fail while the mint circuit is open (#2162). Once its cooldown
    // has passed a trial tap may run, so the program serves again: a Primary
    // is never skipped for good because members stopped reaching it. The
    // customer list reads the same rule (`offer-market-dedupe.ts`).
    taps_failing: brandMintCircuitIsOpen(offer, now),
  };
}

/** Same order as the admin's country tabs; other countries follow A–Z. */
const MARKET_TABS = ['TH', 'SG', 'MY', 'ID', 'PH', 'VN'];

function tabOrder(a: string, b: string): number {
  const ia = MARKET_TABS.indexOf(a);
  const ib = MARKET_TABS.indexOf(b);
  if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  return a.localeCompare(b);
}

/** Where a link works: what `brandCountries` and `serving` read. */
export type LinkReach = Pick<ProgrammeView, 'countries' | 'is_worldwide'>;

/** A worldwide link works in every market, so it brings every market tab. */
export function brandCountries(views: readonly LinkReach[]): string[] {
  const set = new Set(views.flatMap((v) => v.countries));
  if (views.some((v) => v.is_worldwide)) MARKET_TABS.forEach((c) => set.add(c));
  return [...set].sort(tabOrder);
}

/** The links that work in one country: its own and every worldwide link. */
export function serving<T extends LinkReach>(
  views: readonly T[],
  country: string,
): T[] {
  return views.filter((v) => v.is_worldwide || v.countries.includes(country));
}

/**
 * `programmes` are the links that work in one country. The pick made for that
 * country wins, then the pick made on the All tab, each only while it is live
 * and works here. With nothing valid picked, a country with exactly one live
 * link needs no choice; two or more wait for the admin.
 */
export function effectiveMainLinkId(
  programmes: readonly ProgrammeView[],
  ...pickedIds: Array<string | null>
): string | null {
  for (const id of pickedIds) {
    const picked = id ? programmes.find((p) => p.offer_id === id) : undefined;
    if (picked?.state === 'live') return picked.offer_id;
  }
  return pickOnly(programmes.filter((p) => p.state === 'live'));
}

function pickOnly(live: readonly ProgrammeView[]): string | null {
  return live.length === 1 ? live[0].offer_id : null;
}

const STATE_RANK: Record<ProgrammeState, number> = {
  live: 1,
  inactive: 2,
  hidden_by_partner: 3,
  pending_review: 3,
  rejected: 3,
  cashback_not_allowed: 3,
};

/**
 * Main link on top, then live worldwide links, then live, then switched off,
 * then the partner-side rest.
 */
export function orderProgrammes(
  programmes: readonly ProgrammeView[],
  mainId: string | null,
): ProgrammeView[] {
  const rank = (p: ProgrammeView) => {
    if (p.offer_id === mainId) return 0;
    if (p.is_worldwide && p.state === 'live') return 0.5;
    return STATE_RANK[p.state];
  };
  return programmes
    .map((p) => ({ ...p, is_main: p.offer_id === mainId }))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/**
 * Fields the brand list and page read; nothing else leaves the database. Kept
 * here, in a module that never writes, so the media names below only ever
 * appear on the read side.
 */
export const BRAND_PAGE_OFFER_FIELDS = [
  '_id',
  'brand_id',
  'offer_name',
  'offer_name_display',
  'source',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
  'commission_store',
  'max_cap',
  'currency',
  'cap_currency',
  'partner_hidden_at',
  // #4537: a Primary whose taps fail hands over to the next in the order,
  // until the mint circuit's cooldown has passed.
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
  'createdAt',
  'countries',
  'countries_iso',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'tracking_mode',
  'confirm_mode',
  'tracking_period_mode',
  'flow_type',
  'is_global',
  'categories',
  'offer_display_tags',
  'extra_store',
  'is_platform',
  // #3984 — Brand info Upsize row (Bangkok window on each programme).
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
].join(' ');

export type OfferMediaFields = {
  logo?: string;
  logo_desktop?: string;
  logo_mobile?: string;
  logo_circle?: string;
  banner?: string;
  banner_mobile?: string;
  logo_asset?: BrandMediaAssetFields | null;
  banner_asset?: BrandMediaAssetFields | null;
};

/** Brand fields the list and page read; media names stay in this read-only module. */
export const BRAND_PAGE_BRAND_FIELDS =
  '_id brand_name brand_slug former_slugs is_global default_country logo logo_circle banner logo_asset logo_circle_asset banner_asset main_links program_orders';

export type BrandPageMedia = Partial<
  Pick<
    Brand,
    | 'logo'
    | 'logo_circle'
    | 'banner'
    | 'logo_asset'
    | 'logo_circle_asset'
    | 'banner_asset'
  >
> & {
  brand_slug?: string;
  former_slugs?: string[];
};

/**
 * Logo and cover exactly as the app shows them for this link: the brand's own
 * first, else the link's, and only images the app trusts. File details (#3980)
 * come from the brand's own assets when it has them; otherwise from the link
 * that supplied the image. Missing pixel / byte fields stay null — never
 * invented for older uploads.
 */
export function brandPageMedia(
  brand: BrandPageMedia,
  link: OfferMediaFields | undefined,
) {
  const own = projectBrandPresentation(brand as Brand);
  const shown = projectIntegrationWithBrandPresentation(
    brand as Brand,
    (link ?? {}) as Offer,
  );
  const logoIsBrand = Boolean(own.logo || own.logo_circle);
  const coverIsBrand = Boolean(own.banner);
  const logoAsset = logoIsBrand
    ? ((brand.logo_circle_asset as BrandMediaAssetFields | undefined) ??
      (brand.logo_asset as BrandMediaAssetFields | undefined) ??
      null)
    : ((link?.logo_asset as BrandMediaAssetFields | undefined) ?? null);
  const coverAsset = coverIsBrand
    ? ((brand.banner_asset as BrandMediaAssetFields | undefined) ?? null)
    : ((link?.banner_asset as BrandMediaAssetFields | undefined) ?? null);
  return {
    logo: shown.logo ?? '',
    cover: shown.banner ?? '',
    logo_is_brand: logoIsBrand,
    cover_is_brand: coverIsBrand,
    logo_file: shown.logo ? mediaFileView(logoAsset) : null,
    cover_file: shown.banner ? mediaFileView(coverAsset) : null,
  };
}
