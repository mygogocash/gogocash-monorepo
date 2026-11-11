import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  isWorldwideLink,
  linkCountries,
} from 'src/admin/brand-pages/brand-page.util';
import { Brand, type BrandMainLink } from 'src/brand/schemas/brand.schema';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import { Offer } from 'src/offer/schemas/offer.schema';

import type { NetworkSource } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';

/**
 * #2880 — same-tap backup partner.
 *
 * When the primary partner cannot make a tracking link at all (partner error,
 * timeout, programme paused), `/affiliate/tracking-link` tries ONE backup link
 * of the same brand and country on another partner, inside the same request.
 *
 * Fail-closed: only the literal `1` turns it on.
 */
export const BACKUP_PARTNER_ENABLED_ENV = 'BACKUP_PARTNER_ENABLED';

export function isBackupPartnerEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[BACKUP_PARTNER_ENABLED_ENV] === '1';
}

/**
 * The least redirect budget worth spending on a backup. Below it the backup
 * cannot answer before the member's client gives up, so it would only mint a
 * link nobody opens.
 */
export const BACKUP_MIN_REMAINING_MS = 300;

/**
 * How recent the primary's failed tap must be for a status poll to read the
 * backup's link: the app's poll deadline (20s) plus a margin.
 */
export const BACKUP_STATUS_WINDOW_MS = 30_000;

/**
 * Stable codes that mean "this partner cannot make the link right now".
 *
 * Deliberately NOT here: request errors (bad ids, product host mismatch,
 * unverified destination), a missing or manual offer, and the Involve ledger's
 * own states ("mint is still pending", reservation conflicts, lost fences).
 * Those carry no code, and in the ledger case a primary mint may still be in
 * flight or already made, so a backup would mint twice for one tap.
 *
 * `CASHBACK_NOT_ALLOWED` is deliberately NOT here either. On the twin path (a
 * flagged Involve row beside an unflagged row for the same offer id) the mint
 * refuses with that code, so the tap never asks for a backup (#3118).
 *
 * #2880, decided 27 Oct 2026: a programme marked "Partner allows cashback: No"
 * is never re-routed to a backup partner. A flagged row with no unflagged twin
 * fails earlier with OFFER_NOT_ACTIVE, which is in this set, so findBackup
 * itself refuses any primary programme the partner forbids cashback on
 * (`primaryRefusesCashback`), including the programme a relinked primary row
 * wraps (#3118). The status poll reads a backup only through
 * findBackup (readBackupMintStatus), so it applies the same rule, whatever its
 * primary read threw. Backup runs only when BACKUP_PARTNER_ENABLED is "1", and
 * it is off by default.
 */
const BACKUP_QUALIFYING_CODES = new Set([
  // Involve: timeout, 5xx or network drop at the partner.
  'PROVIDER_UNAVAILABLE',
  // Involve: the partner refused (upstream 400).
  'PROVIDER_REJECTED',
  // Involve: programme paused / not available at the partner (upstream 422).
  'PROVIDER_PROGRAM_UNAVAILABLE',
  // Involve: the partner's own rate limit (upstream 429).
  'PROVIDER_RATE_LIMITED',
  // Our catalogue: the programme exists but is switched off or hidden.
  'OFFER_NOT_ACTIVE',
  // This partner is not configured or switched off in this environment.
  'AFFILIATE_PROVIDER_DISABLED',
  // The partner answered with a link we cannot trust.
  'PROVIDER_INVALID_LINK',
  // The partner cannot tag the member (#3111); a same-brand backup that can is the fix (#3719).
  'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
]);

/** Transport errors a provider can surface unwrapped. */
const TRANSPORT_ERROR_CODES = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ERR_NETWORK',
]);

/** Whether a failed primary mint may be retried through the backup partner. */
export function qualifiesForBackup(error: unknown): boolean {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const code =
      typeof body === 'object' && body !== null
        ? (body as { code?: unknown }).code
        : undefined;
    if (typeof code === 'string' && BACKUP_QUALIFYING_CODES.has(code)) {
      return true;
    }
    // 502/504 is the partner's gateway failing (AccessTrade, Optimise and
    // Involve all map upstream failures to 502).
    const status = error.getStatus();
    return status === 502 || status === 504;
  }
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && TRANSPORT_ERROR_CODES.has(code);
}

/** Networks a backup can be minted from (the registry keys). */
const MINTABLE_SOURCES: readonly NetworkSource[] = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
];

/** How many sibling links of one brand are considered. Brands have a handful. */
const CANDIDATE_LIMIT = 20;

export type BackupMintRequest = {
  source: NetworkSource;
  offer_id: number;
  merchant_id: number;
  deeplink: string;
};

type LinkRow = {
  _id: Types.ObjectId;
  brand_id?: Types.ObjectId | null;
  source?: string | null;
  offer_id?: unknown;
  merchant_id?: unknown;
  offer_name?: unknown;
  countries?: string | null;
  countries_iso?: string[] | null;
  is_global?: boolean;
  tracking_link?: unknown;
  provider_offer_id?: unknown;
};

/** Legacy rows with no `source` are Involve (same rule as the mint lookup). */
function sourceOf(row: { source?: string | null }): string {
  const source = typeof row.source === 'string' ? row.source.trim() : '';
  return source || 'involve';
}

function positiveId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function savedAt(entry: BrandMainLink): number {
  const t = entry.set_at ? new Date(entry.set_at).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

/**
 * The brand's picked main links for these countries, then the brand-wide pick
 * (the admin's All tab), latest save first. Same priority as the brand page.
 */
function pickedMainIds(
  mainLinks: readonly BrandMainLink[] | undefined,
  countries: readonly string[],
): string[] {
  const byLatest = (a: BrandMainLink, b: BrandMainLink) =>
    savedAt(b) - savedAt(a);
  const own = (mainLinks ?? [])
    .filter((l) => countries.includes(l.country))
    .sort(byLatest);
  const all = (mainLinks ?? [])
    .filter((l) => l.country === 'ALL')
    .sort(byLatest);
  return [...own, ...all].map((l) => String(l.offer_id));
}

function nameOf(row: LinkRow): string {
  return typeof row.offer_name === 'string' ? row.offer_name.trim() : '';
}

/**
 * Finds the backup link for a primary link: another live link of the same
 * Brand, on ANOTHER partner, serving every country the primary serves.
 *
 * Order: the brand's main link for that country (when the primary is not it),
 * then worldwide links, then by programme name. Choosing the BEST partner is
 * #2879 and out of scope here; this only uses the existing link data.
 */
@Injectable()
export class BackupPartnerResolver {
  private readonly logger = new Logger(BackupPartnerResolver.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    private readonly providers: AffiliateProviderRegistry,
  ) {}

  /**
   * Never throws: a failed lookup means "no backup", and the member gets the
   * primary's original answer.
   */
  async findBackup(
    primary: BackupMintRequest,
    maxTimeMs: number,
  ): Promise<BackupMintRequest | null> {
    try {
      return await this.lookup(primary, Math.max(1, Math.floor(maxTimeMs)));
    } catch (error) {
      this.logger.warn(
        `Backup partner lookup failed (offer_id=${primary.offer_id}, source=${primary.source}): ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return null;
    }
  }

  private async lookup(
    primary: BackupMintRequest,
    maxTimeMs: number,
  ): Promise<BackupMintRequest | null> {
    const sourceFilter: Record<string, unknown> =
      primary.source === 'involve'
        ? {
            $or: [
              { source: 'involve' },
              { source: mongoose.trusted({ $exists: false }) },
            ],
          }
        : { source: primary.source };
    const primaryRow = (await this.offerModel
      .findOne({
        ...sourceFilter,
        offer_id: primary.offer_id,
        merchant_id: primary.merchant_id,
      })
      .select(
        '_id brand_id source countries countries_iso is_global tracking_link provider_offer_id',
      )
      .maxTimeMS(maxTimeMs)
      .lean()) as LinkRow | null;
    // #2880, decided 27 Oct 2026: never re-route a programme the partner
    // forbids cashback on, whatever made its own link fail. #3118 follow-up:
    // that includes the programme a relinked primary row wraps.
    if (await this.primaryRefusesCashback(primary, primaryRow, maxTimeMs)) {
      return null;
    }
    if (!primaryRow?.brand_id) return null;
    // A worldwide primary gives no market to match, so no backup can be
    // shown to serve the member's country.
    if (isWorldwideLink(primaryRow)) return null;
    const market = linkCountries(primaryRow);
    if (market.length === 0) return null;

    const primarySource = sourceOf(primaryRow);
    const otherSources = MINTABLE_SOURCES.filter((s) => s !== primarySource);
    const candidateSource: Record<string, unknown> =
      primarySource === 'involve'
        ? { source: mongoose.trusted({ $in: otherSources }) }
        : {
            $or: [
              { source: mongoose.trusted({ $in: otherSources }) },
              { source: mongoose.trusted({ $exists: false }) },
            ],
          };
    const rows = (await this.offerModel
      .find({
        brand_id: primaryRow.brand_id,
        _id: mongoose.trusted({ $ne: primaryRow._id }),
        ...candidateSource,
        ...ACTIVE_OFFER_FILTER,
      })
      .select(
        '_id source offer_id merchant_id offer_name countries countries_iso is_global',
      )
      .limit(CANDIDATE_LIMIT)
      .maxTimeMS(maxTimeMs)
      .lean()) as LinkRow[];

    const candidates = rows.filter((row) => {
      const source = sourceOf(row);
      if (source === primarySource) return false;
      if (!positiveId(row.offer_id) || !positiveId(row.merchant_id)) {
        return false;
      }
      const provider = this.providers.providerFor(source);
      if (!provider || !provider.isEnabled()) return false;
      if (isWorldwideLink(row)) return true;
      const serves = linkCountries(row);
      return market.every((country) => serves.includes(country));
    });
    if (candidates.length === 0) return null;

    const brand = (await this.brandModel
      .findById(primaryRow.brand_id)
      .select('main_links')
      .maxTimeMS(maxTimeMs)
      .lean()) as { main_links?: BrandMainLink[] } | null;
    const picked = pickedMainIds(brand?.main_links, market);
    const rank = (row: LinkRow): number => {
      const pick = picked.indexOf(String(row._id));
      if (pick >= 0) return pick;
      return picked.length + (isWorldwideLink(row) ? 0 : 1);
    };
    const [chosen] = [...candidates].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        nameOf(a).localeCompare(nameOf(b)) ||
        String(a._id).localeCompare(String(b._id)),
    );

    // A general (or no-code coupon) click-out stays general on the backup; the
    // primary's own tracking link must never be fed to another partner as a
    // product URL. A real product URL is passed on and the backup's merchant
    // authorities decide whether it may be used.
    const requested = primary.deeplink.trim();
    const general =
      !requested ||
      safeTrackingUrlOrNull(primaryRow.tracking_link) ===
        safeTrackingUrlOrNull(requested);
    return {
      source: sourceOf(chosen) as NetworkSource,
      offer_id: positiveId(chosen.offer_id) as number,
      merchant_id: positiveId(chosen.merchant_id) as number,
      deeplink: general ? '' : requested,
    };
  }

  /**
   * #2880: true when the partner forbids cashback on the primary programme.
   * It is #3118's rule: any row of the primary's own network that records
   * "Partner allows cashback: No", under the programme's offer id or as the
   * programme a relinked row wraps (`provider_offer_id`), refuses it, even
   * beside an unflagged twin. #3118 follow-up (fresh review of #4346): when
   * the primary row was itself relinked in place, the programme it wraps
   * (its own `provider_offer_id`) is read the same way, because that is what
   * its mint earns on. Involve includes legacy rows with no `source`.
   * Missing, `null` and `true` stay allowed, as `CASHBACK_ALLOWED_CLAUSE`
   * reads them. Bounded like every other read of this lookup.
   */
  private async primaryRefusesCashback(
    primary: BackupMintRequest,
    primaryRow: LinkRow | null,
    maxTimeMs: number,
  ): Promise<boolean> {
    const programmeIds = [primary.offer_id];
    const wrapped = positiveId(Number(primaryRow?.provider_offer_id));
    if (wrapped !== null && wrapped !== primary.offer_id) {
      programmeIds.push(wrapped);
    }
    const flagged = await this.offerModel
      .exists({
        source: mongoose.trusted({
          $in:
            primary.source === 'involve' ? ['involve', null] : [primary.source],
        }),
        cashback_allowed: false,
        $or: programmeIds.flatMap((id) => [
          { offer_id: id },
          { provider_offer_id: id },
        ]),
      })
      .maxTimeMS(maxTimeMs);
    return flagged !== null;
  }
}
